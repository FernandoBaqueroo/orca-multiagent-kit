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
# link <destino> <enlace> [file|dir|junction]: un enlace de verdad (en Git Bash «ln -s» copia). Falla si el sistema no deja crearlo.
link() { node -e 'const fs=require("fs");try{fs.symlinkSync(process.argv[1],process.argv[2],process.argv[3]);process.exit(fs.lstatSync(process.argv[2]).isSymbolicLink()?0:1)}catch{process.exit(1)}' "$(wpath "$1")" "$(wpath "$2")" "${3:-file}"; }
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
check "list enseña ruta, versión y si existe"         'omk projects list && grep -Eq "[/\\]a  v1\.9\.1  existe" "$OUT" && grep -Eq "[/\\]b  v$(tr -d "[:space:]" < "$ROOT/VERSION" | sed "s/[.]/[.]/g")  existe" "$OUT"'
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
printf '{"projects":"no es una lista"}' > "$REG"
check "un registro sin la forma esperada cuenta como corrupto" '! omk projects && said "no es válido"'
printf '{"projects":[{"nombre":"sin ruta"}]}' > "$REG"
check "una entrada sin ruta se salta con aviso, sin invalidar el registro" 'omk projects && said "ignorada: ruta vacía" && said "No hay proyectos registrados" && ! said "no es válido"'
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

echo "== rama preferida (omk projects add --branch)"
rm -f "$REG"; mkproj "$W/r1" 1.9.1
check "add --branch la guarda"                        'omk projects add "$W/r1" --branch feature/mi-rama && said "Rama preferida" && node -e '"'"'const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projects[0];process.exit(e.branch==="feature/mi-rama"?0:1)'"'"' "$(wpath "$REG")"'
check "si la entrada ya existe, la actualiza"         'omk projects add "$W/r1" --branch develop && said "Ya estaba registrado" && said "Rama preferida: develop" && [ "$(count)" = 1 ] && grep -q "\"branch\": \"develop\"" "$REG"'
check "sin --branch no la toca"                       'omk projects add "$W/r1" && grep -q "\"branch\": \"develop\"" "$REG"'
check "la ruta puede ir detrás de --branch"           'omk projects add --branch main "$W/r1" && grep -q "\"branch\": \"main\"" "$REG"'
check "list la enseña"                                'omk projects && said "rama main"'
for bad in "mala rama" "a..b" "-x" "x.lock" "a//b" "a~b" "a:b" "@" "a@{b" "/a" "a/" "a." ".oculta" $'con\ttab' $'con\x01ctl' '$(id)' 'a|sh' 'x;id' '`id`' 'a&b' 'a>b' "a'b" 'a"b' 'a$b' 'a*b' 'ñ'; do
  check "rechaza la rama «$(printf '%s' "$bad" | tr -c '[:print:]' '?')»" '! omk projects add "$W/r1" --branch "$bad" && said "--branch pide una rama válida" && grep -q "\"branch\": \"main\"" "$REG"'
done
branches_ok() { local b; for b in "$@"; do omk projects add "$W/r1" --branch "$b" || return 1; grep -q "\"branch\": \"$b\"" "$REG" || return 1; done; }
check "las ramas de siempre valen (feature/x, release/1.0+rc, v2_beta.1)" 'branches_ok feature/mi-rama release/1.0+rc v2_beta.1 main'
check "--branch sin valor falla"                      '! omk projects add "$W/r1" --branch && said "--branch pide una rama válida"'
check "una opción desconocida falla"                  '! omk projects add "$W/r1" --rama x && said "opción desconocida"'
check "una rama no válida a mano en el registro se ignora" 'node -e '"'"'const f=process.argv[1];const r=JSON.parse(require("fs").readFileSync(f,"utf8"));r.projects[0].branch="mala rama";require("fs").writeFileSync(f,JSON.stringify(r))'"'"' "$(wpath "$REG")" && omk projects && ! said "mala rama" && ! said "  rama"'
check "la ayuda y el MANUAL lo cuentan"               'omk projects --help && said "--branch" && grep -q -- "--branch" "$ROOT/docs/MANUAL.md"'

echo "== rutas del registro: normalizar, deduplicar y rechazar"
rm -f "$REG" "$H/.agents"/projects.json.corrupt-*; mkproj "$W/n1" 1.9.1
# shellcheck disable=SC2034  # se usa dentro de eval (check)
DRIVE="$(node -e 'process.stdout.write(require("path").parse(process.cwd()).root)')"
LONG="$(node -e 'console.log("/"+"x".repeat(1100))')"
node -e '
const fs=require("fs");const [f,ok,long]=process.argv.slice(1);
const e=(p)=>({path:p,name:"x",version:"1.9.1",branch:""});
const list=[e(ok),e(ok+"/"),e(ok+require("path").sep+"."),e("relativa/ruta"),e(process.platform==="win32"?"C:\\":"/"),e("\\\\servidor\\recurso\\p"),e("\\\\?\\C:\\p"),e("\\\\.\\C:\\p"),e(require("path").resolve("/")+"con\u0001control"),e(require("path").resolve("/")+long.slice(0,1100)),{nombre:"sin ruta"},"texto",null];
fs.writeFileSync(f,JSON.stringify({version:1,projects:list}));' "$(wpath "$REG")" "$(wpath "$W/n1")" "$LONG"
check "una entrada mala se salta con aviso y el resto sigue" 'omk projects && said "Proyectos registrados (1)" && grep -Eq "[/\\\\]n1  v1\.9\.1  existe" "$OUT" && said "ignorada: ruta no absoluta" && said "ignorada: raíz de una unidad" && said "ignorada: ruta de red o de dispositivo" && said "ignorada: caracteres de control" && said "ignorada: ruta desmesurada" && ! said "no es válido"'
check "las rutas repetidas (con barra final o con «.») quedan en una" '[ "$(grep -c "n1  v1" "$OUT")" = 1 ]'
check "no se pierde el registro entero ni se hace copia"  '[ "$(ls "$H/.agents" | grep -c "^projects.json.corrupt-")" = 0 ] && [ -f "$REG" ]'
check "add no admite la raíz de una unidad"            '! omk projects add "$DRIVE" && said "raíz de una unidad"'
check "al escribir se quitan las entradas malas"       'omk projects add "$W/n1" --branch main && [ "$(count)" = 1 ]'

echo "== lo que se imprime viene saneado"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
ESC="$(printf '\033')"
node -e '
const fs=require("fs");const [f]=process.argv.slice(1);
fs.writeFileSync(f,JSON.stringify({version:1,projects:[{path:require("path").resolve("/")+"mal\u001b[31mnombre",name:"x",version:"",branch:""},{path:"relativa\u001b]0;titulo\u0007"}]}));' "$(wpath "$REG")"
check "una ruta con secuencias de escape se salta y no llega a la terminal" 'omk projects && said "ignorada: caracteres de control" && ! grep -q "$ESC" "$OUT" && ! grep -q "$(printf "\007")" "$OUT"'
mkdir -p "$W/o'brien"; mkproj "$W/o'brien" 1.9.1
rm -f "$REG"; omk projects add "$(wpath "$W/o'brien")"; rm -rf "$W/o'brien"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
QB="o'\''brien"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
QS="remove '"
check "la sugerencia de remove cita la ruta con comillas simples" 'omk projects && grep -qF "$QS" "$OUT" && grep -qF "$QB" "$OUT"'
check "y esa orden quita la entrada"                  'eval "$(grep -o "omk projects remove .*" "$OUT" | head -1)" && said "Quitado del registro" && [ "$(count)" = 0 ]'
check "remove con caracteres de control no los deja pasar a la terminal" '! omk projects remove "$(printf "x\033[31my")" && ! grep -q "$ESC" "$OUT"'

echo "== AGENTS.md: solo un fichero normal y de tamaño razonable"
mkdir -p "$W/grande"; node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],"<!-- AGENTS:BEGIN project -->\n"+"x".repeat(2*1024*1024)+"\n<!-- AGENTS:END -->\n")' "$(wpath "$W/grande/AGENTS.md")"
check "un AGENTS.md de más de 1 MiB no cuenta como proyecto" '! omk projects add "$W/grande" && said "no es un proyecto preparado con el kit"'
mkdir -p "$W/enlazado"; mkproj "$W/enlazado-real" 1.9.1
if link "$W/enlazado-real/AGENTS.md" "$W/enlazado/AGENTS.md" file; then
  check "un AGENTS.md que es un enlace no cuenta como proyecto" '! omk projects add "$W/enlazado" && said "no es un proyecto preparado con el kit"'
fi
check "scan para al llegar al tope de carpetas y lo avisa" 'mkdir -p "$W/mucho/a" "$W/mucho/b" "$W/mucho/c" "$W/mucho/d" && node -e '"'"'const {scan}=require(process.argv[1]);const r=scan(process.argv[2],3,{maxDirs:3});process.exit(r.truncated&&!scan(process.argv[2],3).truncated?0:1)'"'"' "$(wpath "$ROOT/bin/projects.js")" "$(wpath "$W/mucho")"'

echo "== cerrojo del registro"
rm -f "$REG"; for n in c1 c2 c3 c4 c5 c6; do mkproj "$W/$n" 1.9.1; done
for n in c1 c2 c3 c4 c5 c6; do (omk_bg() { (cd "$W" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" projects add "$W/$1") >"$W/bg-$1.txt" 2>&1; }; omk_bg "$n") & done
wait
check "seis omk a la vez no se pisan: están los seis"  '[ "$(count)" = 6 ] && [ ! -e "$REG.lock" ]'
printf '' > "$REG.lock"; node -e 'const t=new Date(Date.now()-120000);require("fs").utimesSync(process.argv[1],t,t)' "$(wpath "$REG.lock")"
check "un cerrojo viejo (de un omk que murió) se retira" 'mkproj "$W/c7" 1.9.1 && omk projects add "$W/c7" && [ "$(count)" = 7 ] && [ ! -e "$REG.lock" ]'
printf '' > "$REG.lock"
check "un cerrojo vivo hace esperar y falla con un mensaje claro, sin tocar el registro" '! omk projects add "$W/c7" --branch main && said "bloqueado por otro omk" && [ "$(count)" = 7 ] && ! grep -q "\"branch\": \"main\"" "$REG"'
rm -f "$REG.lock"
rm -f "$H/.agents/projects.json"; : > "$W/vacio"
if link "$W/vacio" "$H/.agents/projects.json" file; then
  check "un registro que es un enlace no se reescribe"  '! omk projects add "$W/c1" && said "no es un fichero normal" && [ -L "$H/.agents/projects.json" ]'
  rm -f "$H/.agents/projects.json"
fi

echo "== omk projects --help no hace nada"
check "enseña la ayuda y no escribe"                  'rm -f "$REG" && omk projects --help && said "Uso: omk projects" && said "scan <carpeta>" && [ ! -e "$REG" ]'
check "omk help lista el comando"                     'omk help && said "projects"'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
