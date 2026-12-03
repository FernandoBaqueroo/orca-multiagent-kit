#!/usr/bin/env bash
# Pruebas de omk projects (registro, scan), del sello de versión y del registro que hace omk init, en un
# $HOME desechable y con proyectos sintéticos. Nada toca ~/.agents ni carpetas reales.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Estas variables apuntan a la configuración real (Orca las inyecta); heredadas, el $HOME desechable no aísla nada.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_PAUSE
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT" | head -30; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }

# Node en Windows no entiende rutas /c/...: las variables de entorno van en formato Windows.
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-projects.XXXXXX")"; trap 'rm -rf "$W"' EXIT
export NO_COLOR=1
H="$W/home"; mkdir -p "$H/.claude"
REG="$H/.agents/projects.json"
OUT="$W/out.txt"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
VER="$(tr -d '[:space:]' < "$ROOT/VERSION")"

# omk <argumentos> en la carpeta $CWD (por defecto $W). En Windows, Node toma la carpeta del usuario de USERPROFILE.
CWD="$W"
omk() { (cd "$CWD" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" "$@") </dev/null >"$OUT" 2>&1; }
said() { grep -qF -- "$1" "$OUT"; }
# registered <ruta>: si el registro la tiene. Compara con la ruta tal como la ve node.
# (La ruta se compara por su forma canónica: en Windows y macOS la carpeta temporal tiene dos nombres.)
registered() { node -e 'const fs=require("fs");const path=require("path");const canon=(x)=>{try{return fs.realpathSync.native(x)}catch{return path.join(fs.realpathSync.native(path.dirname(x)),path.basename(x))}};const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const p=canon(process.argv[2]);process.exit(r.projects.some((e)=>canon(e.path)===p)?0:1)' "$(wpath "$REG")" "$(wpath "$1")"; }
count() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projects.length)' "$(wpath "$REG")"; }
# Un proyecto del kit sintético: con ORCHESTRATION.md, y con el bloque del kit (y sello si se da la versión) en AGENTS.md.
mkproj() { # $1 carpeta · $2 versión del sello (vacía: sin sello) · $3 «block»: también AGENTS.md
  mkdir -p "$1"; cp "$ROOT/templates/ORCHESTRATION.md" "$1/ORCHESTRATION.md"
  if [ "${3:-block}" = block ]; then
    { printf '<!-- AGENTS:BEGIN project -->\n'; if [ -n "${2:-}" ]; then printf '<!-- omk:project v%s -->\n' "$2"; fi
      printf '# Reglas del proyecto\n\n## Overrides de este proyecto\n-\n<!-- AGENTS:END -->\n'; } > "$1/AGENTS.md"
  fi
}

echo "== omk projects: lista vacía, add y remove"
check "sin registro, la lista dice cómo añadir"       'omk projects && said "No hay proyectos registrados" && [ ! -e "$REG" ]'
mkproj "$W/a" 1.9.1
mkdir -p "$W/plano"
check "add registra el proyecto de la ruta"           'omk projects add "$W/a" && said "Registrado" && registered "$W/a"'
check "add sin ruta registra la carpeta actual"       'mkproj "$W/b" "" ; CWD="$W/b"; omk projects add; CWD="$W"; registered "$W/b"'
check "add dos veces no duplica"                      'omk projects add "$W/a" && said "Ya estaba registrado" && [ "$(count)" = 2 ]'
check "add de una carpeta que no es del kit falla"    '! omk projects add "$W/plano" && said "no es un proyecto preparado con el kit" && [ "$(count)" = 2 ]'
check "add de una ruta que no existe falla"           '! omk projects add "$W/no-existe" && said "no existe la carpeta" && [ "$(count)" = 2 ]'
check "cada entrada guarda ruta, nombre, versión y rama, y nada más" 'node -e '"'"'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const e=r.projects[0];const k=Object.keys(e).sort().join();process.exit(r.version===1&&k==="branch,name,path,version"&&e.name==="a"&&e.version==="1.9.1"&&e.branch===""&&require("path").isAbsolute(e.path)?0:1)'"'"' "$(wpath "$REG")"'
check "list enseña ruta, versión y si existe"         'omk projects list && grep -Eq "[/\\]a  v1\.9\.1  existe" "$OUT" && grep -Eq "[/\\]b  v1\.9\.1  existe" "$OUT"'
rm -rf "$W/b"
check "una ruta que ya no existe se avisa y no se borra sola" 'omk projects && said "no existe" && said "omk projects remove" && registered "$W/b"'
check "remove la quita del registro"                  'omk projects remove "$W/b" && said "Quitado del registro" && ! registered "$W/b" && [ "$(count)" = 1 ]'
check "remove de lo que no está registrado falla"     '! omk projects remove "$W/b" && said "no está registrado"'
check "un subcomando desconocido sale con 2"          'omk projects nada; [ $? -eq 2 ]'
check "AGENT_KIT_HOME cambia dónde se guarda"         '(cd "$W" && HOME="$H" USERPROFILE="$(wpath "$H")" AGENT_KIT_HOME="$(wpath "$W/otro-home")" node "$ROOT/bin/omk.js" projects add "$W/a") >"$OUT" 2>&1 && [ -f "$W/otro-home/projects.json" ]'

echo "== omk projects scan"
S="$W/scan"
mkproj "$S/raiz-a" 1.9.1; mkproj "$S/grupo/raiz-b" ""; mkproj "$S/solo-orch" "" noblock
mkproj "$S/node_modules/dentro" 1.9.1; mkproj "$S/.git/dentro" 1.9.1; mkproj "$S/hondo/1/2/3/profundo" 1.9.1
mkdir -p "$S/plano"
# Un proyecto del kit tras un enlace simbólico: no se sigue (si el sistema no deja crear enlaces, se omite).
mkproj "$W/fuera" 1.9.1
LINK=0
if MSYS=winsymlinks:nativestrict ln -s "$W/fuera" "$S/enlace" 2>/dev/null && node -e 'process.exit(require("fs").lstatSync(process.argv[1]).isSymbolicLink()?0:1)' "$(wpath "$S/enlace")"; then LINK=1; else rm -rf "$S/enlace"; fi
rm -f "$REG"
check "sin --yes ni terminal no registra nada, y enseña lo que halló" 'omk projects scan "$S" && said "raiz-a" && said "raiz-b" && said "Sin terminal interactivo" && [ ! -e "$REG" ]'
check "encuentra los de la carpeta y los de debajo (criterio de update)" 'said "solo-orch" && said "raiz-a" && said "raiz-b"'
check "no entra en node_modules ni .git, ni pasa de 3 niveles" '! said "dentro" && ! said "profundo" && ! said "plano"'
if [ "$LINK" = 1 ]; then check "no sigue enlaces simbólicos"      '! said "enlace" && ! said "fuera"'; fi
check "--yes los registra"                            'omk projects scan "$S" --yes && said "3 proyectos registrados" && [ "$(count)" = 3 ] && registered "$S/grupo/raiz-b" && ! registered "$S/node_modules/dentro"'
check "repetirlo no duplica ni pregunta"              'omk projects scan "$S" --yes && said "ya registrado" && ! said "proyectos registrados" && [ "$(count)" = 3 ]'
check "--depth 5 llega más hondo"                     'omk projects scan "$S" --depth 5 --yes && said "profundo" && [ "$(count)" = 4 ] && registered "$S/hondo/1/2/3/profundo"'
check "--depth 0 solo mira la carpeta"                'omk projects scan "$S/raiz-a" --depth 0 && said "raiz-a" && said "ya registrado"'
check "--depth no entero falla"                       '! omk projects scan "$S" --depth x && said "--depth pide un entero"'
check "una carpeta que no existe falla"               '! omk projects scan "$W/no-existe" && said "no existe la carpeta"'
if [ "$LINK" = 1 ]; then check "un enlace como carpeta raíz no se sigue" '! omk projects scan "$S/enlace" && said "los enlaces no se siguen"'; fi

echo "== registro corrupto"
printf '{ esto no es json' > "$REG"; cp "$REG" "$W/corrupto"
check "list lo avisa, no lo pisa y sale con 1"        '! omk projects && said "no es válido" && cmp -s "$REG" "$W/corrupto"'
check "add deja copia del corrupto antes de escribir" 'omk projects add "$W/a" && said "no es válido" && said "Copia del registro anterior" && [ "$(count)" = 1 ] && [ "$(ls "$H/.agents" | grep -c "^projects.json.corrupt-")" = 1 ] && cmp -s "$H/.agents"/projects.json.corrupt-* "$W/corrupto"'
printf '{"projects":[{"nombre":"sin ruta"}]}' > "$REG"
check "una entrada sin ruta también cuenta como corrupta" '! omk projects && said "no es válido"'
printf '{"projects":[]}' > "$REG"
check "un registro vacío y válido no es un error"     'omk projects && said "No hay proyectos registrados"'

echo "== omk init: registra y sella"
rm -f "$REG"; mkdir -p "$W/nuevo" "$W/seco"
check "--dry-run no registra"                         'omk init "$W/seco" --dry-run && [ ! -e "$REG" ] && [ ! -e "$W/seco/AGENTS.md" ]'
check "omk init registra el proyecto"                 'omk init "$W/nuevo" && registered "$W/nuevo" && said "Registrado en"'
check "y el bloque de AGENTS.md lleva el sello de la versión del kit" 'grep -qx "<!-- omk:project v$VER -->" "$W/nuevo/AGENTS.md" && [ "$(grep -c "omk:project" "$W/nuevo/AGENTS.md")" = 1 ] && [ "$(sed -n 2p "$W/nuevo/AGENTS.md")" = "<!-- omk:project v$VER -->" ]'
check "el registro anota la versión aplicada"         'node -e '"'"'const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projects[0];process.exit(e.version===process.argv[2]&&e.name==="nuevo"?0:1)'"'"' "$(wpath "$REG")" "$VER"'
check "repetir omk init no duplica el registro ni el sello" 'omk init "$W/nuevo" && [ "$(count)" = 1 ] && [ "$(grep -c "omk:project" "$W/nuevo/AGENTS.md")" = 1 ]'
check "los overrides del proyecto sobreviven al sello" 'sed "s/^-$/- Regla propia del equipo/" "$W/nuevo/AGENTS.md" > "$W/ag" && cp "$W/ag" "$W/nuevo/AGENTS.md" && omk init "$W/nuevo" && grep -qxF -- "- Regla propia del equipo" "$W/nuevo/AGENTS.md" && [ "$(grep -c "omk:project" "$W/nuevo/AGENTS.md")" = 1 ]'

echo "== omk projects --help no hace nada"
check "enseña la ayuda y no escribe"                  'rm -f "$REG" && omk projects --help && said "Uso: omk projects" && said "scan <carpeta>" && [ ! -e "$REG" ]'
check "omk help lista el comando"                     'omk help && said "projects"'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
