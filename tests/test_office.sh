#!/usr/bin/env bash
# Pruebas de la comprobación de la oficina de bots (bin/office.js): con `orca bot list --json` simulado
# (tests/fixtures/fake-bot-orca.js) la oficina presente, ausente, orca no instalado, sin función de bots, tiempo
# agotado y salida ilegible; que es de solo lectura, sin shell y sin ejecutar un orca del proyecto; y que setup,
# update y verify la enseñan y no fallan por ella.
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
check "dice cuántos bots de la oficina hay (los roles no cuentan)" 'probe present | grep -q "el shogun está y hay 3 de 14 bots de la oficina"'
check "oficina completa: 14 de 14"                   'probe full | grep -q "hay 14 de 14 bots de la oficina"'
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
check "error.message que no es texto: ilegible no, sin TypeError" '[ "$(probe bad-message | cut -d"|" -f1)" = unreachable ]'
check "un array como respuesta de error es ilegible" '[ "$(probe array-error | cut -d"|" -f1)" = unreadable ]'
# shellcheck disable=SC2034  # se usa dentro de eval (check)
START=$SECONDS
check "un orca que ignora SIGTERM se corta antes de 6 s" '[ "$(probe stubborn "$FAKE" 5000 | cut -d"|" -f1)" = unreachable ] && [ $((SECONDS - START)) -le 6 ]'

echo "== seguridad"
: > "$W/calls.log"
probe present >/dev/null
check "argumentos fijos: bot list --json"            '[ "$(cat "$W/calls.log")" = "bot list --json" ]'
check "OMK_ORCA con una orden de shell no se ejecuta" '[ "$(probe present "$W/x; touch $W/pwned" | cut -d"|" -f1)" = no-orca ] && [ ! -e "$W/pwned" ]'
check "el módulo no usa shell ni escribe"            '! grep -Eq "shell: *true|exec\(|execSync|writeFile|appendFile|mkdir" "$ROOT/bin/office.js"'
check "solo lanza 'bot list --json'"                 'grep -q "const ARGS = \[.bot., .list., .--json.\]" "$ROOT/bin/office.js"'

if ! command -v cygpath >/dev/null 2>&1; then
  EVILDIR="$W/evil dir"; mkdir -p "$EVILDIR"
  # shellcheck disable=SC2016  # el nombre lleva los metacaracteres tal cual
  EVIL="$EVILDIR/"'orca;$(touch pwned) & `touch pwned2` '"'"'x'"'"
  printf '#!/bin/sh\nprintf %%s %s\n' "'"'{"ok":true,"result":{"bots":[{"name":"shogun"}]}}'"'" > "$EVIL"; chmod +x "$EVIL"
  check "OMK_ORCA ejecutable con metacaracteres se ejecuta tal cual, sin shell" '(cd "$EVILDIR" && [ "$(probe present "$EVIL" | cut -d"|" -f1)" = present ]) && [ -z "$(find "$W" -name "pwned*")" ]'
fi

echo "== seguridad: dónde se busca orca sin OMK_ORCA"
PROJ="$W/proj"; SAFE="$W/safe"; mkdir -p "$PROJ/node_modules/.bin" "$SAFE"
for d in "$PROJ" "$PROJ/node_modules/.bin" "$SAFE"; do printf '#!/bin/sh\n' > "$d/orca"; cp "$d/orca" "$d/orca.exe"; chmod +x "$d/orca" "$d/orca.exe"; done
check "ni relativas, ni la carpeta actual ni lo que cuelga; las conocidas primero; cwd fuera y SIGKILL" 'node -e '"'"'
  const assert = require("node:assert"), os = require("node:os"), path = require("node:path"), fs = require("node:fs");
  const [mod, proj, safe] = process.argv.slice(1);
  const o = require(mod), orcaCli = require(path.join(path.dirname(mod), "orca.js"));
  process.chdir(proj);
  const env = { PATH: [".", "", "node_modules/.bin", proj, path.join(proj, "node_modules", ".bin"), safe].join(path.delimiter) };
  const known = orcaCli.knownOrcaPaths(process.platform, env);
  const list = orcaCli.candidates(env);
  const name = process.platform === "win32" ? "orca.exe" : "orca";
  assert.deepStrictEqual(list, [...known, path.join(safe, name)]);
  let seen;
  o.checkOffice({ env, run: (file, args, opts) => { seen = { file, opts }; return { status: 0, stdout: "" }; } });
  assert(path.isAbsolute(seen.file));
  assert.strictEqual(seen.opts.cwd, os.homedir());
  assert.strictEqual(seen.opts.killSignal, "SIGKILL");
'"'"' "$DRIVER" "$(wpath "$PROJ")" "$(wpath "$SAFE")"'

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

echo "== showOffice: las ramas ok, warn, info y catch"
show() {
  node -e '
    const path = require("node:path");
    const office = require(path.join(process.argv[1], "office.js"));
    const states = { present: { state: "present", present: 3, total: 32 }, absent: { state: "absent", bots: 2 }, info: { state: "no-orca" } };
    office.checkOffice = () => { if (process.argv[2] === "throw") throw new Error("boom"); return states[process.argv[2]]; };
    require(path.join(process.argv[1], "setup.js")).showOffice();
  ' "$(wpath "$ROOT/bin")" "$1" >"$OUT" 2>&1
}
export NO_COLOR=1
check "rama ok"    'show present && grep -q "✓ Oficina de bots: el shogun está" "$OUT"'
check "rama warn"  'show absent && grep -q "! Oficina de bots: falta el shogun" "$OUT"'
check "rama info"  'show info && grep -q "Oficina de bots: no se comprueba" "$OUT" && ! grep -Eq "[✓!] Oficina" "$OUT"'
check "rama catch: no lanza" 'show throw && grep -q "error inesperado" "$OUT"'

echo "== omk setup y omk update (con el doble de Orca)"
STATE="$W/orca-state.json"
export FAKE_ORCA_STATE; FAKE_ORCA_STATE="$(wpath "$STATE")"
# shellcheck disable=SC2034  # se usa como \$ORCA dentro de las órdenes que check evalúa con eval
ORCA="$(wpath "$ROOT/tests/fixtures/fake-orca.js")"
H2="$W/home2"; mkdir -p "$H2/.claude" "$W/cwd"
# $1 modo, $2 OMK_ORCA, resto: argumentos de omk. Desde una carpeta que no es un proyecto.
run_omk() {
  local mode="$1" orca="$2"; shift 2
  rm -f "$STATE" "$STATE.calls"
  (cd "$W/cwd" && FAKE_BOT_MODE="$mode" OMK_ORCA="$orca" HOME="$H2" USERPROFILE="$(wpath "$H2")" AGENT_KIT_HOME="$(wpath "$W/agents2")" node "$ROOT/bin/omk.js" "$@") </dev/null >"$OUT" 2>&1
}
line() {
  case "$1" in
    present) echo "✓ Oficina de bots: el shogun está" ;;
    absent)  echo "! Oficina de bots: falta el shogun" ;;
    hang)    echo "no contestó a tiempo" ;;
    garbage) echo "no entiendo lo que contestó" ;;
  esac
}
for mode in present absent hang garbage; do
  check "omk setup con $mode: sale con 0 y lo dice"           "run_omk $mode \"\$ORCA\" setup --yes --agents claude && grep -qF \"$(line "$mode")\" \"\$OUT\""
  check "omk setup --dry-run con $mode: sale con 0 y lo dice" "run_omk $mode \"\$ORCA\" setup --dry-run --agents claude && grep -qF \"$(line "$mode")\" \"\$OUT\""
  check "omk update con $mode: sale con 0 y lo dice"          "run_omk $mode \"\$ORCA\" update --offline --yes --agents claude && grep -qF \"$(line "$mode")\" \"\$OUT\""
done
# Sin CLI de Orca, setup y update ya fallan por el plugin (no por la oficina): setup para antes de comprobarla.
check "omk setup sin orca: falla por el plugin, sin error de la oficina"   '! run_omk present "$W/no-existe" setup --yes --agents claude && grep -q "no responde" "$OUT" && ! grep -q "TypeError" "$OUT"'
check "omk setup --dry-run sin orca: igual"                               '! run_omk present "$W/no-existe" setup --dry-run --agents claude && ! grep -q "TypeError" "$OUT"'
check "omk update sin orca: dice que no encuentra el CLI"                 'run_omk present "$W/no-existe" update --offline --yes --agents claude || true; grep -q "no encuentro el CLI de Orca" "$OUT" && ! grep -q "TypeError" "$OUT"'

echo
echo "  $PASS ok, $FAIL fallos"
[ "$FAIL" -eq 0 ]
