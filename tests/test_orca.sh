#!/usr/bin/env bash
# Pruebas de omk setup y omk plugin contra un doble del CLI de Orca (tests/fixtures/fake-orca.js).
# OMK_ORCA apunta al doble, salvo donde se prueba la búsqueda de Orca, que oculta la app instalada: estas
# pruebas nunca hablan con la app Orca real.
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

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-orca.XXXXXX")"; trap 'rm -rf "$W"' EXIT
STATE="$W/orca-state.json"
export OMK_ORCA FAKE_ORCA_STATE NO_COLOR=1
OMK_ORCA="$(wpath "$ROOT/tests/fixtures/fake-orca.js")"
FAKE_ORCA_STATE="$(wpath "$STATE")"
PLUGIN_DIR="$(wpath "$ROOT/orca-plugin")"
PV="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$ROOT/orca-plugin/orca-plugin.json")"
KEY="local.multiagent-kit"
OUT="$W/out.txt"

omk()   { node "$ROOT/bin/omk.js" "$@" </dev/null >"$OUT" 2>&1; }
fresh() { rm -f "$STATE" "$STATE.calls"; touch "$STATE.calls"; if [ -n "${1:-}" ]; then printf '%s' "$1" > "$STATE"; fi; }
# Estado previo con el plugin ya instalado: $1 versión, $2 estado, $3 carpeta de origen
installed() { fresh "{\"plugins\":[{\"pluginKey\":\"$KEY\",\"version\":\"$1\",\"status\":\"$2\",\"source\":{\"kind\":\"local-path\",\"path\":$(node -p 'JSON.stringify(process.argv[1])' "$3")}}]}"; }
called() { grep -qF -- "$1" "$STATE.calls"; }
said()   { grep -qF -- "$1" "$OUT"; }
count()  { grep -cF -- "$1" "$STATE.calls" || true; }

echo "== omk plugin install"
fresh
check "sin --yes ni terminal no aprueba nada"        '! omk plugin install && ! called "plugin install $PLUGIN_DIR --approve" && said "Orca pide tu aprobación" && said "workspace:read" && said "--yes"'
check "enseña lo que concede antes de aprobar"       'said "Runs its own code"'
fresh
check "--yes aprueba con la huella de Orca"          'omk plugin install --yes && called "plugin install $PLUGIN_DIR --approve ap1-0123456789abcdef"'
check "enciende los plugins de Orca"                 'called "plugin system on"'
check "queda instalada la versión del kit"           'grep -q "\"version\": \"$PV\"" "$STATE"'
check "repetirlo no reinstala"                       'omk plugin install --yes && [ "$(count "plugin install")" -eq 2 ] && said "ya estaba instalado"'
check "omk plugin status"                            'omk plugin status && said "$KEY v$PV"'
check "omk plugin uninstall"                         'omk plugin uninstall && called "plugin uninstall $KEY" && grep -qF "\"plugins\": []" "$STATE"'
check "status sin plugin sale con error"             '! omk plugin status && said "No instalado"'
check "subcomando desconocido"                       '! omk plugin quita && said "subcomando desconocido"'

echo "== aprobación y estados del plugin"
fresh '{"fingerprint":"ap1-zz; rm -rf ~"}'
check "rechaza una huella con formato inesperado"     '! omk plugin install --yes && ! called "--approve" && said "sin una huella válida"'
fresh '{"pluginName":"Kit\u001b[2J\u001b]0;x\u0007"}'
check "quita los caracteres de control de lo que dice Orca" '! omk plugin install && said "Kit[2J" && ! grep -q "$(printf "\033")" "$OUT"'
fresh '{"failInstall":"se rompió\nlínea interna"}'
check "un error de Orca se cuenta en una línea"      '! omk plugin install --yes && said "action_failed: se rompió" && ! said "línea interna"'
installed 0.0.1 running "$PLUGIN_DIR"
check "otra versión desde esta carpeta: actualiza"   'omk plugin install --yes && called "plugin update $KEY" && ! called "plugin install"'
installed 0.0.1 running "$(wpath "$W/otra-carpeta")"
check "otra versión desde otra carpeta: no la toca"  'omk plugin install --yes && ! called "plugin update" && ! called "plugin install" && said "otra carpeta"'
installed "$PV" disabled "$PLUGIN_DIR"
check "desactivado por el usuario: se respeta"       'omk plugin install --yes && ! called "plugin enable" && said "desactivado"'
installed "$PV" pending "$PLUGIN_DIR"
check "pendiente de aprobación: lo aprueba"          'omk plugin install --yes && called "plugin enable $KEY --approve ap1-0123456789abcdef"'

echo "== omk install pone al día un plugin ya instalado"
HI="$W/home-install"; mkdir -p "$HI/.claude"
installed 0.0.1 running "$PLUGIN_DIR"
check "otra versión instalada: la actualiza"         'HOME="$HI" omk install --agents claude && [ -f "$HI/.agents/AGENTS.md" ] && called "plugin update $KEY" && said "Plugin de Orca"'
fresh
check "sin plugin instalado no dice ni instala nada" 'HOME="$HI" omk install --agents claude && ! called "plugin install" && ! called "open" && ! said "Plugin de Orca"'
installed 0.0.1 running "$PLUGIN_DIR"
check "--no-plugin no habla con Orca"                'HOME="$HI" omk install --agents claude --no-plugin && [ ! -s "$STATE.calls" ]'
check "--dry-run no actualiza el plugin"             'HOME="$HI" omk install --agents claude --dry-run && ! called "plugin update" && said "Simulación"'

echo "== la pregunta de aprobación no espera para siempre"
# shellcheck disable=SC2016  # el $ es de JavaScript
ask() { node -e 'const {ask}=require(process.argv[1]);const {PassThrough}=require("node:stream");const input=new PassThrough();if(process.argv[2])input.end(process.argv[2]+"\n");ask("¿? ",{timeoutMs:Number(process.argv[3]),input}).then((yes)=>process.exit(yes?0:1))' "$ROOT/bin/setup.js" "$1" "$2" >"$OUT" 2>&1; }
check "un sí aprueba y un no o un Intro no"           'ask s 5000 && ask YES 5000 && ! ask n 5000 && ! ask " " 5000'
check "sin respuesta cuenta como no, y lo dice"       '! ask "" 30 && said "Sin respuesta" && said "no apruebo nada"'

echo "== Orca ausente o antigua"
fresh
check "Orca antigua: no instala y dice qué versión"  '! FAKE_ORCA_VERSION=1.4.100 omk plugin install --yes && said "necesita >=" && ! called "plugin install"'
check "OMK_ORCA que no existe: no busca otro Orca"   '! OMK_ORCA="$(wpath "$W/no-existe.js")" omk plugin status && said "no responde"'

echo "== omk setup"
H="$W/home"; mkdir -p "$H/.claude"
check "--no-plugin solo instala el kit"              'HOME="$H" omk setup --no-plugin --agents claude && [ -f "$H/.agents/AGENTS.md" ] && [ ! -s "$STATE.calls" ]'
H2="$W/home2"; mkdir -p "$H2/.claude"
fresh '{"reachable":false}'
check "--dry-run no escribe ni instala"              'HOME="$H2" omk setup --dry-run --agents claude && [ ! -e "$H2/.agents/AGENTS.md" ] && ! called "plugin install" && ! called "plugin system" && ! called "open" && said "Simulación"'
fresh '{"reachable":false}'
check "completo: kit, Orca abierto, plugin y panel"  'HOME="$H2" omk setup --yes --agents claude && [ -f "$H2/.agents/AGENTS.md" ] && called "open" && called "plugin system on" && called "plugin install $PLUGIN_DIR --approve" && called "plugin open $KEY --panel kit" && said "Entorno de Orca listo"'
fresh
check "sin aprobación, setup sale con error"         '! HOME="$H2" omk setup --agents claude && said "no se aprobó"'

# ------------------------------------------------------------------------ qué orca se ejecuta
# Un `orca` plantado en el proyecto no debe ejecutarse. En Windows no se puede fabricar un orca.exe de mentira:
# allí solo corren las pruebas con el proceso simulado de más abajo.
PROJ="$W/proj"; HP="$W/home-path"; TOOLS="$W/tools"; SAFE="$W/safe"
mkdir -p "$PROJ/bin" "$PROJ/sub" "$PROJ/node_modules/.bin" "$HP/.claude" "$HP/.agents" "$TOOLS" "$SAFE"
if ! command -v cygpath >/dev/null 2>&1; then
  echo "== un orca plantado en el proyecto no se ejecuta"
  ln -s "$(command -v node)" "$TOOLS/node"
  # Sin la app Orca real de la máquina: la precarga la oculta y el PATH no lleva la carpeta de su CLI.
  SYSPATH="$TOOLS:/usr/bin:/bin"
  for d in "$PROJ" "$PROJ/bin" "$PROJ/node_modules/.bin"; do
    printf '#!/bin/sh\necho "$0 $*" >> "%s"\necho 9.9.9\n' "$W/planted.log" > "$d/orca"; chmod +x "$d/orca"
  done
  # $1 carpeta de trabajo, $2 PATH, resto: argumentos de omk. Sin OMK_ORCA.
  from() {
    local dir="$1" path="$2"; shift 2
    rm -f "$W/planted.log"; fresh
    (cd "$dir" && unset OMK_ORCA ORCA_CLI_COMMAND && HOME="$HP" AGENT_KIT_HOME="$HP/.agents" PATH="$path" \
      node -r "$ROOT/tests/fixtures/hide-orca-app.js" "$ROOT/bin/omk.js" "$@") </dev/null >"$OUT" 2>&1
  }
  clean() { [ ! -e "$W/planted.log" ]; }
  for entry in "." "" "bin" "$PROJ" "$PROJ/bin" "$PROJ/node_modules/.bin"; do
    from "$PROJ" "$entry:$SYSPATH" setup --yes --agents claude || true
    check "setup con «${entry#"$W/"}» en el PATH"  'clean && said "No encuentro el CLI de Orca"'
    from "$PROJ" "$entry:$SYSPATH" update --offline --yes --agents claude || true
    check "update con «${entry#"$W/"}» en el PATH" 'clean && said "No encuentro el CLI de Orca"'
  done
  from "$PROJ/sub" "$PROJ/node_modules/.bin:$SYSPATH" update --offline --yes --agents claude || true
  check "npx desde una subcarpeta: node_modules/.bin del proyecto no cuenta" 'clean && said "No encuentro el CLI de Orca"'
  export OMK_UPDATE_CWD="$PROJ"
  from "$HP/.agents" "$PROJ/bin:$SYSPATH" update --offline --yes --agents claude || true
  unset OMK_UPDATE_CWD
  check "update relanzado desde ~/.agents: el proyecto de partida tampoco cuenta" 'clean && said "No encuentro el CLI de Orca"'

  echo "== el orca de verdad se sigue encontrando"
  # Un CLI instalado: deja la carpeta desde la que lo lanzan y contesta como el doble.
  printf '#!/bin/sh\npwd -P >> "%s"\nexec node "%s" "$@"\n' "$W/cwd.log" "$ROOT/tests/fixtures/fake-orca.js" > "$SAFE/orca"; chmod +x "$SAFE/orca"
  HOME_REAL="$(cd "$HP" && pwd -P)"
  outside() { [ "$(sort -u "$W/cwd.log")" = "$HOME_REAL" ]; }
  rm -f "$W/cwd.log"
  check "setup completo con Orca en el PATH, sin tocar el plantado y fuera del proyecto" \
    'from "$PROJ" ".:$PROJ/bin:$SAFE:$SYSPATH" setup --yes --agents claude && clean && outside && called "plugin install $ROOT/orca-plugin --approve" && said "Entorno de Orca listo"'
  rm -f "$W/cwd.log"
  check "update con Orca en el PATH: igual" \
    'from "$PROJ" ".:$PROJ/bin:$SAFE:$SYSPATH" update --offline --yes --agents claude && clean && outside && called "plugin list"'
  if [ "$(uname -s)" = Darwin ]; then
    mkdir -p "$HP/Applications/Orca.app/Contents/Resources/bin"
    cp "$SAFE/orca" "$HP/Applications/Orca.app/Contents/Resources/bin/orca"
    check "macOS: setup con la app en ~/Applications y sin orca en el PATH" \
      'from "$PROJ" ".:$SYSPATH" setup --yes --agents claude && clean && said "Applications/Orca.app/Contents/Resources/bin/orca"'
  fi
fi

echo "== dónde se busca orca (proceso simulado)"
check "macOS, Linux, Windows, OMK_ORCA y opciones del proceso" \
  'node "$ROOT/tests/fixtures/find-orca-cases.js" "$(wpath "$W/cases")" >"$OUT" 2>&1'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
