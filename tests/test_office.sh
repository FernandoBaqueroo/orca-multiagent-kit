#!/usr/bin/env bash
# Pruebas de la comprobación de la oficina de bots (bin/office.js): con `orca bot list --json` simulado
# (tests/fixtures/fake-bot-orca.js) la oficina presente, ausente, orca no instalado, sin función de bots, tiempo
# agotado y salida ilegible; que es de solo lectura y sin shell; y que setup, update y verify no fallan por ella.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_ORCA
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-office.XXXXXX")"
trap 'rm -rf "$W"' EXIT
OUT="$W/out.txt"
FAKE="$(wpath "$ROOT/tests/fixtures/fake-bot-orca.js")"
LOG="$(wpath "$W/calls.log")"
export FAKE_BOT_LOG="$LOG"
DRIVER="$(wpath "$ROOT/bin/office.js")"

# Lo que dice la comprobación (estado y línea) con el doble en el modo $1 (y, opcional, otro OMK_ORCA y tiempo).
probe() {
  FAKE_BOT_MODE="$1" OMK_ORCA="${2:-$FAKE}" node -e '
    const o = require(process.argv[1]);
    const r = o.checkOffice({ timeoutMs: Number(process.argv[2]) });
    console.log(r.state + "|" + o.describeOffice(r).text);
  ' "$DRIVER" "${3:-4000}"
}

echo "== estados"
check "oficina presente (shogun por su descripción)" '[ "$(probe present | cut -d"|" -f1)" = present ]'
check "dice cuántos bots del equipo hay"            'probe present | grep -q "el shogun está y hay 3 de 32"'
check "oficina presente (shogun por su nombre)"      '[ "$(probe present-by-name | cut -d"|" -f1)" = present ]'
check "ausente: hay bots pero ninguno es el shogun"  '[ "$(probe absent | cut -d"|" -f1)" = absent ]'
check "ausente: dice cómo montarla"                  'probe absent | grep -q "crea la oficina de bots"'
check "ausente: sin ningún bot"                      '[ "$(probe empty | cut -d"|" -f1)" = absent ]'
check "un bot que solo nombra al shogun no cuenta"   '! probe absent | grep -q "^present"'
check "orca no instalado (ruta que no existe)"       '[ "$(probe present "$W/no-existe" | cut -d"|" -f1)" = no-orca ]'
check "sin función de bots (subcomando desconocido)" '[ "$(probe no-bots | cut -d"|" -f1)" = no-bots ]'
check "orca cerrado: no responde"                    '[ "$(probe closed | cut -d"|" -f1)" = unreachable ]'
check "tiempo agotado"                               '[ "$(probe hang "$FAKE" 400 | cut -d"|" -f1)" = unreachable ] && probe hang "$FAKE" 400 | grep -q "no contestó a tiempo"'
check "salida ilegible"                              '[ "$(probe garbage | cut -d"|" -f1)" = unreadable ]'
check "JSON con otra forma"                          '[ "$(probe wrong-shape | cut -d"|" -f1)" = unreadable ]'
check "nada de lo que dice orca se imprime"          '! probe closed | grep -q "Orca is not running"'
check "sin caracteres de control en la línea"        '! probe garbage | LC_ALL=C grep -q "[[:cntrl:]]"'

echo "== seguridad"
: > "$W/calls.log"
probe present >/dev/null
check "argumentos fijos: bot list --json"            '[ "$(cat "$W/calls.log")" = "bot list --json" ]'
HOSTILE="$W/hostile"; mkdir -p "$HOSTILE"
check "OMK_ORCA con una orden de shell no se ejecuta" '[ "$(probe present "$W/x; touch $W/pwned" | cut -d"|" -f1)" = no-orca ] && [ ! -e "$W/pwned" ]'
check "el módulo no usa shell ni escribe"            '! grep -Eq "shell: *true|exec\(|execSync|writeFile|appendFile|mkdir" "$ROOT/bin/office.js"'
check "solo lanza 'bot list --json'"                 'grep -q "const ARGS = \[.bot., .list., .--json.\]" "$ROOT/bin/office.js"'

echo "== integración (nunca rompe)"
H="$W/home"; mkdir -p "$H/.claude"
omk() { HOME="$H" USERPROFILE="$H" AGENT_KIT_HOME="$W/agents" NO_COLOR=1 node "$ROOT/bin/omk.js" "$@"; }
check "omk verify: orca simulado sin bots no cambia la salida" 'FAKE_BOT_MODE=no-bots OMK_ORCA="$FAKE" omk verify >"$OUT" 2>&1 || true; ! grep -q "Oficina de bots" "$OUT"'
omk install --no-plugin --no-hooks >/dev/null 2>&1 || true
check "omk verify avisa si falta el shogun y sale igual que sin la comprobación" '
  FAKE_BOT_MODE=absent OMK_ORCA="$FAKE" omk verify >"$OUT" 2>&1; a=$?
  FAKE_BOT_MODE=no-bots OMK_ORCA="$FAKE" omk verify >"$W/out2.txt" 2>&1; b=$?
  grep -q "falta el shogun" "$OUT" && [ "$a" = "$b" ]'
check "omk verify con la oficina presente no avisa"  'FAKE_BOT_MODE=present OMK_ORCA="$FAKE" omk verify >"$OUT" 2>&1 || true; ! grep -q "Oficina de bots" "$OUT"'
check "omk verify con orca ilegible sigue y no avisa" 'FAKE_BOT_MODE=garbage OMK_ORCA="$FAKE" omk verify >"$OUT" 2>&1 || true; ! grep -q "Oficina de bots" "$OUT"'

echo
echo "  $PASS ok, $FAIL fallos"
[ "$FAIL" -eq 0 ]
