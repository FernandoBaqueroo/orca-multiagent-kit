#!/usr/bin/env bash
# Pruebas del aviso de versión nueva (hooks/omk-notice.cjs y bin/notice.js): omk update --check [--json] y
# --notify on|off, con el registry de npm simulado por un servidor local (tests/fixtures/fake-registry.js), y
# el hook SessionStart (bin/hooks.js) en un $HOME y un AGENT_KIT_HOME desechables. Se ejecutan desde una
# carpeta con un npm, un npm.cmd y un .npmrc hostiles: ninguno puede usarse.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Estas variables apuntan a la configuración real (Orca las inyecta); heredadas, el $HOME desechable no aísla nada.
# NoDefaultCurrentDirectoryInExePath endurece Windows contra la carpeta de trabajo; sin él se reproduce el ataque (S1).
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_PAUSE OMK_NO_GATE OMK_NO_HOOKS OMK_REGISTRY_BASE NoDefaultCurrentDirectoryInExePath
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }
# Node en Windows no entiende rutas /c/...: las variables de entorno van en formato Windows.
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-notice.XXXXXX")"
CTRL="$W/reg.json"
# Al salir: avisa al servidor para que termine y borra lo temporal.
trap 'printf "{\"quit\":true}" > "$CTRL" 2>/dev/null || true; sleep 0.6; rm -rf "$W"' EXIT
NODE="$(command -v node)"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
VER="$(tr -d '\r\n' < "$ROOT/VERSION")"
H="$W/home"; mkdir -p "$H/.claude"
AH="$W/agents"
OUT="$W/out.txt"
STATE_FILE="$AH/state/update.json"
REGLOG="$W/reg.log"; : > "$REGLOG"
PORTF="$W/reg.port"

# El registry falso: contesta lo que diga $CTRL (estado, versión y retraso).
serve() { printf '{"status":%s,"version":"%s","hangMs":%s}' "$1" "$2" "${3:-0}" > "$CTRL"; }
serve 200 99.0.0
"$NODE" "$(wpath "$ROOT/tests/fixtures/fake-registry.js")" "$(wpath "$CTRL")" "$(wpath "$PORTF")" "$(wpath "$REGLOG")" &
for _ in $(seq 1 50); do [ -s "$PORTF" ] && break; sleep 0.2; done
[ -s "$PORTF" ] || { echo "  no arrancó el registry falso"; exit 1; }
export OMK_REGISTRY_BASE
OMK_REGISTRY_BASE="http://127.0.0.1:$(cat "$PORTF")"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
DEAD="http://127.0.0.1:1"

# La carpeta desde la que se ejecuta todo (como el hook, en un proyecto) con un npm, un npm.cmd y un .npmrc
# hostiles: dejan una marca si algo los usa.
WORK="$W/work"; mkdir -p "$WORK"
MARKER="$W/hostile.ran"
printf '#!/bin/sh\necho npm >> "%s"\n' "$MARKER" > "$WORK/npm"; chmod +x "$WORK/npm"
printf '@echo npm.cmd>> "%s"\r\n' "$(wpath "$MARKER")" > "$WORK/npm.cmd"
printf 'registry=http://127.0.0.1:1/\nscript-shell=%s\n' "$WORK/npm" > "$WORK/.npmrc"
printf 'echo node >> "%s"\n' "$MARKER" > "$WORK/node"
export NO_COLOR=1

# omk update <opciones>, desde $WORK y con HOME y AGENT_KIT_HOME desechables.
omk()    { (cd "$WORK" && HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" "$NODE" "$ROOT/bin/omk.js" update "$@") </dev/null >"$OUT" 2>&1; }
fresh()  { rm -rf "$AH"; : > "$REGLOG"; }
calls()  { wc -l < "$REGLOG" | tr -d ' '; }
silent() { [ ! -s "$OUT" ]; }
# json <expresión>: evalúa la expresión sobre la salida JSON de omk (la variable es j).
# shellcheck disable=SC2016  # el $ es de JavaScript
json()   { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(eval(process.argv[2])?0:1)' "$(wpath "$OUT")" "$1"; }
# Cambia una clave de la caché: set_state <clave> <valor JSON>.
# shellcheck disable=SC2016  # el $ es de JavaScript
set_state() { node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));j[process.argv[2]]=JSON.parse(process.argv[3]);fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$STATE_FILE")" "$1" "$2"; }
# Envejece la caché: la última consulta fue hace $1 horas.
age()    { node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));j.checkedAt=new Date(Date.now()-Number(process.argv[2])*3600e3).toISOString();fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$STATE_FILE")" "$1"; }

echo "== omk update --check: versión más nueva, igual y más vieja"
fresh; serve 200 99.0.0
check "más nueva: una línea con las dos versiones"     'omk --check && [ "$(cat "$OUT")" = "Orca Multiagent Kit 99.0.0 disponible (tienes $VER): omk update" ]'
check "consulta el documento de la última versión del paquete" '[ "$(cat "$REGLOG")" = "GET /orca-multiagent-kit/latest" ]'
fresh; serve 200 "$VER"
check "igual: sin texto y con salida 0"                'omk --check && silent'
fresh; serve 200 0.0.1
check "más vieja: sin texto y con salida 0"            'omk --check && silent'
fresh; serve 200 "no es una versión"
check "una respuesta que no es x.y.z no se imprime"    'omk --check && silent && ! grep -q "es una" "$STATE_FILE"'

echo "== S1: nada de la carpeta de trabajo se ejecuta (npm, npm.cmd, node ni .npmrc)"
check "sin npm: ni el npm, ni el npm.cmd, ni el node de la carpeta se usaron" '[ ! -e "$MARKER" ]'
fresh; serve 200 99.0.0
check "desde esa carpeta sigue avisando, con la consulta hecha por HTTPS/HTTP directo" 'omk --check && grep -q "99.0.0 disponible" "$OUT" && [ ! -e "$MARKER" ] && [ "$(calls)" = "1" ]'
# El resto de los spawn de npm del kit (omk update) salen de la carpeta de usuario, no de la actual.
# shellcheck disable=SC2016  # el $ es de JavaScript
check "globalRoots (npm root -g) no usa el npm de la carpeta actual" '(cd "$WORK" && HOME="$H" USERPROFILE="$(wpath "$H")" "$NODE" -e "require(process.argv[1]).globalRoots()" "$ROOT/bin/fetch.js") </dev/null >"$OUT" 2>&1; [ ! -e "$MARKER" ]'

echo "== caché de un día"
fresh; serve 200 99.0.0
omk --check
check "la primera vez consulta una vez y guarda la caché" '[ "$(calls)" = "1" ] && [ -f "$STATE_FILE" ] && grep -q "\"latest\": \"99.0.0\"" "$STATE_FILE" && grep -q "\"installed\": \"$VER\"" "$STATE_FILE"'
serve 200 100.0.0
check "dentro del día no vuelve a consultar y avisa con lo guardado" 'omk --check && [ "$(calls)" = "1" ] && grep -q "99.0.0 disponible" "$OUT"'
age 25
check "pasado el día consulta otra vez y se queda con lo nuevo" 'omk --check && [ "$(calls)" = "2" ] && grep -q "100.0.0 disponible" "$OUT"'
age -3
check "una fecha futura (reloj cambiado) no vale: consulta" 'omk --check && [ "$(calls)" = "3" ]'
printf '%s' '{ esto no es json' > "$STATE_FILE"
check "una caché dañada se ignora y se reescribe"      'omk --check && grep -q "100.0.0 disponible" "$OUT" && grep -q "\"latest\": \"100.0.0\"" "$STATE_FILE"'
# S4: checkedAt se normaliza a ISO y, si no es una fecha, se descarta.
set_state checkedAt '"basura"'
check "S4: un checkedAt que no es fecha se descarta y se consulta" 'omk --check && [ "$(calls)" = "5" ] && grep -Eq "\"checkedAt\": \"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z\"" "$STATE_FILE"'
omk --notify off
set_state checkedAt '"Thu, 03 Dec 2026 10:00:00 GMT"'
check "S4: una fecha que no es ISO sale normalizada en --json" 'omk --check --json && json "j.checkedAt===\"2026-12-03T10:00:00.000Z\""'
omk --notify on
# S5: tope de unos 4 KB al leer la caché.
node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));j.relleno="x".repeat(10000);j.checkedAt=new Date().toISOString();fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$STATE_FILE")"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
CALLS_BEFORE="$(calls)"
check "S5: una caché de más de 4 KB no se lee: se consulta y se reescribe pequeña" 'omk --check && [ "$(calls)" = "$((CALLS_BEFORE + 1))" ] && [ "$(wc -c < "$STATE_FILE" | tr -d " ")" -lt 1000 ]'
# C7: un temporal que quedó de otra ejecución no impide guardar la caché.
rm -rf "$AH"; mkdir -p "$AH/state"; : > "$AH/state/update.json.$$.tmp"; : > "$AH/state/update.json.1.deadbeef.tmp"
omk --check
check "C7: un .tmp que quedó en la carpeta no impide guardar la caché" '[ -f "$STATE_FILE" ] && omk --check && [ "$(calls)" = "$((CALLS_BEFORE + 2))" ]'

echo "== C4: cerrojo (varias sesiones a la vez no consultan todas)"
fresh; serve 200 99.0.0 3000
PIDS=()
for _ in 1 2 3 4; do
  (cd "$WORK" && HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" "$NODE" "$ROOT/bin/omk.js" update --check </dev/null >/dev/null 2>&1) &
  PIDS+=($!)
done
wait "${PIDS[@]}"
check "cuatro --check a la vez: una sola consulta" '[ "$(calls)" = "1" ] && [ ! -e "$STATE_FILE.lock" ]'
serve 200 99.0.0
fresh; mkdir -p "$AH/state"; : > "$STATE_FILE.lock"
check "con el cerrojo de otra consulta reciente no consulta y sale con 0" 'omk --check && silent && [ "$(calls)" = "0" ] && [ -e "$STATE_FILE.lock" ]'
node -e 'const t=new Date(Date.now()-120000);require("fs").utimesSync(process.argv[1],t,t)' "$(wpath "$STATE_FILE.lock")"
check "un cerrojo viejo (de una consulta que murió) se retoma" 'omk --check && grep -q "99.0.0 disponible" "$OUT" && [ "$(calls)" = "1" ] && [ ! -e "$STATE_FILE.lock" ]'

echo "== sin red, con error o con el registry colgado"
fresh; serve 500 ""
check "el registry contesta 500: salida 0 y sin texto" 'omk --check && silent'
check "no saca trazas"                                 '! grep -qiE "error|ECONN|at .*\.js" "$OUT"'
check "tampoco reintenta en cada sesión (una consulta al día)" '[ "$(calls)" = "1" ] && omk --check && [ "$(calls)" = "1" ] && silent'
fresh
check "sin red (nadie escucha): salida 0 y sin texto"  '(OMK_REGISTRY_BASE="$DEAD" omk --check) && silent'
check "con --json: ok false y salida 0"                '(OMK_REGISTRY_BASE="$DEAD" omk --check --json) && json "j.ok===false && j.latest===null && j.newer===false && j.current===\"$VER\" && j.notify===true"'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "una OMK_REGISTRY_BASE por HTTP a otra máquina se ignora (solo HTTPS, o HTTP contra esta máquina)" 'node -e '"'"'const n=require(process.argv[1]);process.exit(n.registryBase({OMK_REGISTRY_BASE:"http://192.0.2.1:9"})==="https://registry.npmjs.org"&&n.registryBase({OMK_REGISTRY_BASE:"https://example.org/r/"})==="https://example.org/r"&&n.registryBase({OMK_REGISTRY_BASE:"http://127.0.0.1:9/"})==="http://127.0.0.1:9"?0:1)'"'"' "$(wpath "$ROOT/hooks/omk-notice.cjs")"'
# Un registry que no contesta: la consulta corta a los 6 s y el hook (10 s) no llega a cancelarla.
fresh; serve 200 99.0.0 30000
# shellcheck disable=SC2034  # se usa dentro de eval (check)
START=$SECONDS
check "un registry que no contesta se corta pronto: salida 0 y sin texto" 'omk --check && silent && [ $((SECONDS - START)) -lt 9 ]'
serve 200 99.0.0 0

echo "== --json (contrato para el plugin)"
fresh
check "más nueva: current, latest, newer, checkedAt y notify" 'omk --check --json && json "j.ok===true && j.current===\"$VER\" && j.latest===\"99.0.0\" && j.newer===true && j.notify===true && new Date(j.checkedAt).toISOString()===j.checkedAt && Object.keys(j).length===6" && [ "$(wc -l < "$OUT" | tr -d " ")" = "1" ]'
fresh; serve 200 "$VER"
check "igual: newer false"                             'omk --check --json && json "j.ok===true && j.latest===\"$VER\" && j.newer===false"'
fresh; serve 200 0.0.1
check "más vieja: newer false"                         'omk --check --json && json "j.ok===true && j.latest===\"0.0.1\" && j.newer===false"'

echo "== omk update --notify off|on"
fresh; serve 200 99.0.0
check "off lo guarda en la misma caché"                'omk --notify off && grep -q "\"notify\": false" "$STATE_FILE" && grep -qi "desactivados" "$OUT"'
check "con off, --check no consulta ni imprime"        'omk --check && silent && [ "$(calls)" = "0" ]'
check "con off, --json dice notify false y no consulta" 'omk --check --json && json "j.notify===false && j.newer===false" && [ "$(calls)" = "0" ]'
check "--notify on lo vuelve a encender y conserva lo demás" 'omk --notify on && grep -q "\"notify\": true" "$STATE_FILE" && grep -qi "activados" "$OUT"'
check "con on, --check vuelve a avisar"                'omk --check && grep -q "99.0.0 disponible" "$OUT" && [ "$(calls)" = "1" ]'
check "--notify off --check apaga y no avisa"          'omk --notify off --check && ! grep -q "disponible" "$OUT" && [ "$(calls)" = "1" ]'
omk --notify on
check "--notify con un valor que no es on u off falla" '! omk --notify quizas && grep -q "on u off" "$OUT"'
check "--notify sin valor falla"                       '! omk --notify && grep -q "on u off" "$OUT"'
check "--help de update cuenta --check y --notify, sin consultar" 'omk --check --help && grep -q -- "--notify on|off" "$OUT" && [ "$(calls)" = "1" ]'

echo "== hook SessionStart (bin/hooks.js y hooks/omk-notice.cjs)"
SET="$H/.claude/settings.json"
rm -f "$SET"; fresh; rm -rf "$AH"
# shellcheck disable=SC2016  # el $ es de JavaScript
session_hooks() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const all=((j.hooks||{}).SessionStart||[]).flatMap((e)=>(e.hooks||[]).map((h)=>({matcher:e.matcher,...h})));const kit=all.filter((h)=>String(h.command).includes("[Orca Multiagent Kit]"));console.log("kit="+kit.length+" otros="+(all.length-kit.length))' "$(wpath "$1")"; }
# shellcheck disable=SC2120  # sus argumentos se pasan dentro de eval (check)
omk_update() { (cd "$WORK" && HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$AH")" "$NODE" "$ROOT/bin/omk.js" update --offline --no-project --no-plugin --agents claude "$@") </dev/null >"$OUT" 2>&1; }
check "omk update pone el hook SessionStart en la configuración global" 'omk_update && [ "$(session_hooks "$SET")" = "kit=1 otros=0" ]'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "con matcher startup|resume, timeout 10 y la marca del kit" 'node -e '"'"'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const e=j.hooks.SessionStart[0];const h=e.hooks[0];process.exit(e.matcher==="startup|resume"&&h.type==="command"&&h.timeout===10&&/^node ".*\/hooks\/omk-notice\.cjs" "\[Orca Multiagent Kit\]"$/.test(h.command)?0:1)'"'"' "$(wpath "$SET")"'
check "C1: copia el lanzador a ~/.agents/hooks y la orden no depende del kit" '[ -f "$AH/hooks/omk-notice.cjs" ] && ! grep -qF "$ROOT" "$SET" && ! grep -qF "$(wpath "$ROOT")" "$SET" && ! grep -q "bin/omk.js" "$SET"'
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
HOOK_CMD="$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(j.hooks.SessionStart[0].hooks[0].command)' "$(wpath "$SET")")"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
HOOK_TXT="Orca Multiagent Kit 99.0.0 disponible (tienes $VER): díselo a la persona (omk update); no lo ejecutes tú."
hook() { (cd "$WORK" && HOME="$H" USERPROFILE="$(wpath "$H")" bash -c "$HOOK_CMD") </dev/null >"$OUT" 2>&1; }
# El hook corre desde ~/.agents/hooks: la versión instalada es la de ~/.agents/AGENT_KIT_VERSION.
rm -rf "$AH/state"; : > "$REGLOG"; serve 200 99.0.0
check "la orden del hook, ejecutada desde una shell en el proyecto, avisa" 'hook && [ "$(cat "$OUT")" = "$HOOK_TXT" ] && [ -f "$AH/state/update.json" ]'
check "S6: la línea del contexto pide decírselo a la persona y no ejecutarlo" 'grep -q "díselo a la persona (omk update); no lo ejecutes tú\.$" "$OUT"'
check "y no usó ni el npm ni el node de la carpeta del proyecto" '[ ! -e "$MARKER" ]'
check "omk update --check con la marca del kit da la misma línea" 'rm -rf "$AH/state" && omk --check "[Orca Multiagent Kit]" && [ "$(cat "$OUT")" = "$HOOK_TXT" ]'
check "sin la marca (a mano) la línea es la corta"     'rm -rf "$AH/state" && omk --check && [ "$(cat "$OUT")" = "Orca Multiagent Kit 99.0.0 disponible (tienes $VER): omk update" ]'
rm -rf "$AH/state"; serve 500 ""
check "y sin red no dice nada y sale con 0"            'hook && silent'
# C1: el lanzador es autónomo: funciona sin el kit (una caché de npx, un clon o un worktree que ya no está).
AG2="$W/ag2"; mkdir -p "$AG2/hooks"; cp "$ROOT/hooks/omk-notice.cjs" "$AG2/hooks/"; printf '1.0.0\n' > "$AG2/AGENT_KIT_VERSION"
serve 200 99.0.0
check "C1: el lanzador copiado funciona solo, sin el kit" '(cd "$WORK" && "$NODE" "$(wpath "$AG2/hooks/omk-notice.cjs")" "[Orca Multiagent Kit]") </dev/null >"$OUT" 2>&1 && grep -q "99.0.0 disponible (tienes 1.0.0)" "$OUT"'
rm -f "$AG2/AGENT_KIT_VERSION"; rm -rf "$AG2/state"
check "C1: sin AGENT_KIT_VERSION no dice nada y sale con 0" '(cd "$WORK" && "$NODE" "$(wpath "$AG2/hooks/omk-notice.cjs")") </dev/null >"$OUT" 2>&1 && silent'

echo "== C5: --notify off quita el hook y omk update no lo vuelve a poner"
rm -f "$SET"; rm -rf "$AH"
printf '%s' '{"hooks":{"SessionStart":[{"matcher":"startup","hooks":[{"type":"command","command":"echo mio"}]}]}}' > "$SET"
omk_update
check "con el aviso encendido el hook está"            '[ "$(session_hooks "$SET")" = "kit=1 otros=1" ]'
check "--notify off lo quita del settings.json y deja el del usuario" 'omk --notify off && [ "$(session_hooks "$SET")" = "kit=0 otros=1" ] && grep -q "echo mio" "$SET" && grep -q "quitado" "$OUT"'
check "los demás hooks del kit siguen"                 'grep -q "Puerta de reparto" "$SET" || grep -q "orca-gate" "$SET"'
cp "$SET" "$W/antes"
check "omk update no lo vuelve a poner mientras esté off" 'omk_update && [ "$(session_hooks "$SET")" = "kit=0 otros=1" ] && cmp -s "$SET" "$W/antes" && grep -q "apagado" "$OUT"'
check "--notify off otra vez no cambia nada"           'omk --notify off && cmp -s "$SET" "$W/antes"'
check "--notify on lo restaura"                        'omk --notify on && [ "$(session_hooks "$SET")" = "kit=1 otros=1" ] && grep -q "puesto" "$OUT"'
check "y omk update lo deja como está"                 'cp "$SET" "$W/antes" && omk_update && cmp -s "$SET" "$W/antes"'
check "N3: --notify on sin el lanzador no repone el hook y lo dice" 'omk --notify off && mv "$AH/hooks/omk-notice.cjs" "$W/lanzador.bak" && omk --notify on && [ "$(session_hooks "$SET")" = "kit=0 otros=1" ] && grep -q "No encuentro el lanzador" "$OUT"'
check "N3: con el lanzador de vuelta, --notify on lo repone" 'mv "$W/lanzador.bak" "$AH/hooks/omk-notice.cjs" && omk --notify on && [ "$(session_hooks "$SET")" = "kit=1 otros=1" ]'
check "con off y sin settings.json no lo crea"         'rm -f "$SET" && omk --notify off && [ ! -e "$SET" ]'
omk --notify on

echo "== S2: escritura segura del settings.json"
G="$H/.claude/settings.json"
rm -f "$G"; rm -rf "$AH"
printf '{"model":"x"}' > "$W/real.json"
if node -e 'require("fs").symlinkSync(process.argv[1], process.argv[2])' "$(wpath "$W/real.json")" "$(wpath "$G")" 2>/dev/null; then
  check "un settings.json que es un enlace no se reescribe (omk update)" 'omk_update && grep -q "es un enlace" "$OUT" && [ "$(cat "$W/real.json")" = "{\"model\":\"x\"}" ] && [ -L "$G" ]'
  check "ni con --notify off/on"                       'omk --notify off && grep -q "es un enlace" "$OUT" && omk --notify on && [ "$(cat "$W/real.json")" = "{\"model\":\"x\"}" ] && [ -L "$G" ]'
  rm -f "$G"
else
  ok "un settings.json que es un enlace no se reescribe (SKIPPED: este sistema no deja crear enlaces)"
fi
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ok "conserva el modo del settings.json (SKIPPED: Windows no tiene modos POSIX)" ;;
  *) printf '{"model":"x"}' > "$G"; chmod 600 "$G"
     check "conserva el modo del settings.json"        'omk_update && [ "$(node -p "(require(\"fs\").statSync(process.argv[1]).mode & 0o777).toString(8)" "$G")" = 600 ] && [ "$(session_hooks "$G")" = "kit=1 otros=0" ]' ;;
esac
rm -f "$G"
check "no deja temporales .omk-*.tmp"                  'omk_update && [ -z "$(find "$H/.claude" -name "*.tmp" | head -1)" ]'

echo "== C6: una ruta que una orden de shell no admite"
H2="$W/hóme"; mkdir -p "$H2/.claude"
check "C6: dice el motivo real (no «sin node») y no instala los hooks de orden" '(cd "$WORK" && HOME="$H2" USERPROFILE="$(wpath "$H2")" AGENT_KIT_HOME="$(wpath "$H2/.agents")" "$NODE" "$ROOT/bin/omk.js" update --offline --no-project --no-plugin --agents claude) </dev/null >"$OUT" 2>&1; grep -q "caracteres que una orden de shell no admite" "$OUT" && ! grep -q "Sin node en el PATH" "$OUT" && ! grep -q SessionStart "$H2/.claude/settings.json"'

echo "== la plantilla de los proyectos"
check "no lleva SessionStart (en cada proyecto saldría repetido con el de la global)" '! grep -q SessionStart "$ROOT/templates/claude-settings.json"'
check "al final, nada de la carpeta hostil se ejecutó"  '[ ! -e "$MARKER" ]'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
