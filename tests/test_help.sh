#!/usr/bin/env bash
# Pruebas de «omk <comando> --help» y «-h»: enseñan la ayuda del comando y salen con 0 sin efectos.
# Corren en un $HOME y un proyecto desechables, con procesos hijo y red cortados (tests/fixtures/no-effects.js):
# si un comando intentara lanzar install.sh, npm, git u Orca, o conectarse a algo, no llegaría a hacerlo y fallaría.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Estas variables apuntan a la configuración real (Orca las inyecta); heredadas, el $HOME desechable no aísla nada.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_DIR AGENT_KIT_HOME ORCA_CLAUDE_INJECTED_CONFIG_DIR OMK_PAUSE
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; }
# Si falla, enseña lo que dijo omk: en CI es la única pista.
check(){ if eval "$2"; then ok "$1"; else bad "$1"; if [ -s "${OUT:-}" ]; then sed "s/^/        │ /" "$OUT" | head -20; fi; fi; }

command -v node >/dev/null || { echo "  SKIPPED (sin node)"; exit 0; }

# Node en Windows no entiende rutas /c/...: las variables de entorno van en formato Windows.
wpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-help.XXXXXX")"; trap 'rm -rf "$W"' EXIT
export NO_COLOR=1 NO_EFFECTS_LOG OMK_ORCA FAKE_ORCA_STATE
NO_EFFECTS_LOG="$(wpath "$W/effects.log")"
# Por si algo llegara a Orca sin pasar por el corte de procesos: el doble, nunca la app real.
OMK_ORCA="$(wpath "$ROOT/tests/fixtures/fake-orca.js")"
FAKE_ORCA_STATE="$(wpath "$W/orca-state.json")"
PRELOAD="$(wpath "$ROOT/tests/fixtures/no-effects.js")"
OUT="$W/out.txt"; ERR="$W/err.txt"
# Un ~/.agents de una versión anterior y un proyecto del kit: así «omk install» tomaría el camino de
# «omk update --offline» si no respetara --help.
H="$W/home"; mkdir -p "$H/.agents" "$H/.claude"
printf '1.0.0\n' > "$H/.agents/AGENT_KIT_VERSION"
printf '{}\n' > "$H/.claude/settings.json"
P="$W/proj"; mkdir -p "$P"
cp "$ROOT/templates/ORCHESTRATION.md" "$P/ORCHESTRATION.md"

# Huella de $HOME y del proyecto: rutas y contenido de cada fichero.
snapshot() { (cd "$W" && find home proj | LC_ALL=C sort && find home proj -type f -exec cksum {} + | LC_ALL=C sort); }

# omk con sus argumentos, dentro del proyecto. En Windows, Node toma la carpeta del usuario de USERPROFILE.
# Cada llamada parte de una huella y un registro de efectos nuevos: un fallo no arrastra a las siguientes.
omk() { BEFORE="$(snapshot)"; : > "$W/effects.log"; (cd "$P" && HOME="$H" USERPROFILE="$(wpath "$H")" node -r "$PRELOAD" "$ROOT/bin/omk.js" "$@") </dev/null >"$OUT" 2>"$ERR"; }
untouched() { [ ! -s "$W/effects.log" ] && [ ! -e "$W/orca-state.json.calls" ] && [ "$(snapshot)" = "$BEFORE" ]; }
said() { grep -qF -- "$1" "$OUT"; }

# $1 nombre en la ayuda («omk update»), $2… la orden. Con --help y con -h al final. check evalúa en su
# propio ámbito, así que la orden va en una variable global y no en "$@".
helps() {
  # shellcheck disable=SC2034  # NAME, CMD y FLAG se usan dentro de eval (check)
  NAME="$1"; shift
  # shellcheck disable=SC2034
  CMD=("$@")
  local label="omk $*"
  label="${label//"$P"/<proyecto>}"
  # shellcheck disable=SC2034
  for FLAG in --help -h; do
    check "$label $FLAG" 'omk "${CMD[@]}" "$FLAG" && said "Uso" && said "$NAME" && [ ! -s "$ERR" ] && untouched'
  done
}

echo "== cada comando con --help y -h"
helps "omk setup"   setup
helps "omk install" install
helps "omk install" i
helps "omk init"    init
helps "omk verify"  verify
helps "omk verify"  doctor
helps "omk plugin"  plugin
helps "omk gate"    gate
helps "omk adopt"   adopt
helps "omk backups" backups
helps "omk restore" restore
helps "omk update"  update
helps "omk where"   where
helps "omk version" version
helps "omk version" -v
helps "omk version" --version
helps "omk <comando>" help
helps "omk team"    team
helps "omk budget"  budget
helps "omk run"     run
helps "omk usage"   usage
helps "omk projects" projects

echo "== la opción en cualquier posición, tras subcomandos y opciones"
helps "omk update"  update --offline --yes --force
helps "omk setup"   setup --yes
helps "omk install" install --yes --no-project
helps "omk init"    init "$P"
helps "omk plugin"  plugin install --yes
helps "omk plugin"  plugin uninstall
helps "omk gate"    gate off
helps "omk adopt"   adopt "$P"
helps "omk restore" restore 20260101-000000
helps "omk team"    team set --autonomy auto
helps "omk budget"  budget recomendado --yes
helps "omk budget"  budget set --max-workers 5 --yes
helps "omk run"     run new demo
helps "omk usage"   usage --since 7d
helps "omk projects" projects scan "$P" --yes
helps "omk projects" projects remove "$P"
helps "omk update"  update --here --dry-run
helps "omk update"  update --project "$P" --yes

echo "== límites"
check "--exit-marker: ayuda y salida=0"            'omk update --exit-marker --help && said "omk update" && said "[omk:fin] update salida=0" && untouched'
check "omk --help enseña la ayuda general"         'omk --help && said "Comandos" && untouched'
check "omk -h update: la ayuda general"            'omk -h update && said "Comandos" && untouched'
check "comando desconocido con --help sale con 2"  'omk nada --help; [ $? -eq 2 ] && grep -qF "comando desconocido" "$ERR" && untouched'
# El corte funciona: sin --help, verify lanza install.sh y queda anotado (si no, lo de arriba no probaría nada).
check "sin --help, el corte de procesos actúa"     '! omk verify && grep -q "^spawn" "$W/effects.log"'
check "sin --help, el corte de red actúa"          '! NO_EFFECTS_LOG="$NO_EFFECTS_LOG" node -r "$PRELOAD" -e "require(\"node:net\").connect(9, \"127.0.0.1\")" 2>/dev/null && grep -q "^net.connect" "$W/effects.log"'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
