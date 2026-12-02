#!/usr/bin/env bash
# Pruebas de omk usage con registros sintéticos (tests/fixtures/usage): nada de datos reales.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
skip() { SKIP=$((SKIP+1)); printf '  SKIP  %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-usage.XXXXXX")"; trap 'chmod -R u+rwx "$W" 2>/dev/null || true; rm -rf "$W"' EXIT
OUT="$W/out.txt"
CFG="$W/claude"; mkdir -p "$CFG" "$W/agents" "$W/appdata"
cp -R "$ROOT/tests/fixtures/usage/projects" "$CFG/projects"
# El orden de lectura sale de la fecha de los ficheros: la sesión retomada (dddd…) y el subagente (ffff…) son posteriores a su original.
find "$CFG/projects" -name '*.jsonl' -exec touch -t 202611300000 {} +
touch -t 202611300100 "$CFG/projects/-sint-beta/dddddddd-4444-4444-8444-444444444444.jsonl" \
  "$CFG/projects/-sint-falpha/ffffffff-6666-4666-8666-666666666666/subagents/agent-x.jsonl"
export NO_COLOR=1 CLAUDE_CONFIG_DIR="$CFG" AGENT_KIT_HOME="$W/agents" APPDATA="$W/appdata"
tree_hash() { (cd "$CFG" && find projects -type f | LC_ALL=C sort | while IFS= read -r f; do cksum < "$f"; done | cksum); }
BEFORE="$(tree_hash)"; export BEFORE  # lo leen los check (eval), que ShellCheck no ve

usage() { node "$ROOT/bin/omk.js" usage "$@" </dev/null >"$OUT" 2>&1; }
said()  { grep -qF -- "$1" "$OUT"; }
row()   { grep -E -- "$1" "$OUT" | head -1; }
# Un valor de la salida JSON (ruta con puntos).
jq_()   { node -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((x,k)=>x==null?x:x[k],o);process.stdout.write(String(v))' "$OUT" "$1"; }

echo "== mensajes repetidos, líneas dañadas y subagentes"
check "cuenta una vez cada mensaje (tres bloques = uno)"  'usage && row "^aaaaaaaa  +[0-9]" | grep -Eq "^aaaaaaaa +[0-9-]+ +2 +201\.000 +15 +500 +130 +200\.305 +⚠"'
check "el subagente tiene su propia fila"                'row "^aaaaaaaa sub" | grep -Eq "^aaaaaaaa sub +[0-9-]+ +1 +500 +3 +100 +20 +603"'
check "una sesión retomada no repite los mensajes copiados" 'row "^dddddddd" | grep -Eq "^dddddddd +[0-9-]+ +1 +7\.000 +1 +10 +2 +7\.011" && row "^bbbbbbbb" | grep -Eq "^bbbbbbbb +[0-9-]+ +2 +11\.000 +220 +110 +25 +6\.180"'
check "un mensaje del registro principal y del subagente cuenta una vez" 'row "^ffffffff sub" | grep -Eq "^ffffffff sub +[0-9-]+ +1 +600 +6 +60 +6 +666" && row "^ffffffff  +[0-9]" | grep -Eq "^ffffffff +[0-9-]+ +1 +400 +4 +40 +4 +0"'
check "avisa de las líneas dañadas sin fallar"           'said "1 línea dañada o demasiado larga ignorada"'
check "el total suma lo deduplicado"                     'said "Total: 7 sesiones (se enseñan 7) · 10 mensajes · 220.500 releídos · 249 nuevos · 820 escritos · 197 salida"'
check "ordena por tokens releídos"                       '[ "$(sed -n "3p" "$OUT" | cut -c1-8)" = "aaaaaaaa" ] && [ "$(sed -n "4p" "$OUT" | cut -c1-8)" = "bbbbbbbb" ]'

echo "== umbral"
check "por defecto, 150.000: marca solo la que pasa"     'usage && said "umbral de historial 150.000 tokens" && [ "$(grep -c "⚠ *$" "$OUT")" = 1 ] && said "⚠ 1 sesión pasa del umbral" && said "propón un chat nuevo"'
check "--threshold sube el umbral y no marca ninguna"    'usage --threshold 300.000 && said "300.000 tokens" && said "Ninguna sesión pasa del umbral" && ! said "⚠"'
check "--threshold lo baja y marca más sesiones"         'usage --threshold 6000 && said "3 sesiones pasan del umbral"'
echo '{"threshold": 7000}' > "$W/agents/budget.json"
check "sin --threshold usa el de ~/.agents/budget.json"  'usage && said "umbral de historial 7.000 tokens" && said "2 sesiones pasan del umbral"'
check "--threshold manda sobre budget.json"              'usage --threshold 300000 && said "Ninguna sesión pasa del umbral"'
echo 'esto no es json' > "$W/agents/budget.json"
check "un budget.json roto no impide medir"              'usage && said "umbral de historial 150.000 tokens"'
rm -f "$W/agents/budget.json"

echo "== periodo, --top y --session"
check "--since con fecha filtra por mensaje"             'usage --since 2026-11-27 && said "desde 2026-11-27" && said "Total: 2 sesiones" && ! said "ffffffff"'
check "--since que no alcanza nada lo dice"              'usage --since 2026-12-31 && said "No hay mensajes con consumo"'
check "--top limita las filas, no el total"              'usage --top 1 && said "se enseñan 1" && said "Total: 7 sesiones" && [ "$(grep -c "^[a-f0-9]\{8\}" "$OUT")" = 1 ]'
check "--session deja solo esa sesión y sus subagentes"  'usage --session ffffffff && said "Total: 2 sesiones (se enseñan 2) · 2 mensajes · 1.000 releídos" && ! said "aaaaaaaa"'
check "--session acepta el id entero y mayúsculas"       'usage --session BBBBBBBB-2222-4222-8222-222222222222 && said "Total: 1 sesión (se enseñan 1) · 2 mensajes · 11.000 releídos"'
check "--session muestra todas sus filas aunque --top sea menor" 'usage --json --top 1 --session ffffffff && [ "$(jq_ sessions.length)" = 2 ] && [ "$(jq_ totals.sessions)" = 2 ]'
check "--session no queda fuera de --top"              'usage --json --top 1 --session bbbbbbbb && [ "$(jq_ sessions.0.session)" = bbbbbbbb ] && [ "$(jq_ totals.sessions)" = 1 ] && [ "$(jq_ totals.cache_read)" = 11000 ]'
check "--session sin coincidencias lo dice"              'usage --session 99999999 && said "No hay mensajes con consumo"'
check "--session inválido sale con error"                '! usage --session xyz && said "--session xyz" && ! usage --session "../etc/passwd" && ! usage --session'
NOW="$W/ahora"; mkdir -p "$NOW/projects/-sint-reciente"
node -e '
const fs = require("fs");
const line = (id, ago) => JSON.stringify({ type: "assistant", isSidechain: false, timestamp: new Date(Date.now() - ago).toISOString(), sessionId: "eeeeeeee-5555-4555-8555-555555555555", cwd: "/home/sint/reciente", requestId: "req_" + id, message: { id: "msg_" + id, usage: { input_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 } } });
fs.writeFileSync(process.argv[1], [line("viejo", 3 * 864e5), line("hoy", 3600e3)].join("\n") + "\n");
' "$NOW/projects/-sint-reciente/eeeeeeee-5555-4555-8555-555555555555.jsonl"
check "--since 1d deja fuera lo de hace 3 días"          'CLAUDE_CONFIG_DIR="$NOW" usage --since 1d && row "^eeeeeeee" | grep -Eq "^eeeeeeee +[0-9-]+ +1 +100 "'
check "--since 7d los incluye a los dos"                 'CLAUDE_CONFIG_DIR="$NOW" usage --since 7d && row "^eeeeeeee" | grep -Eq "^eeeeeeee +[0-9-]+ +2 +200 "'

echo "== --json"
check "es JSON válido con las mismas cifras"             'usage --json && [ "$(jq_ totals.sessions)" = 7 ] && [ "$(jq_ totals.messages)" = 10 ] && [ "$(jq_ totals.cache_read)" = 220500 ] && [ "$(jq_ threshold)" = 150000 ] && [ "$(jq_ totals.over)" = 1 ] && [ "$(jq_ skipped.corrupt_lines)" = 1 ] && [ "$(jq_ skipped.unreadable_dirs)" = 0 ]'
check "primera sesión del JSON, sin proyecto por defecto" '[ "$(jq_ sessions.0.session)" = aaaaaaaa ] && [ "$(jq_ sessions.0.context)" = 200305 ] && [ "$(jq_ sessions.0.over)" = true ] && [ "$(jq_ sessions.0.subagent)" = false ] && [ "$(jq_ sessions.0.project)" = undefined ] && [ "$(jq_ sessions.0.sessionId)" = undefined ]'
check "--json --projects añade el nombre del proyecto"   'usage --json --projects && [ "$(jq_ sessions.0.project)" = alpha ]'
check "--json respeta --top y --threshold"               'usage --json --top 2 --threshold 6000 && [ "$(jq_ sessions.1.session)" = bbbbbbbb ] && [ "$(jq_ sessions.2)" = undefined ] && [ "$(jq_ totals.over)" = 3 ]'

echo "== privacidad: solo cifras"
check "por defecto no sale ningún nombre de proyecto"    'usage && ! grep -Eqi "alpha|beta|falpha|gamma|mal|proyecto" "$OUT"'
check "ni en JSON"                                       'usage --json && ! grep -Eqi "alpha|beta|falpha|gamma|project|cwd" "$OUT"'
check "la salida no lleva contenido ni rutas"            'usage && ! grep -Eqi "SECRETO|mensaje del usuario|fichero\.txt|/home|Users|sint|\\\\" "$OUT"'
check "ni la de JSON"                                    'usage --json && ! grep -Eqi "SECRETO|mensaje del usuario|fichero\.txt|/home|Users|sint|\\\\|content" "$OUT"'
check "--projects da solo el último componente del cwd"  'usage --projects && said "proyecto" && row "^aaaaaaaa  +alpha" | grep -q "alpha" && row "^bbbbbbbb" | grep -Eq "^bbbbbbbb +beta " && ! grep -Eqi "SECRETO|/home|Users|sint|\\\\" "$OUT"'
check "sin cwd sale «?», nunca la carpeta codificada"    'row "^ffffffff sub" | grep -Eq "^ffffffff sub +\? " && ! said "-sint-" && ! said "falpha-"'
check "una ruta manipulada no cuela secuencias de control" 'usage --projects && ! LC_ALL=C grep -q "$(printf "\033")" "$OUT" && ! LC_ALL=C grep -q "$(printf "\007")" "$OUT" && row "^cccccccc" | grep -Eq "\?\?31mmal"'
check "cifras que no lo son o fuera de rango cuentan 0"  'usage && row "^cccccccc" | grep -Eq "^cccccccc +[0-9-]+ +2 +0 +0 +0 +10 +0 *$"'
check "no escribe nada en los registros"                 '[ "$(tree_hash)" = "$BEFORE" ] && [ "$(find "$W/agents" -type f | wc -l | tr -d " ")" = 0 ]'

echo "== ficheros y carpetas que no se pueden leer, líneas enormes"
mkdir -p "$W/agents/budget.json"
check "un budget.json ilegible no aborta y no saca rutas" 'usage && said "umbral de historial 150.000 tokens" && said "1 fichero o carpeta sin poder leer" && ! grep -qF "$W" "$OUT"'
rmdir "$W/agents/budget.json"
BADAPP="$W/badapp"; mkdir -p "$BADAPP/orca"; : > "$BADAPP/orca/claude-profiles"
check "un perfil de Orca que no es carpeta no aborta"    'APPDATA="$BADAPP" usage && said "Total: 7 sesiones" && ! grep -qF "$W" "$OUT"'
check "--dir con un fichero no aborta ni saca la ruta"   'usage --dir "$BADAPP/orca/claude-profiles" && said "Total: 7 sesiones" && ! grep -qF "$W" "$OUT"'
PERM="$W/perm"; mkdir -p "$PERM/projects/-sint-x" "$PERM/projects/-sint-y"
cp "$ROOT/tests/fixtures/usage/projects/-sint-beta/bbbbbbbb-2222-4222-8222-222222222222.jsonl" "$PERM/projects/-sint-y/"
chmod 000 "$PERM/projects/-sint-x"
if ls "$PERM/projects/-sint-x" >/dev/null 2>&1; then
  skip "carpeta sin permiso (este sistema no la bloquea: no se puede probar)"
else
  check "una carpeta sin permiso se cuenta y no aborta"  'CLAUDE_CONFIG_DIR="$PERM" usage && said "Total: 1 sesión" && said "1 fichero o carpeta sin poder leer" && ! said "2 ficheros" && ! grep -qF "$W" "$OUT"'
fi
chmod 755 "$PERM/projects/-sint-x"
HUGE="$W/huge"; mkdir -p "$HUGE/projects/-sint-h"
node -e '
const fs = require("fs");
const good = (id, cr) => JSON.stringify({ type: "assistant", isSidechain: false, timestamp: "2026-11-20T10:00:00.000Z", sessionId: "99999999-7777-4777-8777-777777777777", requestId: "req_" + id, message: { id: "msg_" + id, usage: { input_tokens: 1, cache_read_input_tokens: cr, cache_creation_input_tokens: 0, output_tokens: 1 } } });
const fd = fs.openSync(process.argv[1], "w");
fs.writeSync(fd, good("a", 10) + "\n");
// 40 MB en una sola línea, y un último trozo sin salto de línea al final del fichero
const block = "x".repeat(1 << 20);
for (let i = 0; i < 40; i++) fs.writeSync(fd, block);
fs.writeSync(fd, "\n" + good("b", 20) + "\n");
for (let i = 0; i < 40; i++) fs.writeSync(fd, block);
fs.closeSync(fd);
' "$HUGE/projects/-sint-h/99999999-7777-4777-8777-777777777777.jsonl"
check "una línea de 40 MB se salta y se cuenta, sin acumularla" 'CLAUDE_CONFIG_DIR="$HUGE" usage && row "^99999999" | grep -Eq "^99999999 +[0-9-]+ +2 +30 " && said "2 líneas dañadas o demasiado largas ignoradas"'

echo "== errores y casos límite"
check "--since inválido sale con 2"                      '! usage --since ayer && said "--since ayer" && ! usage --since 2026-02-30 && ! usage --since 0d'
check "--top y --threshold inválidos salen con error"    '! usage --top 0 && said "--top 0" && ! usage --threshold abc && said "--threshold abc" && ! usage --threshold'
check "opción desconocida: error y ayuda"                '! usage --nada && said "opción desconocida: --nada" && said "Uso:"'
check "--help enseña la ayuda"                           'usage --help && said "Uso:" && said "historial" && said "--session" && said "--projects"'
EMPTY="$W/vacio"; mkdir -p "$EMPTY"
check "sin registros lo dice y sale bien"                'CLAUDE_CONFIG_DIR="$EMPTY" usage && said "No hay mensajes con consumo"'
check "sin registros, --json da una lista vacía"         'CLAUDE_CONFIG_DIR="$EMPTY" usage --json && [ "$(jq_ totals.sessions)" = 0 ] && [ "$(jq_ sessions.length)" = 0 ]'
check "--dir añade otra carpeta de registros"            'CLAUDE_CONFIG_DIR="$EMPTY" usage --dir "$NOW/projects" && said "eeeeeeee"'
check "omk help lista el comando"                        'node "$ROOT/bin/omk.js" help > "$OUT" && said "usage"'

echo; echo "$PASS ok, $FAIL fallos, $SKIP omitidas"; [ "$FAIL" -eq 0 ]
