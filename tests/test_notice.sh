#!/usr/bin/env bash
# Pruebas del aviso de versión nueva (bin/notice.js): omk update --check [--json] y --notify on|off, con
# la consulta simulada por un npm falso en el PATH (tests/fixtures/fake-npm.js), y la fusión del hook
# SessionStart (bin/hooks.js) en un $HOME y un AGENT_KIT_HOME desechables.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Estas variables apuntan a la configuración real (Orca las inyecta); heredadas, el $HOME desechable no aísla nada.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_PAUSE OMK_NO_GATE OMK_NO_HOOKS
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }
# Node en Windows no entiende rutas /c/...: las variables de entorno van en formato Windows.
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-notice.XXXXXX")"; trap 'rm -rf "$W"' EXIT
NODE="$(command -v node)"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
VER="$(tr -d '\r\n' < "$ROOT/VERSION")"
H="$W/home"; mkdir -p "$H/.claude"
AH="$W/agents"
OUT="$W/out.txt"
LOG="$W/npm.log"
STATE_FILE="$AH/state/update.json"

# El npm falso: en POSIX un script, en Windows (donde omk lanza npm.cmd) un .cmd; los dos llaman a fake-npm.js.
FAKE="$W/fakebin"; mkdir -p "$FAKE" "$W/empty"
FAKE_JS="$(wpath "$ROOT/tests/fixtures/fake-npm.js")"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$FAKE_JS" > "$FAKE/npm"; chmod +x "$FAKE/npm"
printf '@node "%s" %%*\r\n' "$FAKE_JS" > "$FAKE/npm.cmd"
export FAKE_NPM_LOG FAKE_NPM_VERSION FAKE_NPM_FAIL NO_COLOR=1
FAKE_NPM_LOG="$(wpath "$LOG")"; FAKE_NPM_VERSION=""; FAKE_NPM_FAIL=0

# omk update <opciones> con el npm falso. Siempre con HOME y AGENT_KIT_HOME desechables.
omk()    { HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" PATH="$FAKE:$PATH" "$NODE" "$ROOT/bin/omk.js" update "$@" </dev/null >"$OUT" 2>&1; }
# Igual, pero sin npm en el PATH.
omk_no_npm() { HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" PATH="$W/empty" "$NODE" "$ROOT/bin/omk.js" update "$@" </dev/null >"$OUT" 2>&1; }
fresh()  { rm -rf "$AH"; : > "$LOG"; }
calls()  { wc -l < "$LOG" | tr -d ' '; }
silent() { [ ! -s "$OUT" ]; }
# json <expresión>: evalúa la expresión sobre la salida JSON de omk (la variable es j).
# shellcheck disable=SC2016  # el $ es de JavaScript
json()   { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(eval(process.argv[2])?0:1)' "$(wpath "$OUT")" "$1"; }
# Envejece la caché: la última consulta fue hace $1 horas.
age()    { node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));j.checkedAt=new Date(Date.now()-Number(process.argv[2])*3600e3).toISOString();fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$STATE_FILE")" "$1"; }

echo "== omk update --check: versión más nueva, igual y más vieja"
fresh; FAKE_NPM_VERSION="99.0.0"
check "más nueva: una línea con las dos versiones"     'omk --check && [ "$(cat "$OUT")" = "Orca Multiagent Kit 99.0.0 disponible (tienes $VER): omk update" ]'
fresh; FAKE_NPM_VERSION="$VER"
check "igual: sin texto y con salida 0"                'omk --check && silent'
fresh; FAKE_NPM_VERSION="0.0.1"
check "más vieja: sin texto y con salida 0"            'omk --check && silent'
fresh; FAKE_NPM_VERSION="no es una versión"
check "una respuesta que no es x.y.z no se imprime"    'omk --check && silent && ! grep -q "es una" "$STATE_FILE"'

echo "== caché de un día"
fresh; FAKE_NPM_VERSION="99.0.0"
omk --check
check "la primera vez consulta una vez y guarda la caché" '[ "$(calls)" = "1" ] && [ -f "$STATE_FILE" ] && grep -q "\"latest\": \"99.0.0\"" "$STATE_FILE" && grep -q "\"installed\": \"$VER\"" "$STATE_FILE"'
FAKE_NPM_VERSION="100.0.0"
check "dentro del día no vuelve a consultar y avisa con lo guardado" 'omk --check && [ "$(calls)" = "1" ] && grep -q "99.0.0 disponible" "$OUT"'
age 25
check "pasado el día consulta otra vez y se queda con lo nuevo" 'omk --check && [ "$(calls)" = "2" ] && grep -q "100.0.0 disponible" "$OUT"'
age -3
check "una fecha futura (reloj cambiado) no vale: consulta" 'omk --check && [ "$(calls)" = "3" ]'
printf '%s' '{ esto no es json' > "$STATE_FILE"
check "una caché dañada se ignora y se reescribe"      'omk --check && grep -q "100.0.0 disponible" "$OUT" && grep -q "\"latest\": \"100.0.0\"" "$STATE_FILE"'

echo "== sin red, con error o sin npm"
fresh; FAKE_NPM_VERSION="99.0.0"; FAKE_NPM_FAIL=1
check "npm falla (sin red): salida 0 y sin texto"      'omk --check && silent'
check "no saca trazas ni de npm ni de node"            '! grep -qiE "npm error|ENOTFOUND|at .*\.js|Error" "$OUT"'
check "tampoco reintenta en cada sesión (una consulta al día)" '[ "$(calls)" = "1" ] && omk --check && [ "$(calls)" = "1" ] && silent'
FAKE_NPM_FAIL=0
fresh
check "sin npm en el PATH: salida 0 y sin texto"       'omk_no_npm --check && silent'
check "con --json: ok false y salida 0"                'omk_no_npm --check --json && json "j.ok===false && j.latest===null && j.newer===false && j.current===\"$VER\" && j.notify===true"'
FAKE_NPM_FAIL=1; fresh
check "npm falla con --json: ok false"                 'omk --check --json && json "j.ok===false && j.newer===false"'
FAKE_NPM_FAIL=0
# Un npm que no contesta: la consulta corta a los 3 s y el hook (10 s) no llega a cancelarla.
export FAKE_NPM_HANG_MS=30000
fresh; FAKE_NPM_VERSION="99.0.0"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
START=$SECONDS
check "un npm que no contesta se corta pronto: salida 0 y sin texto" 'omk --check && silent && [ $((SECONDS - START)) -lt 9 ]'
FAKE_NPM_HANG_MS=0

echo "== --json (contrato para el plugin)"
fresh; FAKE_NPM_VERSION="99.0.0"
check "más nueva: current, latest, newer, checkedAt y notify" 'omk --check --json && json "j.ok===true && j.current===\"$VER\" && j.latest===\"99.0.0\" && j.newer===true && j.notify===true && !Number.isNaN(Date.parse(j.checkedAt)) && Object.keys(j).length===6" && [ "$(wc -l < "$OUT" | tr -d " ")" = "1" ]'
fresh; FAKE_NPM_VERSION="$VER"
check "igual: newer false"                             'omk --check --json && json "j.ok===true && j.latest===\"$VER\" && j.newer===false"'
fresh; FAKE_NPM_VERSION="0.0.1"
check "más vieja: newer false"                         'omk --check --json && json "j.ok===true && j.latest===\"0.0.1\" && j.newer===false"'

echo "== omk update --notify off|on"
fresh; FAKE_NPM_VERSION="99.0.0"
check "off lo guarda en la misma caché"                'omk --notify off && grep -q "\"notify\": false" "$STATE_FILE" && grep -qi "desactivados" "$OUT"'
check "con off, --check no consulta ni imprime"        'omk --check && silent && [ "$(calls)" = "0" ]'
check "con off, --json dice notify false y no consulta" 'omk --check --json && json "j.notify===false && j.newer===false" && [ "$(calls)" = "0" ]'
check "--notify on lo vuelve a encender y conserva lo demás" 'omk --notify on && grep -q "\"notify\": true" "$STATE_FILE" && grep -qi "activados" "$OUT"'
check "con on, --check vuelve a avisar"                'omk --check && grep -q "99.0.0 disponible" "$OUT" && [ "$(calls)" = "1" ]'
check "--notify off --check apaga y no avisa"          'omk --notify off --check && ! grep -q "disponible" "$OUT" && [ "$(calls)" = "1" ]'
check "--notify con un valor que no es on u off falla" '! omk --notify quizas && grep -q "on u off" "$OUT"'
check "--notify sin valor falla"                       '! omk --notify && grep -q "on u off" "$OUT"'
check "--help de update cuenta --check y --notify, sin consultar" 'omk --check --help && grep -q -- "--notify on|off" "$OUT" && [ "$(calls)" = "1" ]'

echo "== hook SessionStart (bin/hooks.js)"
SET="$H/.claude/settings.json"
rm -f "$SET"; fresh
# shellcheck disable=SC2016  # el $ es de JavaScript
session_hooks() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const all=(j.hooks.SessionStart||[]).flatMap((e)=>(e.hooks||[]).map((h)=>({matcher:e.matcher,...h})));const kit=all.filter((h)=>String(h.command).includes("[Orca Multiagent Kit]"));console.log("kit="+kit.length+" otros="+(all.length-kit.length))' "$(wpath "$1")"; }
# shellcheck disable=SC2120  # sus argumentos se pasan dentro de eval (check)
omk_update() { HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" PATH="$FAKE:$PATH" "$NODE" "$ROOT/bin/omk.js" update --offline --no-project --no-plugin --agents claude "$@" </dev/null >"$OUT" 2>&1; }
check "omk update pone el hook SessionStart en la configuración global" 'omk_update && [ "$(session_hooks "$SET")" = "kit=1 otros=0" ]'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "con matcher startup|resume, timeout 10 y la marca del kit" 'node -e '"'"'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const e=j.hooks.SessionStart[0];const h=e.hooks[0];process.exit(e.matcher==="startup|resume"&&h.type==="command"&&h.timeout===10&&/update --check "\[Orca Multiagent Kit\]"$/.test(h.command)&&!/[$`;&|<>]/.test(h.command.replace("[Orca Multiagent Kit]",""))?0:1)'"'"' "$(wpath "$SET")"'
cp "$SET" "$W/antes"
check "repetirlo no lo duplica ni cambia el fichero"   'omk_update && cmp -s "$SET" "$W/antes" && grep -q "hooks de reparto al día" "$OUT"'
printf '%s' '{"model":"x","hooks":{"SessionStart":[{"matcher":"startup","hooks":[{"type":"command","command":"echo mio"}]},{"hooks":[{"type":"command","command":"echo tuyo"}]}]}}' > "$SET"
check "respeta los SessionStart del usuario y añade el del kit" 'omk_update && [ "$(session_hooks "$SET")" = "kit=1 otros=2" ] && grep -q "echo mio" "$SET" && grep -q "echo tuyo" "$SET" && grep -q "\"model\": \"x\"" "$SET"'
cp "$SET" "$W/antes"
check "y repetirlo con los del usuario tampoco cambia nada" 'omk_update && cmp -s "$SET" "$W/antes"'
# Un hook del kit con una orden antigua se pone al día, sin tocar el del usuario que comparte entrada.
node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));const e=j.hooks.SessionStart.find((x)=>x.hooks.some((h)=>h.command.includes("[Orca Multiagent Kit]")));e.hooks=[{type:"command",command:"echo otro"},{type:"command",command:"node /viejo/omk.js update --check \"[Orca Multiagent Kit]\""}];fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$SET")"
check "una orden del kit antigua se sustituye"         'omk_update && [ "$(session_hooks "$SET")" = "kit=1 otros=3" ] && ! grep -q "/viejo/" "$SET" && grep -q "echo otro" "$SET"'
rm -f "$SET"
check "--no-hooks no lo pone"                          'omk_update --no-hooks && [ ! -e "$SET" ]'
check "--dry-run no escribe"                           'omk_update --dry-run && [ ! -e "$SET" ]'
omk_update
# shellcheck disable=SC2016  # el $ es de JavaScript
# shellcheck disable=SC2034  # se usa dentro de eval (check)
HOOK_CMD="$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(j.hooks.SessionStart[0].hooks[0].command)' "$(wpath "$SET")")"
fresh; FAKE_NPM_VERSION="99.0.0"
check "la orden del hook, ejecutada desde una shell, avisa" 'HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" PATH="$FAKE:$PATH" bash -c "$HOOK_CMD" </dev/null >"$OUT" 2>&1 && [ "$(cat "$OUT")" = "Orca Multiagent Kit 99.0.0 disponible (tienes $VER): omk update" ]'
fresh; FAKE_NPM_FAIL=1
check "y sin red no dice nada y sale con 0"            'HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" PATH="$FAKE:$PATH" bash -c "$HOOK_CMD" </dev/null >"$OUT" 2>&1 && silent'
FAKE_NPM_FAIL=0
# La plantilla de proyecto no lleva SessionStart: en cada proyecto saldría repetido con el de la global.
check "la plantilla de los proyectos no lleva SessionStart" '! grep -q SessionStart "$ROOT/templates/claude-settings.json"'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
