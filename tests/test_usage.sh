#!/usr/bin/env bash
# Pruebas de omk usage con registros sintéticos (tests/fixtures/usage): nada de datos reales.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT"; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-usage.XXXXXX")"; trap 'rm -rf "$W"' EXIT
OUT="$W/out.txt"
CFG="$W/claude"; mkdir -p "$CFG" "$W/agents" "$W/appdata"
cp -R "$ROOT/tests/fixtures/usage/projects" "$CFG/projects"
# El orden de lectura sale de la fecha de los ficheros: la sesión retomada (dddd…) es posterior a la original.
find "$CFG/projects" -name '*.jsonl' -exec touch -t 202611300000 {} +
touch -t 202611300100 "$CFG/projects/-sint-beta/dddddddd-4444-4444-8444-444444444444.jsonl"
export NO_COLOR=1 CLAUDE_CONFIG_DIR="$CFG" AGENT_KIT_HOME="$W/agents" APPDATA="$W/appdata"
tree_hash() { (cd "$CFG" && find projects -type f | LC_ALL=C sort | while IFS= read -r f; do cksum < "$f"; done | cksum); }
BEFORE="$(tree_hash)"

usage() { node "$ROOT/bin/omk.js" usage "$@" </dev/null >"$OUT" 2>&1; }
said()  { grep -qF -- "$1" "$OUT"; }
row()   { grep -E -- "$1" "$OUT" | head -1; }
# Un valor de la salida JSON (ruta con puntos).
jq_()   { node -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((x,k)=>x==null?x:x[k],o);process.stdout.write(String(v))' "$OUT" "$1"; }

echo "== mensajes repetidos, líneas dañadas y subagentes"
check "cuenta una vez cada mensaje (tres bloques = uno)"  'usage && row "^aaaaaaaa  +alpha" | grep -Eq "alpha +[0-9-]+ +2 +201\.000 +15 +500 +130 +200\.305 +⚠"'
check "el subagente tiene su propia fila"                'row "^aaaaaaaa sub" | grep -Eq "alpha +[0-9-]+ +1 +500 +3 +100 +20 +603"'
check "una sesión retomada no repite los mensajes copiados" 'row "^dddddddd" | grep -Eq "beta +[0-9-]+ +1 +7\.000 +1 +10 +2 +7\.011" && row "^bbbbbbbb" | grep -Eq "beta +[0-9-]+ +2 +11\.000 +220 +110 +25 +6\.180"'
check "avisa de las líneas dañadas sin fallar"           'said "1 línea dañada ignorada"'
check "el total suma lo deduplicado"                     'said "Total: 5 sesiones (se enseñan 5) · 7 mensajes · 219.500 releídos · 239 nuevos · 720 escritos · 184 salida"'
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

echo "== periodo y --top"
check "--since con fecha filtra por mensaje"             'usage --since 2026-11-27 && said "desde 2026-11-27" && said "Total: 2 sesiones" && ! said "alpha"'
check "--since que no alcanza nada lo dice"              'usage --since 2026-12-31 && said "No hay mensajes con consumo"'
check "--top limita las filas, no el total"              'usage --top 1 && said "se enseñan 1" && said "Total: 5 sesiones" && [ "$(grep -c "^[a-f0-9]\{8\}" "$OUT")" = 1 ]'
NOW="$W/ahora"; mkdir -p "$NOW/projects/-sint-reciente"
node -e '
const fs = require("fs");
const line = (id, ago) => JSON.stringify({ type: "assistant", isSidechain: false, timestamp: new Date(Date.now() - ago).toISOString(), sessionId: "eeeeeeee-5555-4555-8555-555555555555", cwd: "/home/sint/reciente", requestId: "req_" + id, message: { id: "msg_" + id, usage: { input_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 } } });
fs.writeFileSync(process.argv[1], [line("viejo", 3 * 864e5), line("hoy", 3600e3)].join("\n") + "\n");
' "$NOW/projects/-sint-reciente/eeeeeeee-5555-4555-8555-555555555555.jsonl"
check "--since 1d deja fuera lo de hace 3 días"          'CLAUDE_CONFIG_DIR="$NOW" usage --since 1d && row "^eeeeeeee" | grep -Eq "reciente +[0-9-]+ +1 +100 "'
check "--since 7d los incluye a los dos"                 'CLAUDE_CONFIG_DIR="$NOW" usage --since 7d && row "^eeeeeeee" | grep -Eq "reciente +[0-9-]+ +2 +200 "'

echo "== --json"
check "es JSON válido con las mismas cifras"             'usage --json && [ "$(jq_ totals.sessions)" = 5 ] && [ "$(jq_ totals.messages)" = 7 ] && [ "$(jq_ totals.cache_read)" = 219500 ] && [ "$(jq_ threshold)" = 150000 ] && [ "$(jq_ totals.over)" = 1 ] && [ "$(jq_ skipped.corrupt_lines)" = 1 ]'
check "primera sesión del JSON"                          '[ "$(jq_ sessions.0.project)" = alpha ] && [ "$(jq_ sessions.0.context)" = 200305 ] && [ "$(jq_ sessions.0.over)" = true ] && [ "$(jq_ sessions.0.subagent)" = false ]'
check "--json respeta --top y --threshold"               'usage --json --top 2 --threshold 6000 && [ "$(jq_ sessions.1.project)" = beta ] && [ "$(jq_ sessions.2)" = undefined ] && [ "$(jq_ totals.over)" = 3 ]'

echo "== privacidad: solo cifras"
check "la salida de texto no lleva contenido ni rutas"   'usage && ! grep -Eqi "SECRETO|mensaje del usuario|fichero\.txt|/home/sint|Users|\\\\" "$OUT"'
check "la salida JSON tampoco"                           'usage --json && ! grep -Eqi "SECRETO|mensaje del usuario|fichero\.txt|/home/sint|Users|\\\\|cwd|content" "$OUT"'
check "de la ruta del proyecto solo sale su nombre"      'usage && said "alpha" && said "beta"'
check "una ruta manipulada no cuela secuencias de control" 'usage && ! LC_ALL=C grep -q "$(printf "\033")" "$OUT" && ! LC_ALL=C grep -q "$(printf "\007")" "$OUT" && row "^cccccccc" | grep -Eq "\?\?31mmal"'
check "cifras que no lo son cuentan 0"                   'row "^cccccccc" | grep -Eq " 1 +0 +0 +0 +7 +0 *$"'
check "no escribe nada en los registros"                 '[ "$(tree_hash)" = "$BEFORE" ] && [ "$(find "$W/agents" -type f | wc -l | tr -d " ")" = 0 ]'

echo "== errores y casos límite"
check "--since inválido sale con 2"                      '! usage --since ayer && said "--since ayer" && ! usage --since 2026-02-30 && ! usage --since 0d'
check "--top y --threshold inválidos salen con error"    '! usage --top 0 && said "--top 0" && ! usage --threshold abc && said "--threshold abc" && ! usage --threshold'
check "opción desconocida: error y ayuda"                '! usage --nada && said "opción desconocida: --nada" && said "Uso:"'
check "--help enseña la ayuda"                           'usage --help && said "Uso:" && said "historial"'
EMPTY="$W/vacio"; mkdir -p "$EMPTY"
check "sin registros lo dice y sale bien"                'CLAUDE_CONFIG_DIR="$EMPTY" usage && said "No hay mensajes con consumo"'
check "sin registros, --json da una lista vacía"         'CLAUDE_CONFIG_DIR="$EMPTY" usage --json && [ "$(jq_ totals.sessions)" = 0 ] && [ "$(jq_ sessions.length)" = 0 ]'
check "--dir añade otra carpeta de registros"            'CLAUDE_CONFIG_DIR="$EMPTY" usage --dir "$NOW/projects" && said "reciente"'
check "omk help lista el comando"                        'node "$ROOT/bin/omk.js" help > "$OUT" && said "usage"'

echo; echo "$PASS ok, $FAIL fallos"; [ "$FAIL" -eq 0 ]
