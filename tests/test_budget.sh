#!/usr/bin/env bash
# Pruebas de omk budget (consumo): ver, set, recomendado, perfiles de Orca, propuesta en install/update y
# avisos de verify, en un $HOME, unos perfiles de Orca y un proyecto desechables. Solo ficheros sintéticos.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Estas variables apuntan a la configuración real (Orca las inyecta); heredadas, el $HOME desechable no aísla nada.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_PAUSE
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }

# Node en Windows no entiende rutas /c/...: las variables de entorno van en formato Windows.
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-budget.XXXXXX")"; trap 'rm -rf "$W"' EXIT
H="$W/home"; mkdir -p "$H/.claude"
PR="$W/profiles"; mkdir -p "$PR/aaaaaaaa-1111/home" "$PR/bbbbbbbb-2222/home"
P="$W/proj"; mkdir -p "$P"
OUT="$W/out.txt"
export NO_COLOR=1
export HOME USERPROFILE AGENT_KIT_HOME OMK_ORCA_PROFILES
HOME="$(wpath "$H")"; USERPROFILE="$HOME"; AGENT_KIT_HOME="$(wpath "$H/.agents")"; OMK_ORCA_PROFILES="$(wpath "$PR")"
G="$H/.claude/settings.json"
P1="$PR/aaaaaaaa-1111/home/settings.json"
P2="$PR/bbbbbbbb-2222/home/settings.json"
F="$P/ORCHESTRATION.md"
BJ="$H/.agents/budget.json"
BUDGET_JS="$(wpath "$ROOT/bin/budget.js")"
export BUDGET_JS

budget() { (cd "$P" && node "$ROOT/bin/omk.js" budget "$@") </dev/null >"$OUT" 2>&1; }
# Con terminal simulado: $1 = s|n (la respuesta a todas las preguntas) y luego los argumentos de omk budget.
interactive() {
  local answer="$1"; shift
  (cd "$P" && node -e 'const b = require(process.env.BUDGET_JS); b.main(JSON.parse(process.argv[1]), { agentsHome: process.env.AGENT_KIT_HOME, interactive: true, ask: async (q) => { console.log("PREGUNTA " + q.trim()); return process.argv[2] === "s"; } }).then((c) => process.exit(c));' "$(node -e 'console.log(JSON.stringify(process.argv.slice(1)))' "$@")" "$answer") </dev/null >"$OUT" 2>&1
}
said()   { grep -qF -- "$1" "$OUT"; }
json()   { node -p "const d = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); String(d[process.argv[2]])" "$(wpath "$1")" "$2"; }
line()   { grep -qxF -- "$1" "$F"; }
nbackups() { ls "$H/.agents/backups" 2>/dev/null | wc -l | tr -d ' '; }
nested()  { node -p "const d = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); String(process.argv[2].split('.').reduce((o, k) => (o == null ? o : o[k]), d))" "$(wpath "$1")" "$2"; }
# La propuesta de setup/install/update, con terminal simulado: $1 = s|n (respuesta) y $2 = yes|no (--yes).
propose() {
  (cd "$P" && node -e 'const b = require(process.env.BUDGET_JS); b.propose({ agentsHome: process.env.AGENT_KIT_HOME, project: process.cwd(), yes: process.argv[2] === "yes", interactive: true, ask: async (q) => { console.log("PREGUNTA " + q.trim()); return process.argv[1] === "s"; } }).then((ok) => process.exit(ok ? 0 : 1));' "$1" "$2") </dev/null >"$OUT" 2>&1
}
fixtures() {
  printf '{\n  "model": "opus[1m]",\n  "effortLevel": "high",\n  "theme": "dark"\n}\n' > "$G"
  printf '{"model":"opus[1m]","hooks":{"X":[]}}' > "$P1"
  printf '{"model":"sonnet"}' > "$P2"
  sed 's/^- Máximo de workers simultáneos: 2$/- Máximo de workers simultáneos: 3/; /^- Capturas por revisión visual/d' "$ROOT/templates/ORCHESTRATION.md" > "$F"
  rm -rf "$H/.agents"
}

echo "== la plantilla"
check "pasa a 2 workers y trae el tope de capturas"       'grep -qx -- "- Máximo de workers simultáneos: 2" "$ROOT/templates/ORCHESTRATION.md" && grep -q -- "^- Capturas por revisión visual: 10" "$ROOT/templates/ORCHESTRATION.md"'

echo "== omk budget (ver)"
fixtures
check "marca «[1m]», workers, capturas y umbral"           'budget && said "Consumo" && said "«[1m]»: recomendado opus" && said "recomendado 2" && said "sin tope" && said "recomendado 150000" && said "omk budget recomendado"'
check "enseña los perfiles de Orca"                        'said "aaaaaaaa modelo" && said "bbbbbbbb modelo" && said "omk budget set --profiles"'
check "ver no escribe nada y sale con 0"                   '[ "$(nbackups)" = 0 ] && [ ! -e "$BJ" ] && [ "$(json "$G" model)" = "opus[1m]" ]'
check "sin ORCHESTRATION.md lo dice y sigue"               'rm -f "$F" && budget && said "no hay ORCHESTRATION.md"'

echo "== omk budget set: «sí», copia y claves ajenas"
fixtures
check "sin terminal ni --yes no cambia nada y falla"       '! budget set --model sonnet && said "Sin terminal interactivo" && [ "$(json "$G" model)" = "opus[1m]" ] && [ "$(nbackups)" = 0 ]'
check "--yes cambia el modelo"                              'budget set --model sonnet --yes && [ "$(json "$G" model)" = sonnet ]'
check "conserva el esfuerzo y las demás claves"            '[ "$(json "$G" effortLevel)" = high ] && [ "$(json "$G" theme)" = dark ]'
check "deja una copia del settings.json anterior"          '[ "$(nbackups)" = 1 ] && find "$H/.agents/backups" -name settings.json | grep -q . && grep -q "opus\[1m\]" "$(find "$H/.agents/backups" -name settings.json | head -1)"'
check "dice cómo deshacerlo"                                'said "omk restore"'
check "no toca los perfiles de Orca sin --profiles"        '[ "$(json "$P1" model)" = "opus[1m]" ] && said "no se tocan sin --profiles"'
check "repetir lo mismo no cambia nada ni copia"           'budget set --model sonnet --yes && said "Sin cambios" && [ "$(nbackups)" = 1 ]'
check "no deja ficheros temporales"                         '[ "$(find "$H" "$PR" "$P" -name "*.omk-*" | wc -l | tr -d " ")" = 0 ]'
check "--effort escribe effortLevel"                        'budget set --effort xhigh --yes && [ "$(json "$G" effortLevel)" = xhigh ] && [ "$(json "$G" model)" = sonnet ]'

echo "== workers, capturas y umbral"
check "escribe workers y capturas en ORCHESTRATION.md"     'budget set --max-workers 2 --max-shots 8 --yes && line "- Máximo de workers simultáneos: 2" && line "- Capturas por revisión visual: 8"'
check "la línea de capturas va tras la de workers"         '[ "$(grep -n "Capturas por revisión" "$F" | cut -d: -f1)" = "$(( $(grep -n "Máximo de workers" "$F" | cut -d: -f1) + 1 ))" ]'
check "el umbral va a ~/.agents/budget.json"               'budget set --threshold 120000 --yes && [ "$(json "$BJ" threshold)" = 120000 ]'
check "cambia una línea con comentario sin perderlo"       'cp "$ROOT/templates/ORCHESTRATION.md" "$F" && budget set --max-shots 6 --yes && grep -q -- "^- Capturas por revisión visual: 6 *<!--" "$F"'
check "respeta CRLF"                                        'node -e "const fs=require(\"fs\");const f=process.argv[1];fs.writeFileSync(f,fs.readFileSync(f,\"utf8\").replace(/\r?\n/g,\"\r\n\"))" "$(wpath "$F")" && budget set --max-workers 1 --yes && [ "$(grep -c $'"'"'\r$'"'"' "$F")" = "$(wc -l < "$F" | tr -d " ")" ]'

echo "== valores no válidos (no se escribe nada)"
fixtures
for bad_args in "--model opus[1m]" "--model gpt" "--model" "--effort max" "--effort alto" "--max-workers 0" "--max-workers abc" "--max-workers 99" "--max-shots -1" "--threshold 5" "--threshold 1e6" "--rol x" ""; do
  # shellcheck disable=SC2086  # los argumentos se separan a propósito
  check "rechaza «${bad_args}»"                               "! budget set $bad_args --yes && [ \"\$(json \"\$G\" model)\" = 'opus[1m]' ] && [ ! -e \"\$BJ\" ] && [ \"\$(nbackups)\" = 0 ]"
done
check "el código de salida de un valor no válido es 2"      '(cd "$P" && node "$ROOT/bin/omk.js" budget set --effort max --yes) </dev/null >/dev/null 2>&1 || [ "$?" = 2 ]'
printf '{ no es json' > "$G"
check "un settings.json que no es JSON no se toca ni dice «ya está así»" '! budget set --model haiku --yes; grep -qx "{ no es json" "$G" && said "no es JSON válido" && said "No he cambiado nada" && ! said "ya está así"'
check "recomendado con un settings.json no válido tampoco dice «ya está así»" '! budget recomendado --yes; said "no es JSON válido" && ! said "ya está así"'

echo "== perfiles de Orca"
fixtures
check "--profiles --yes quita el «[1m]» de los perfiles"   'budget set --profiles --yes && [ "$(json "$P1" model)" = opus ] && [ "$(json "$P2" model)" = sonnet ]'
check "conserva las demás claves del perfil"                'grep -q "\"hooks\"" "$P1"'
check "deja copia del perfil"                               'find "$H/.agents/backups" -type f | grep -q "profiles"'
fixtures
check "--model con --profiles lo pone también en los perfiles" 'budget set --model haiku --profiles --yes && [ "$(json "$G" model)" = haiku ] && [ "$(json "$P1" model)" = haiku ] && [ "$(json "$P2" model)" = haiku ]'
fixtures
check "con terminal pregunta por el «[1m]» del perfil y con «sí» lo corrige" 'interactive s set --max-workers 2 && said "PREGUNTA › ¿Corrijo" && said "PREGUNTA › ¿Aplico"'
fixtures
check "el «no» deja el perfil como estaba"                  '! interactive n set --max-workers 2 && [ "$(json "$P1" model)" = "opus[1m]" ] && line "- Máximo de workers simultáneos: 3"'
fixtures
check "el «sí» a la pregunta corrige el perfil"             'interactive s set --max-workers 2 && [ "$(json "$P1" model)" = opus ] && line "- Máximo de workers simultáneos: 2"'
fixtures
check "con terminal, un «no» a los cambios no escribe"      '! interactive n set --model sonnet && [ "$(json "$G" model)" = "opus[1m]" ]'

echo "== omk budget recomendado"
fixtures
check "con «no» no cambia nada"                             '! interactive n recomendado && [ "$(json "$G" model)" = "opus[1m]" ] && [ ! -e "$BJ" ] && line "- Máximo de workers simultáneos: 3"'
check "con --yes pone los valores recomendados"             'budget recomendado --yes && [ "$(json "$G" model)" = opus ] && line "- Máximo de workers simultáneos: 2" && line "- Capturas por revisión visual: 10" && [ "$(json "$BJ" threshold)" = 150000 ]'
check "no impone modelo a quien no lo tiene"                'rm "$G" && budget recomendado --yes && [ ! -e "$G" ]'
check "ya recomendado: dice que no hay cambios"             'budget recomendado --yes && said "Sin cambios"'
check "la vista solo marca lo que no se tocó (el perfil)"   'budget && said "1 valor se sale" && said "aaaaaaaa modelo"'

echo "== omk install propone, no impone"
fixtures
OMK="node $ROOT/bin/omk.js"
check "omk install (sin terminal) solo avisa"               '(cd "$P" && $OMK install --agents claude --no-plugin) </dev/null >"$OUT" 2>&1 && said "se salen de lo recomendado" && said "omk budget recomendado" && [ "$(json "$G" model)" = "opus[1m]" ] && [ ! -e "$BJ" ]'
check "avisa de los perfiles con «[1m]» sin tocarlos"       'said "perfil de Orca lleva" && [ "$(json "$P1" model)" = "opus[1m]" ]'
check "install --yes NO toca el consumo: solo avisa"         '(cd "$P" && $OMK install --agents claude --no-plugin --yes) </dev/null >"$OUT" 2>&1 && said "--yes aprueba el plugin, no el consumo" && said "omk budget recomendado" && [ "$(json "$G" model)" = "opus[1m]" ] && [ ! -e "$BJ" ] && [ "$(json "$P1" model)" = "opus[1m]" ]'
check "setup --yes tampoco lo toca"                         '(cd "$P" && $OMK setup --yes --no-plugin --no-path --agents claude) </dev/null >"$OUT" 2>&1 && said "no cambio nada" && [ "$(json "$G" model)" = "opus[1m]" ] && [ ! -e "$BJ" ]'
check "el comando explícito sí lo aplica sin terminal"      'budget recomendado --yes && [ "$(json "$G" model)" = opus ] && [ "$(json "$BJ" threshold)" = 150000 ] && [ "$(json "$P1" model)" = "opus[1m]" ]'
check "conserva las claves y los hooks de install"          '[ "$(json "$G" theme)" = dark ] && grep -q "Orca Multiagent Kit" "$G"'
fixtures
check "la propuesta con terminal y «no» no cambia nada"     'propose n no; grep -q "PREGUNTA" "$OUT" && line "- Máximo de workers simultáneos: 3" && [ "$(json "$G" model)" = "opus[1m]" ]'
check "con terminal y «sí» la aplica (con copia)"           'propose s no && line "- Máximo de workers simultáneos: 2" && [ "$(json "$G" model)" = opus ] && [ "$(json "$BJ" threshold)" = 150000 ] && [ "$(nbackups)" = 1 ] && [ "$(json "$P1" model)" = "opus[1m]" ]'
fixtures
check "con terminal y --yes no pregunta ni aplica"          'propose s yes; ! grep -q "PREGUNTA" "$OUT" && said "--yes aprueba el plugin, no el consumo" && line "- Máximo de workers simultáneos: 3" && [ "$(json "$G" model)" = "opus[1m]" ] && [ ! -e "$BJ" ]'
check "install --dry-run no escribe"                        'rm -f "$BJ" && (cd "$P" && $OMK install --agents claude --no-plugin --dry-run) </dev/null >"$OUT" 2>&1 && [ ! -e "$BJ" ]'

echo "== omk update: un valor fijado solo cambia si lo aceptas"
fixtures
rm -rf "$H/.agents"
upd() { (cd "$P" && $OMK update --offline --agents claude --no-plugin "$@") </dev/null >"$OUT" 2>&1; }
check "update (sin terminal) no cambia el 3 y lo propone"   'upd && line "- Máximo de workers simultáneos: 3" && said "ORCHESTRATION.md" && said "se salen de lo recomendado"'
check "añade la línea nueva de capturas con el valor de la plantilla" 'line "- Capturas por revisión visual: 10        <!-- solo las pantallas que cambian; sin número = sin tope -->"'
check "update --yes tampoco lo cambia: solo avisa"           'upd --yes && line "- Máximo de workers simultáneos: 3" && said "--yes aprueba el plugin, no el consumo"'
check "el comando explícito lo baja a 2"                    'budget recomendado --yes && line "- Máximo de workers simultáneos: 2"'
check "y con el 2 ya puesto no propone nada de workers"     'upd; ! said "workers simultáneos"'

echo "== omk verify: avisos que no son fallos"
fixtures
(cd "$P" && $OMK install --agents claude --no-plugin) </dev/null >/dev/null 2>&1
printf '{\n  "model": "opus[1m]"\n}\n' > "$G"
printf '{"model":"opus[1m]"}' > "$P1"
sed 's/^- Máximo de workers simultáneos: 2$/- Máximo de workers simultáneos: 4/; s/^- Capturas por revisión visual:.*$/- Capturas por revisión visual: sin tope/' "$ROOT/templates/ORCHESTRATION.md" > "$F"
rm -f "$BJ"
verify() { (cd "$P" && $OMK verify) </dev/null >"$OUT" 2>&1; }
check "verify avisa pero sale con 0"                        'verify && said "Todo correcto"'
check "avisa del «[1m]» global y del perfil"                'said "settings.json: el modelo «opus[1m]»" && said "perfil de Orca aaaaaaaa"'
check "avisa de workers, capturas y umbral"                 'said "4 workers simultáneos" && said "capturas por revisión visual sin tope" && said "sin umbral de conversación"'
check "cuenta los avisos aparte de las comprobaciones"      'said "5 avisos"'
check "los avisos no son fallos (ningún «fallo»)"           '! said "fallo"'
check "un fallo real sigue dando error aunque haya avisos"  'rm -f "$H/.agents/models.md" && ! verify && said "fallo"'
(cd "$P" && $OMK install --agents claude --no-plugin) </dev/null >/dev/null 2>&1
budget recomendado --yes --profiles
check "con todo recomendado, verify no avisa"               'verify && said "Todo correcto" && ! said "aviso"'

echo "== verify avisa de ficheros de configuración corruptos"
printf '{ roto' > "$G"
printf '[1,2]' > "$P2"
printf 'no es json' > "$BJ"
check "avisa de settings.json, perfil y budget.json ilegibles y sale con 0" 'verify && said "no es JSON válido" && said "perfil de Orca bbbbbbbb: settings.json no es un objeto JSON" && said "budget.json: no es JSON válido" && said "no puedo comprobar" && said "Todo correcto"'
printf '{"model":"sonnet"}' > "$P2"

echo "== un modelo que era solo «[1m]»"
fixtures
printf '{"model":"[1m]","theme":"dark"}' > "$G"
check "no escribe model vacío: omite el cambio y lo dice"  'budget recomendado --yes; [ "$(json "$G" model)" = "[1m]" ] && said "no deja alias"'
check "el resto de la configuración sigue"                  '[ "$(json "$G" theme)" = dark ] && line "- Máximo de workers simultáneos: 2"'

echo "== escritura: reintento, limpieza, enlaces y modo"
WD="$W/ñandú"; mkdir -p "$WD"
printf '{"a":1}' > "$WD/settings.json"
WDW="$(wpath "$WD")"; export WDW
rename_flaky() { # $1 = nº de fallos antes de acertar (99 = siempre) · $2 = código
  node -e 'const fs = require("fs"); const b = require(process.env.BUDGET_JS); let fails = Number(process.argv[1]); const real = fs.renameSync;
    fs.renameSync = (a, c) => { if (fails-- > 0) { const e = new Error("rename: " + process.argv[2]); e.code = process.argv[2]; throw e; } return real(a, c); };
    try { b.writeAtomic(process.env.WDW + require("path").sep + "settings.json", "{\"a\":2}\n"); console.log("ESCRITO"); } catch (e) { console.log("FALLO " + e.code); process.exit(3); }' "$1" "$2" </dev/null >"$OUT" 2>&1
}
check "un EPERM pasajero en el rename se reintenta"         'rename_flaky 2 EPERM && said ESCRITO && [ "$(json "$WD/settings.json" a)" = 2 ]'
check "un EBUSY pasajero también"                           'rename_flaky 1 EBUSY && said ESCRITO'
check "un fallo que no se va falla y no deja el .tmp (ruta no ASCII)" '! rename_flaky 99 EBUSY && said "FALLO EBUSY" && [ "$(find "$WD" -name "*.omk-*" | wc -l | tr -d " ")" = 0 ] && [ "$(json "$WD/settings.json" a)" = 2 ]'
check "un error que no es de bloqueo no se reintenta"       '! rename_flaky 1 ENOSPC && said "FALLO ENOSPC"'
fixtures
printf '{"model":"opus[1m]"}' > "$W/real.json"
rm -f "$G"
if node -e 'require("fs").symlinkSync(process.argv[1], process.argv[2])' "$(wpath "$W/real.json")" "$(wpath "$G")" 2>/dev/null; then
  check "un settings.json que es un enlace no se reescribe"  '! budget set --model sonnet --yes && said "no es un fichero normal" && [ "$(json "$W/real.json" model)" = "opus[1m]" ] && [ "$(nbackups)" = 0 ]'
  rm -f "$G"
else
  ok "un settings.json que es un enlace no se reescribe (SKIPPED: este sistema no deja crear enlaces)"
fi
fixtures
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ok "conserva el modo del fichero (SKIPPED: Windows no tiene modos POSIX)" ;;
  *) chmod 600 "$G"
     check "conserva el modo del fichero"                   'budget set --model sonnet --yes && [ "$(node -p "(require(\"fs\").statSync(process.argv[1]).mode & 0o777).toString(8)" "$G")" = 600 ]' ;;
esac

echo "== el umbral: «threshold» y «umbral»"
fixtures
mkdir -p "$H/.agents"
printf '{"umbral":200000,"nota":"mía"}' > "$BJ"
check "lee «umbral» como valor del usuario (no lo da por ausente)" 'budget && said "200000" && ! said "sin definir"'
check "la propuesta no lo cuenta como ausente"              'propose s no; ! said "umbral de conversación" && [ "$(json "$BJ" umbral)" = 200000 ]'
check "set --threshold escribe en la clave que ya había"    'budget set --threshold 120000 --yes && [ "$(json "$BJ" umbral)" = 120000 ] && [ "$(json "$BJ" threshold)" = undefined ] && [ "$(json "$BJ" nota)" = "mía" ]'
printf '{"threshold":90000,"umbral":200000}' > "$BJ"
check "si están las dos, manda «threshold» (como omk usage)" 'budget && said "90000"'
rm -f "$BJ"

echo "== --effort: modelSettings solo con ID completo; si no, aviso claro"
fixtures
check "con un alias avisa de que los modelos nuevos lo ignoran" 'budget set --effort low --yes && [ "$(json "$G" effortLevel)" = low ] && said "modelSettings" && said "Claude Code ≥ 2.1.251" && said "/effort"'
printf '{"model":"claude-sonnet-5","modelSettings":{"claude-opus-5":{"effortLevel":"low"}},"theme":"dark"}' > "$G"
check "con un ID completo lo escribe también en modelSettings" 'budget set --effort xhigh --yes && [ "$(nested "$G" modelSettings.claude-sonnet-5.effortLevel)" = xhigh ] && [ "$(json "$G" effortLevel)" = xhigh ] && ! said "/effort"'
check "conserva lo que ya había en modelSettings"           '[ "$(nested "$G" modelSettings.claude-opus-5.effortLevel)" = low ] && [ "$(json "$G" theme)" = dark ]'
check "repetir no cambia nada"                              'budget set --effort xhigh --yes && said "Sin cambios"'
ms_keys() { node -p "Object.keys(JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).modelSettings).join()" "$(wpath "$1")"; }
printf '{"model":"claude-opus-5-5[1m]"}' > "$G"
check "con un ID con «[1m]» escribe en la clave canónica"     'budget set --effort high --yes && [ "$(ms_keys "$G")" = claude-opus-5-5 ] && [ "$(nested "$G" modelSettings.claude-opus-5-5.effortLevel)" = high ] && [ "$(json "$G" model)" = "claude-opus-5-5[1m]" ]'
printf '{"model":"claude-sonnet-5-5-20261101"}' > "$G"
check "con un ID con sufijo de fecha escribe en la clave canónica" 'budget set --effort medium --yes && [ "$(ms_keys "$G")" = claude-sonnet-5-5 ] && [ "$(nested "$G" modelSettings.claude-sonnet-5-5.effortLevel)" = medium ]'
printf '{"model":"claude-sonnet-5-5-20261101[1m]"}' > "$G"
check "con fecha y «[1m]» a la vez, también"                  'budget set --effort low --yes && [ "$(ms_keys "$G")" = claude-sonnet-5-5 ]'
check "repetir con el ID sin normalizar no cambia nada"       'budget set --effort low --yes && said "Sin cambios"'

echo
echo "== $PASS ok, $FAIL fallos"
[ "$FAIL" -eq 0 ]
