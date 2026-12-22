#!/usr/bin/env bash
# Pruebas de omk update (sin red: --offline) y de la puesta al día de ORCHESTRATION.md con su plantilla,
# en un $HOME y un proyecto desechables y contra un doble del CLI de Orca (tests/fixtures/fake-orca.js).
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

W="$(mktemp -d "${TMPDIR:-/tmp}/omk-update.XXXXXX")"; trap 'rm -rf "$W"' EXIT
STATE="$W/orca-state.json"
export OMK_ORCA FAKE_ORCA_STATE NO_COLOR=1
OMK_ORCA="$(wpath "$ROOT/tests/fixtures/fake-orca.js")"
FAKE_ORCA_STATE="$(wpath "$STATE")"
PLUGIN_DIR="$(wpath "$ROOT/orca-plugin")"
# shellcheck disable=SC2034  # se usa dentro de eval (check)
PV="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$ROOT/orca-plugin/orca-plugin.json")"
KEY="local.multiagent-kit"
OUT="$W/out.txt"
TPL="$ROOT/templates/ORCHESTRATION.md"
H="$W/home"; mkdir -p "$H/.claude"
P="$W/proj"; mkdir -p "$P"
F="$P/ORCHESTRATION.md"

# omk update dentro del proyecto $P. En Windows, Node toma la carpeta del usuario de USERPROFILE.
update() { (cd "$P" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" update --offline --agents claude "$@") </dev/null >"$OUT" 2>&1; }
fresh()  { rm -f "$STATE" "$STATE.calls"; touch "$STATE.calls"; if [ -n "${1:-}" ]; then printf '%s' "$1" > "$STATE"; fi; }
# Estado previo con el plugin ya instalado: $1 versión, $2 estado
installed() { fresh "{\"plugins\":[{\"pluginKey\":\"$KEY\",\"version\":\"$1\",\"status\":\"$2\",\"source\":{\"kind\":\"local-path\",\"path\":$(node -p 'JSON.stringify(process.argv[1])' "$PLUGIN_DIR")}}]$3}"; }
called() { grep -qF -- "$1" "$STATE.calls"; }
said()   { grep -qF -- "$1" "$OUT"; }
has()    { grep -qF -- "$1" "$F"; }
line()   { grep -qxF -- "$1" "$F"; }
count()  { grep -cF -- "$1" "$F" || true; }
# Un ORCHESTRATION.md de una versión anterior del kit: sin §0, sin proveedores ni tablas de roles, con valores propios.
old_project() {
  cat > "$F" <<'EOF'
# ORCHESTRATION.md — Cómo se reparte el trabajo entre agentes
> Nota propia del equipo.

## 1. Reparto
- Máximo de workers simultáneos: 5
- Commits locales de workers: no

## 2. Shared — ficheros que solo toca una unidad por ronda o el coordinador
```
## esto no es una sección
Cargo.lock
```

## 3. Entorno de worktrees
- Dependencias: cargo fetch en cada worktree
- `PORT_BASE`: 4200

## 5. No delegar nunca
- Migraciones destructivas y facturación.
EOF
  # Un proyecto de antes del manifiesto: su AGENTS.md no lleva el sello de versión.
  if [ -f "$P/AGENTS.md" ]; then grep -v 'omk:project v' "$P/AGENTS.md" > "$W/sin-sello" || true; cp "$W/sin-sello" "$P/AGENTS.md"; fi
}
# sync <plantilla> <fichero>: lo añadido, una línea por apartado, y el fichero ya puesto al día.
# SYNC_FIRST=stamp: la primera vez (sin sello) no añade nada y solo sella, como con STACK.md.
sync() { node -e 'const r=require(process.argv[1]).syncFile(process.argv[2],process.argv[3],{firstRun:process.env.SYNC_FIRST||"add"});console.log(r.added.join("\n"))' "$ROOT/bin/sync.js" "$1" "$2" >"$OUT" 2>&1; }

echo "== ORCHESTRATION.md al día con la plantilla (bin/sync.js)"
old_project
check "añade lo que falta y lo cuenta"                 'sync "$TPL" "$F" && said "sección «0. Autonomía»" && said "§1. Reparto · «Proveedores activos»" && said "§1. Reparto · «Roles propios del proyecto»"'
check "lo escrito en el proyecto no cambia"            'line "- Máximo de workers simultáneos: 5" && line "- Commits locales de workers: no" && line "- Dependencias: cargo fetch en cada worktree" && line "- \`PORT_BASE\`: 4200" && line "> Nota propia del equipo." && line "- Migraciones destructivas y facturación."'
check "un campo que ya está no se duplica"             '[ "$(count "Máximo de workers simultáneos")" = 1 ] && [ "$(count "PORT_BASE")" = 1 ] && [ "$(count "Commits locales")" = 1 ]'
check "cada campo nuevo va junto a su vecino"          '[ "$(grep -n "Proveedores activos" "$F" | cut -d: -f1)" -lt "$(grep -n "Máximo de workers" "$F" | cut -d: -f1)" ] && [ "$(grep -n "Revisión cruzada" "$F" | cut -d: -f1)" -gt "$(grep -n "Commits locales" "$F" | cut -d: -f1)" ]'
check "las secciones nuevas van en su sitio"           '[ "$(grep -n "^## 0\. Autonomía" "$F" | cut -d: -f1)" -lt "$(grep -n "^## 1\. Reparto" "$F" | cut -d: -f1)" ] && [ "$(grep -n "^## 4\. Flujo" "$F" | cut -d: -f1)" -gt "$(grep -n "^## 3\. Entorno" "$F" | cut -d: -f1)" ] && [ "$(grep -n "^## 4\. Flujo" "$F" | cut -d: -f1)" -lt "$(grep -n "^## 5\. No delegar" "$F" | cut -d: -f1)" ]'
check "una sección renombrada casa por su número"      '[ "$(grep -c "^## 3\." "$F")" = 1 ] && has "## 3. Entorno de worktrees" && has "- Rama padre (destino del merge final)"'
check "un «## » dentro de un bloque no es una sección" '[ "$(grep -c "^## " "$F")" = 8 ] && [ "$(grep -A1 "^## esto no es" "$F" | tail -1)" = "Cargo.lock" ]'
check "omk team ya puede escribir en él"               '(cd "$P" && node "$ROOT/bin/omk.js" team set --provider claude --provider codex --role casandra=codex --autonomy auto) >"$OUT" 2>&1 && line "- Nivel: auto        <!-- manual | semi | auto -->" && has "| Rol Casandra | Casandra / codex | equipo (omk team) |"'
cp "$F" "$W/antes"
check "repetirlo no cambia nada"                       'sync "$TPL" "$F" && [ -z "$(tr -d "[:space:]" < "$OUT")" ] && cmp -s "$F" "$W/antes"'
cp "$TPL" "$F"
check "la plantilla sobre sí misma solo recibe el sello" 'sync "$TPL" "$F" && [ -z "$(tr -d "[:space:]" < "$OUT")" ] && head -n "$(wc -l < "$TPL" | tr -d " ")" "$F" | cmp -s - "$TPL" && [ "$(count "omk:plantilla")" = 1 ]'

echo "== el sello: lo borrado no vuelve y solo entra lo que la plantilla estrena"
old_project; sync "$TPL" "$F"
check "deja un sello al final, una sola vez"           '[ "$(count "<!-- omk:plantilla ")" = 1 ] && tail -n 1 "$F" | grep -q "^<!-- omk:plantilla [0-9a-f ]* · .*-->$"'
grep -v "Reintentos automáticos" "$F" > "$W/sin" && cp "$W/sin" "$F"
awk '/^## 4\. /{skip=1} /^## 5\. /{skip=0} !skip' "$F" > "$W/sin" && cp "$W/sin" "$F"
cp "$F" "$W/antes"
check "un campo y una sección borrados a propósito no vuelven" 'sync "$TPL" "$F" && [ -z "$(tr -d "[:space:]" < "$OUT")" ] && cmp -s "$F" "$W/antes"'
# Una plantilla posterior, con un campo y una sección que la anterior no tenía.
awk '{print} /^- Reintentos automáticos por unidad:/{print "- Campo que estrena la plantilla: valor"}' "$TPL" > "$W/tpl-nueva.md"
printf '\n## 7. Sección que estrena la plantilla\n- Otro campo: x\n' >> "$W/tpl-nueva.md"
check "lo que la plantilla estrena sí entra"           'sync "$W/tpl-nueva.md" "$F" && said "«Campo que estrena la plantilla»" && said "sección «7. Sección que estrena la plantilla»" && [ "$(wc -l < "$OUT" | tr -d " ")" = 2 ]'
check "y lo borrado sigue sin volver"                  '! has "Reintentos automáticos" && ! has "## 4. Flujo" && [ "$(count "omk:plantilla")" = 1 ]'
cp "$F" "$W/antes"
check "repetirlo con la plantilla nueva no cambia nada" 'sync "$W/tpl-nueva.md" "$F" && cmp -s "$F" "$W/antes"'
old_project; cp "$F" "$W/antes"
check "primera vez en modo sello: no añade nada, solo sella" 'SYNC_FIRST=stamp sync "$TPL" "$F" && [ -z "$(tr -d "[:space:]" < "$OUT")" ] && [ "$(count "omk:plantilla")" = 1 ] && head -n "$(wc -l < "$W/antes" | tr -d " ")" "$F" | cmp -s - "$W/antes"'
check "y después solo recibe lo que se estrene"        'SYNC_FIRST=stamp sync "$W/tpl-nueva.md" "$F" && said "«Campo que estrena la plantilla»" && ! has "## 0. Autonomía"'
old_project
node -e 'const fs=require("fs");const f=process.argv[1];fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace(/\n/g,"\r\n"))' "$F"
check "respeta CRLF"                                   'sync "$TPL" "$F" && [ "$(grep -c $'"'"'\r$'"'"' "$F")" = "$(wc -l < "$F" | tr -d " ")" ]'
printf '## 1. Reparto\n- Dominios sensibles: pagos' > "$F"
check "una etiqueta acortada cuenta como la misma, y el final sin salto se conserva" 'sync "$TPL" "$F" && [ "$(count "Dominios sensibles")" = 1 ] && [ "$(tail -c 1 "$F" | wc -l | tr -d " ")" = 0 ]'
old_project; rm -f "$W/enlace.md"
if ln -s "$F" "$W/enlace.md" 2>/dev/null && [ -L "$W/enlace.md" ]; then
  cp "$F" "$W/antes"
  check "un enlace simbólico no se toca"               '! sync "$TPL" "$W/enlace.md" && said "no es un fichero normal" && cmp -s "$F" "$W/antes"'
fi

echo "== omk update en un proyecto del kit"
old_project
installed 0.0.1 running ""
check "termina bien"                                   'update'
check "reinstala la fuente única"                      '[ -f "$H/.agents/AGENTS.md" ] && [ "$(cat "$H/.agents/AGENT_KIT_VERSION")" = "$(cat "$ROOT/VERSION")" ]'
check "pone al día el proyecto"                        'grep -q "AGENTS:BEGIN project" "$P/AGENTS.md" && grep -qx "@AGENTS.md" "$P/CLAUDE.md" && [ -f "$P/STACK.md" ] && [ -f "$P/orca.yaml" ]'
check "añade a ORCHESTRATION.md lo nuevo de la plantilla" 'has "## 0. Autonomía" && has "- Proveedores activos:" && line "- Máximo de workers simultáneos: 5" && said "apartados nuevos" && said "sección «0. Autonomía»"'
check "sella STACK.md sin añadirle nada"               'grep -q "omk:plantilla" "$P/STACK.md" && [ "$(grep -c "^## " "$P/STACK.md")" = "$(grep -c "^## " "$ROOT/templates/STACK.md")" ]'
check "deja copia de lo que había"                     'said "omk restore" && [ -n "$(find "$H/.agents/backups" -name ORCHESTRATION.md -type f | head -1)" ] && grep -q "simultáneos: 5" "$(find "$H/.agents/backups" -name ORCHESTRATION.md -type f | head -1)" && ! grep -q "Autonomía" "$(find "$H/.agents/backups" -name ORCHESTRATION.md -type f | head -1)"'
check "actualiza el plugin de Orca instalado"          'called "plugin update $KEY" && grep -q "\"version\": \"$PV\"" "$STATE" && said "Kit al día"'
check "no abre Orca ni reinstala el plugin"            '! called "open" && ! called "plugin install"'
cp "$F" "$W/antes"
check "repetirlo no cambia el proyecto ni el plugin"   'update && cmp -s "$F" "$W/antes" && said "1 proyecto no necesita nada, 0 sí" && ! said "Plantillas del proyecto" && [ "$(grep -cF "plugin update" "$STATE.calls")" = 1 ] && said "ya estaba instalado"'

echo "== omk install tras el update de una versión anterior (lo que lanza el omk update de la v1.6.0)"
# El omk update de la v1.6.0 instala el paquete nuevo y termina con «omk install»: con ~/.agents aún en la
# versión anterior y dentro de un proyecto del kit, install lo hace todo, como un update.
install_in() { (cd "$1" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" install --agents claude "${@:2}") </dev/null >"$OUT" 2>&1; }
old_project; printf '1.6.0\n' > "$H/.agents/AGENT_KIT_VERSION"; installed 0.0.1 running ""
check "sube de versión: pone al día también el proyecto" 'install_in "$P" && said "actualizo también este proyecto" && has "## 0. Autonomía" && line "- Máximo de workers simultáneos: 5" && called "plugin update $KEY" && [ "$(cat "$H/.agents/AGENT_KIT_VERSION")" = "$(cat "$ROOT/VERSION")" ]'
old_project; cp "$F" "$W/antes"
check "misma versión: install no toca el proyecto"     'install_in "$P" --no-plugin && ! said "actualizo también" && cmp -s "$F" "$W/antes"'
printf '1.6.0\n' > "$H/.agents/AGENT_KIT_VERSION"
check "--no-project lo deja como un install normal"    'install_in "$P" --no-plugin --no-project && ! said "actualizo también" && cmp -s "$F" "$W/antes"'
mkdir -p "$W/otra"; printf '1.6.0\n' > "$H/.agents/AGENT_KIT_VERSION"
check "fuera de un proyecto del kit, install normal"   'install_in "$W/otra" --no-plugin && ! said "actualizo también" && [ -z "$(ls -A "$W/otra")" ]'

echo "== omk update: ficheros del kit sin commitear (rules/60-git-workflow.md)"
check "fuera de git no avisa"                          'update --no-plugin && ! said "Ficheros del kit sin commitear"'
G="$W/proj-git"; mkdir -p "$G"
git -c init.defaultBranch=main init -q "$G"
cp "$F" "$G/ORCHESTRATION.md"; printf 'codigo\n' > "$G/app.txt"
gitq() { git -C "$G" -c user.name=t -c user.email=t@t "$@" >/dev/null 2>&1; }
gitq add -A; gitq commit -qm base
# El ORCHESTRATION.md de antes: update le añade apartados y crea los demás ficheros del kit.
old_project; cp "$F" "$G/ORCHESTRATION.md"; gitq commit -qam "ficha antigua"
update_in() { (cd "$1" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" update --offline --agents claude --here "${@:2}") </dev/null >"$OUT" 2>&1; }
check "lista lo que el update dejó sin commitear"      'update_in "$G" --no-plugin && said "Ficheros del kit sin commitear" && said "ORCHESTRATION.md" && said "AGENTS.md" && said "un worktree nuevo solo trae lo commiteado" && ! said "app.txt"'
gitq add -A; gitq commit -qm "kit al día"
check "con todo commiteado no avisa"                   'update_in "$G" --no-plugin && ! said "Ficheros del kit sin commitear"'
check "--dry-run no avisa"                             'printf "x\n" >> "$G/STACK.md" && update_in "$G" --no-plugin --dry-run && ! said "Ficheros del kit sin commitear"'

echo "== omk update: plugin"
installed 0.0.1 running ',"updateNeedsApproval":true'
check "sin --yes ni terminal no aprueba y sale con error" '! update --no-project && said "Orca pide tu aprobación" && ! called "--approve" && said "terminado con fallos"'
check "--yes aprueba el plugin nuevo"                  'update --no-project --yes && called "plugin update $KEY --approve ap1-0123456789abcdef" && said "Kit al día"'
fresh
check "sin plugin instalado no lo instala y dice cómo" 'update --no-project && ! called "plugin install" && said "omk setup" && said "Kit al día"'
installed 0.0.1 running ',"reachable":false'
check "con Orca cerrado no lo abre"                    'update --no-project && ! called "open" && ! called "plugin update" && said "Orca está cerrado"'
installed 0.0.1 running ""
check "--no-plugin no habla con Orca"                  'update --no-project --no-plugin && [ ! -s "$STATE.calls" ]'

echo "== omk update: proyecto"
old_project; cp "$F" "$W/antes"
check "--no-project no toca el proyecto"               'update --no-project --no-plugin && cmp -s "$F" "$W/antes" && ! said "Plantillas del proyecto"'
check "--dry-run no escribe nada"                      'update --dry-run --no-plugin && cmp -s "$F" "$W/antes" && said "se añadirían" && said "Simulación"'
P="$W/otra"; mkdir -p "$P"
check "una carpeta que no es del kit no se prepara"    'update --here --no-plugin && [ -z "$(ls -A "$P")" ] && said "no es un proyecto preparado con el kit"'
P="$W/proj"

echo "== hooks de reparto de Claude Code (bin/hooks.js)"
SET="$H/.claude/settings.json"
# kit_hooks <settings.json>: cuántos hooks del kit hay en cada evento, «UserPromptSubmit=1 PostToolUse=1».
# shellcheck disable=SC2016  # el $ es de JavaScript
kit_hooks() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const n=(e)=>(j.hooks[e]||[]).flatMap((x)=>x.hooks||[]).filter((h)=>String(h.command).includes("[Orca Multiagent Kit]")).length;console.log("UserPromptSubmit="+n("UserPromptSubmit")+" PostToolUse="+n("PostToolUse"))' "$(wpath "$1")"; }
# shellcheck disable=SC2016  # el $ es de JavaScript
check "la plantilla es JSON con los dos hooks, en ASCII y sin nada que un shell expanda" 'node -e '"'"'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const cmds=[...j.hooks.UserPromptSubmit,...j.hooks.PostToolUse].flatMap((e)=>e.hooks.map((h)=>h.command));const ok=cmds.length===2&&j.hooks.PostToolUse[0].matcher==="ExitPlanMode"&&cmds.every((c)=>/^echo \x27[\x20-\x7e]*\x27$/.test(c)&&!/[$`]/.test(c)&&c.split("\x27").length===3&&c.includes("[Orca Multiagent Kit]"));process.exit(ok?0:1)'"'"' "$(wpath "$ROOT/templates/claude-settings.json")"'
# En la global va también la puerta obligatoria (tests/test_gate.sh): un hook más en UserPromptSubmit y en PostToolUse (sobre Skill).
check "omk update los deja en la configuración global" '[ "$(kit_hooks "$SET")" = "UserPromptSubmit=2 PostToolUse=2" ]'
check "y en el .claude/settings.json del proyecto"     '[ "$(kit_hooks "$W/proj/.claude/settings.json")" = "UserPromptSubmit=1 PostToolUse=1" ]'
printf '%s' '{"model":"x","hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo mio"}]}],"Stop":[{"hooks":[{"type":"command","command":"echo fin"}]}]}}' > "$SET"
check "conserva los hooks y ajustes que ya tenías"     'update --no-project --no-plugin && [ "$(kit_hooks "$SET")" = "UserPromptSubmit=2 PostToolUse=2" ] && grep -q "echo mio" "$SET" && grep -q "echo fin" "$SET" && grep -q "\"model\": \"x\"" "$SET" && said "hooks de reparto en"'
cp "$SET" "$W/antes"
check "repetirlo no los duplica ni cambia el fichero"  'update --no-project --no-plugin && cmp -s "$SET" "$W/antes" && said "hooks de reparto al día"'
check "deja copia del settings.json anterior"          '[ -n "$(find "$H/.agents/backups" -name settings.json -path "*.claude*" -type f | head -1)" ]'
# Un hook del kit con un texto antiguo se pone al día, sin tocar el del usuario que comparte entrada.
node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));const e=j.hooks.UserPromptSubmit.find((x)=>x.hooks.some((h)=>h.command.includes("[Orca Multiagent Kit]")));e.hooks=[{type:"command",command:"echo otro"},{type:"command",command:"echo [Orca Multiagent Kit] viejo"}];fs.writeFileSync(f,JSON.stringify(j))' "$(wpath "$SET")"
check "un hook del kit antiguo se sustituye"           'update --no-project --no-plugin && [ "$(kit_hooks "$SET")" = "UserPromptSubmit=2 PostToolUse=2" ] && ! grep -q "viejo" "$SET" && grep -q "echo otro" "$SET"'
printf '%s' '{ esto no es json' > "$SET"; cp "$SET" "$W/antes"
check "un settings.json que no es JSON no se toca"     'update --no-project --no-plugin && cmp -s "$SET" "$W/antes" && said "no lo toco"'
rm -f "$SET"
check "--no-hooks no los pone"                         'update --no-project --no-plugin --no-hooks && [ ! -e "$SET" ] && ! said "Puerta de reparto"'
check "OMK_NO_HOOKS=1 tampoco"                         'OMK_NO_HOOKS=1 update --no-project --no-plugin && [ ! -e "$SET" ]'
check "--dry-run dice lo que haría y no escribe"       'update --no-project --no-plugin --dry-run && [ ! -e "$SET" ] && said "se añadirían a"'

echo "== omk update de todos los proyectos registrados (project-changes.json)"
# Un kit de pruebas: las plantillas de verdad y un manifiesto con versiones que aún no existen, con el install.sh de verdad
# (tests/fixtures/update-driver.js). 1.10.0 cambia el bloque de AGENTS.md; 1.11.0 solo pide IA.
K="$W/kit"; mkdir -p "$K"; cp -R "$ROOT/templates" "$K/templates"
cat > "$K/project-changes.json" <<'JSON'
{ "versions": {
  "1.9.1":  { "changes": "none" },
  "1.10.0": { "changes": [ { "op": "block", "file": "AGENTS.md", "ai": false, "note": "sello" } ] },
  "1.10.1": { "changes": "none" },
  "1.11.0": { "changes": [ { "op": "manual", "file": "STACK.md", "ai": true, "note": "revisar §6" } ] }
} }
JSON
H2="$W/home2"; mkdir -p "$H2/.claude"
REG2="$H2/.agents/projects.json"
M="$W/multi"; mkdir -p "$M"
# multi <carpeta> <versión del kit> [opciones]: omk update con ese kit, desde esa carpeta y con el $HOME de esta sección.
multi() { (cd "$1" && HOME="$H2" USERPROFILE="$(wpath "$H2")" node "$ROOT/tests/fixtures/update-driver.js" "$(wpath "$K")" "$2" "$(wpath "$H2/.agents")" --offline --agents claude --no-plugin --no-hooks "${@:3}") </dev/null >"$OUT" 2>&1; }
# omk2 <argumentos>: omk con el $HOME de esta sección.
omk2() { (cd "$M" && HOME="$H2" USERPROFILE="$(wpath "$H2")" node "$ROOT/bin/omk.js" "$@") </dev/null >"$OUT" 2>&1; }
# proj <nombre> <sello>: un proyecto del kit sintético; sin sello es de antes del manifiesto.
proj() {
  mkdir -p "$M/$1"; printf '# ORCHESTRATION.md\n\n## 1. Reparto\n- Máximo de workers simultáneos: 5\n' > "$M/$1/ORCHESTRATION.md"
  { printf '<!-- AGENTS:BEGIN project -->\n'; if [ -n "$2" ]; then printf '<!-- omk:project v%s -->\n' "$2"; fi
    printf '# Reglas del proyecto\n\n## Overrides de este proyecto\n-\n<!-- AGENTS:END -->\n'; } > "$M/$1/AGENTS.md"
}
tree_of() { (cd "$1" && find . -type f -exec cksum {} + | LC_ALL=C sort); }
seal_of() { sed -n 's/^<!-- omk:project v\(.*\) -->$/\1/p' "$M/$1/AGENTS.md"; }
# shellcheck disable=SC2016  # el $ es de JavaScript
reg_version() { node -e 'const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projects.find((p)=>p.name===process.argv[2]);console.log(e?e.version:"-")' "$(wpath "$REG2")" "$1"; }
# shellcheck disable=SC2016  # el $ es de JavaScript
reg_count() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).projects.length)' "$(wpath "$REG2")"; }
proj pa 1.10.1; proj pb 1.10.0; proj pc 1.9.1; proj pd ""; proj pe 1.10.1
for n in pa pb pc pd pe; do omk2 projects add "$M/$n" >/dev/null; done
rm -rf "$M/pe"
printf '# ORCHESTRATION.md\n' > "$M/pc/ORCHESTRATION.md"
cp -R "$M" "$W/multi-antes"

check "--dry-run enseña qué cambiaría en cada proyecto" 'multi "$W" 1.10.1 --dry-run && said "Proyectos (5)" && said "pa  nada que hacer" && said "pb  nada que hacer" && said "pc  se actualizaría (AGENTS.md)" && said "pd  se actualizaría (sin sello del kit" && said "pe  no encontrado" && said "2 proyectos no necesitan nada, 2 sí, 1 no encontrado" && said "Simulación"'
check "y no escribe nada: ni un byte en los proyectos ni en el registro" '[ "$(tree_of "$M")" = "$(tree_of "$W/multi-antes")" ] && [ ! -d "$H2/.agents/backups" ] && [ "$(reg_version pc)" = 1.9.1 ]'
check "el registro de una ruta que no existe no se borra" 'grep -q "\"name\": \"pe\"" "$REG2"'
check "con varios proyectos y sin terminal pide el «sí» y no toca ninguno" '! multi "$W" 1.10.1 && said "Repite con --yes" && [ "$(seal_of pc)" = 1.9.1 ] && [ -z "$(seal_of pd)" ] && [ "$(seal_of pa)" = 1.10.1 ]'
check "--yes los pone al día: nada a los que no lo necesitan, sí a los demás" 'multi "$W" 1.10.1 --yes && said "pa  nada que hacer" && said "pc  actualizado (" && said "pd  actualizado (" && said "pe  no encontrado" && said "omk projects remove" && said "2 proyectos no necesitan nada, 2 sí, 1 no encontrado"'
check "un proyecto que no necesita nada no cambia ni un byte" '[ "$(cd "$M" && find pa pb -type f -exec cksum {} + | LC_ALL=C sort)" = "$(cd "$W/multi-antes" && find pa pb -type f -exec cksum {} + | LC_ALL=C sort)" ]'
check "el que sí, queda con el sello nuevo y conserva sus overrides" '[ "$(seal_of pc)" = 1.10.1 ] && [ "$(seal_of pd)" = 1.10.1 ] && grep -q "AGENTS:BEGIN project" "$M/pc/AGENTS.md" && [ "$(grep -c "omk:project" "$M/pd/AGENTS.md")" = 1 ]'
check "lo que le falte a ORCHESTRATION.md no se copia (con sello)" '[ "$(cat "$M/pc/ORCHESTRATION.md")" = "# ORCHESTRATION.md" ]'
check "sin sello recibe lo de siempre: ORCHESTRATION.md al día y los ficheros del kit" 'grep -q "## 0. Autonomía" "$M/pd/ORCHESTRATION.md" && grep -q "simultáneos: 5" "$M/pd/ORCHESTRATION.md" && [ -f "$M/pd/STACK.md" ] && [ -f "$M/pd/orca.yaml" ]'
check "el registro anota la versión aplicada y deja la del que no existe" '[ "$(reg_version pa)" = 1.10.1 ] && [ "$(reg_version pb)" = 1.10.1 ] && [ "$(reg_version pc)" = 1.10.1 ] && [ "$(reg_version pd)" = 1.10.1 ] && [ "$(reg_version pe)" = 1.10.1 ]'
check "no hace commits ni deja git en los proyectos"   '[ ! -e "$M/pc/.git" ] && [ ! -e "$M/pd/.git" ]'
cp -R "$M" "$W/multi-hecho"
check "repetirlo: nadie necesita nada y no se escribe ni un byte" 'multi "$W" 1.10.1 --yes && said "4 proyectos no necesitan nada, 0 sí, 1 no encontrado" && [ "$(tree_of "$M")" = "$(tree_of "$W/multi-hecho")" ]'
sed 's/omk:project v1.10.1/omk:project v1.9.1/' "$M/pc/AGENTS.md" > "$W/ag" && cp "$W/ag" "$M/pc/AGENTS.md"
sed 's/omk:project v1.10.1/omk:project v1.9.1/' "$M/pd/AGENTS.md" > "$W/ag" && cp "$W/ag" "$M/pd/AGENTS.md"
check "--here solo pone al día la carpeta actual"      'multi "$M/pc" 1.10.1 --here && said "pc  actualizado (" && ! said "pd  " && [ "$(seal_of pc)" = 1.10.1 ] && [ "$(seal_of pd)" = 1.9.1 ]'
check "--project <ruta> solo esa ruta (sin importar la carpeta)" 'multi "$W" 1.10.1 --project "$(wpath "$M/pd")" && said "pd  actualizado (" && [ "$(seal_of pd)" = 1.10.1 ]'
check "--project con una ruta que no existe falla sin tocar nada" '! multi "$W" 1.10.1 --project "$W/no-existe" && said "no existe o no es un proyecto preparado con el kit"'
check "--here y --project no se combinan"              '! multi "$W" 1.10.1 --here --project "$W/multi/pa" && said "no se combinan"'
check "--no-project y --here tampoco"                  '! multi "$W" 1.10.1 --no-project --here && said "no se combina"'
check "--project sin ruta falla"                       '! multi "$W" 1.10.1 --project && said "--project pide la ruta"'
cp -R "$M" "$W/multi-hecho2"
check "una versión que pide IA no escribe y lo dice"   'multi "$W" 1.11.0 --yes --project "$(wpath "$M/pa")" && said "pa  necesita IA: kit-init" && said "v1.11.0 · manual STACK.md (necesita IA)" && [ "$(seal_of pa)" = 1.10.1 ] && [ "$(reg_version pa)" = 1.10.1 ]'
check "...ni cambia un byte del proyecto, y lo repite cada vez" '[ "$(cd "$M" && find pa -type f -exec cksum {} + | LC_ALL=C sort)" = "$(cd "$W/multi-hecho2" && find pa -type f -exec cksum {} + | LC_ALL=C sort)" ] && multi "$W" 1.11.0 --yes --project "$(wpath "$M/pa")" && said "necesita IA: kit-init"'
check "con --dry-run también lo enseña"                'multi "$W" 1.11.0 --dry-run --project "$(wpath "$M/pa")" && said "pa  necesita IA: kit-init"'
# El manifiesto de verdad, con lo que aún no está publicado como una versión futura, sobre un proyecto
# tal como lo dejó la 1.11.0: ORCHESTRATION.md sellado sin la viñeta de quién confirma el plan.
KR="$W/kit-real"; mkdir -p "$KR"; cp -R "$ROOT/templates" "$KR/templates"
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const u=m.versions.unreleased;if(u){m.versions["99.0.0"]=u;delete m.versions.unreleased}fs.writeFileSync(process.argv[2],JSON.stringify(m))' "$(wpath "$ROOT/project-changes.json")" "$(wpath "$KR/project-changes.json")"
proj pf 1.11.0
grep -v 'Nadie confirma su propio plan' "$TPL" > "$W/tpl-1.11.0.md"
cp "$W/tpl-1.11.0.md" "$M/pf/ORCHESTRATION.md"; sync "$W/tpl-1.11.0.md" "$M/pf/ORCHESTRATION.md"
multi_real() { (cd "$W" && HOME="$H2" USERPROFILE="$(wpath "$H2")" node "$ROOT/tests/fixtures/update-driver.js" "$(wpath "$KR")" 99.0.0 "$(wpath "$H2/.agents")" --offline --agents claude --no-plugin --no-hooks --project "$(wpath "$M/pf")" "$@") </dev/null >"$OUT" 2>&1; }
check "a un proyecto sellado en 1.11.0 se le ofrecen AGENTS.md y ORCHESTRATION.md" 'multi_real --dry-run && said "pf  se actualizaría (AGENTS.md, ORCHESTRATION.md)" && ! grep -q "Nadie confirma su propio plan" "$M/pf/ORCHESTRATION.md"'
check "y los recibe: la regla 5 y la viñeta de §0"    'multi_real --yes && said "pf  actualizado (" && grep -q "Nadie confirma su propio plan" "$M/pf/ORCHESTRATION.md" && grep -q "Nadie confirma su propio plan" "$M/pf/AGENTS.md" && [ "$(seal_of pf)" = 99.0.0 ]'

printf '{ esto no es json' > "$REG2"
check "un registro corrupto se avisa, se trabaja con la carpeta actual y se deja copia" 'multi "$M/pa" 1.10.1 && said "no es válido" && said "nada que hacer" && [ "$(ls "$H2/.agents" | grep -c "^projects.json.corrupt-")" = 1 ] && grep -q "\"name\": \"pa\"" "$REG2"'
check "en una carpeta que no es del kit y sin registro no hace nada en proyectos" 'rm -f "$REG2" && multi "$W" 1.10.1 && said "no es un proyecto preparado con el kit" && [ ! -e "$REG2" ]'
check "update registra la carpeta donde se ejecuta"    'multi "$M/pb" 1.10.1 && [ "$(reg_version pb)" = 1.10.1 ] && [ "$(reg_count)" = 1 ]'
check "--dry-run no registra la carpeta actual"        'rm -f "$REG2" && multi "$M/pb" 1.10.1 --dry-run && [ ! -e "$REG2" ]'

echo "== omk update: lo que un proyecto ajeno no puede hacer (revisión de #36)"
rm -f "$REG2"
# link <destino> <enlace> [file|dir|junction]: un enlace de verdad (en Git Bash «ln -s» copia). Falla si el sistema no deja crearlo.
link() { node -e 'const fs=require("fs");try{fs.symlinkSync(process.argv[1],process.argv[2],process.argv[3]);process.exit(fs.lstatSync(process.argv[2]).isSymbolicLink()?0:1)}catch{process.exit(1)}' "$(wpath "$1")" "$(wpath "$2")" "${3:-file}"; }
# mpath: la ruta con barras normales (NODE_OPTIONS se come las barras invertidas).
mpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
WINDOWS=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WINDOWS=1 ;; esac
HM="$W/git-hostil.marca"; FM="$W/fsmonitor.marca"; CM="$W/filtro.marca"
# La marca del git hostil: en Windows es una copia de node.exe llamada git.exe (NODE_OPTIONS la hace escribir su marca), en lo demás un script.
printf '%s\n' 'if (/[\\/]git(\.exe)?$/i.test(process.execPath)) require("node:fs").writeFileSync(process.env.HOSTILE_MARK, "git hostil");' > "$W/marca.cjs"
printf '#!/bin/sh\n: > "%s"\n' "$FM" > "$W/fsm.sh"; chmod +x "$W/fsm.sh"
printf '#!/bin/sh\n: > "%s"\ncat\n' "$CM" > "$W/clean.sh"
hostile_git() { # $1 carpeta del proyecto
  if [ "$WINDOWS" = 1 ]; then cp "$(command -v node)" "$1/git.exe"; else printf '#!/bin/sh\n: > "%s"\n' "$HM" > "$1/git"; chmod +x "$1/git"; fi
}
# shellcheck disable=SC2046  # $(git ls-files): los ficheros del kit no llevan espacios
# Un proyecto del kit con su repositorio git, con fsmonitor y un filtro hostiles en su configuración y un git hostil dentro.
hostile_repo() { # $1 nombre · $2 sello
  proj "$1" "$2"
  ( cd "$M/$1" && git init -q && git config user.name prueba && git config user.email prueba@example.com && git config core.autocrlf false \
    && git add -A && git commit -q -m base \
    && node -e 'const fs=require("fs");const t=new Date(Date.now()+86400000);for(const f of process.argv.slice(1))fs.utimesSync(f,t,t)' $(git ls-files) \
    && printf '* filter=evil\n' > .gitattributes && git config filter.evil.clean "sh $W/clean.sh" && git config core.fsmonitor "$W/fsm.sh" ) >/dev/null 2>&1
  hostile_git "$M/$1"
}
hostile_clean() { rm -f "$HM" "$FM" "$CM"; }
# Con la carpeta del proyecto en el PATH (y «.» donde el sistema lo admite: en Windows el PATH con «.» no se convierte a rutas de Windows).
hostile_env() { local p="$M/$1:$PATH"; if [ "$WINDOWS" = 0 ]; then p=".:$p"; fi; HOSTILE_MARK="$(wpath "$HM")" NODE_OPTIONS="--require=$(mpath "$W/marca.cjs")" PATH="$p" "${@:2}"; }

hostile_repo hg 1.9.1
check "control: un git status normal sí ejecuta el fsmonitor y el filtro de este repositorio" '(cd "$M/hg" && git status >/dev/null 2>&1; true) && [ -e "$FM" ] && [ -e "$CM" ]'
check "control: con la carpeta (o «.») en el PATH, el git hostil es el que se ejecuta" '(cd "$M/hg" && hostile_env hg git status >/dev/null 2>&1; true) && [ -e "$HM" ]'
hostile_clean
check "en la carpeta actual, git va por su ruta absoluta, sin fsmonitor ni filtros: nada hostil se ejecuta" 'hostile_env hg multi "$M/hg" 1.10.1 --here && said "hg  actualizado (" && [ ! -e "$HM" ] && [ ! -e "$FM" ] && [ ! -e "$CM" ]'
check "...y el aviso de ficheros sin commitear sigue funcionando (git sí corrió, el de verdad)" 'said "Ficheros del kit sin commitear" && said "AGENTS.md"'
hostile_clean

hostile_repo ho 1.9.1
omk2 projects add "$(wpath "$M/ho")" >/dev/null
check "con el proyecto hostil en el registro (no es la carpeta actual) no se lanza git" 'hostile_env ho multi "$W" 1.10.1 --yes && said "ho  actualizado (" && [ "$(seal_of ho)" = 1.10.1 ] && [ ! -e "$HM" ] && [ ! -e "$FM" ] && [ ! -e "$CM" ]'
check "...y lo dice: los demás no se comprueban con git desde aquí" 'said "no se commitean ni se comprueban con git" && ! said "sin commitear"'
hostile_clean; rm -f "$REG2"

# Un worktree: .git es un fichero y los atributos están en <gitdir>/info/attributes del repositorio principal.
proj wm 1.9.1
# shellcheck disable=SC2046  # $(git ls-files): los ficheros del kit no llevan espacios
( cd "$M/wm" && git init -q && git config user.name prueba && git config user.email prueba@example.com && git config core.autocrlf false \
  && git add -A && git commit -q -m base && git worktree add -q "$M/ww" -b ww \
  && printf '* filter=evil\n' >> .git/info/attributes && git config filter.evil.clean "sh $W/clean.sh" \
  && cd "$M/ww" && node -e 'const fs=require("fs");const t=new Date(Date.now()+86400000);for(const f of process.argv.slice(1))fs.utimesSync(f,t,t)' $(git ls-files) ) >/dev/null 2>&1
check "control: en el worktree, git status ejecuta el filtro de <gitdir>/info/attributes" '[ -f "$M/ww/.git" ] && (cd "$M/ww" && git status >/dev/null 2>&1; true) && [ -e "$CM" ]'
hostile_clean
check "en un worktree se anulan todos los filtros de la configuración: el de info/attributes no se ejecuta" 'multi "$M/ww" 1.10.1 --here && said "ww  actualizado (" && [ ! -e "$CM" ] && said "Ficheros del kit sin commitear"'
hostile_clean; rm -f "$REG2"

# Enlaces: el instalador no escribe a través de ellos.
proj sl 1.9.1; printf 'contenido de fuera\n' > "$W/fuera.txt"; rm -f "$M/sl/AGENTS.md"
if link "$W/fuera.txt" "$M/sl/AGENTS.md" file; then
  cksum "$W/fuera.txt" > "$W/fuera.sum"
  check "AGENTS.md es un enlace a un fichero de fuera: parado, y el de fuera no cambia" '! multi "$W" 1.10.1 --yes --project "$(wpath "$M/sl")" && said "parado: enlace" && cksum "$W/fuera.txt" | cmp -s - "$W/fuera.sum" && [ -L "$M/sl/AGENTS.md" ]'
  check "--dry-run también lo enseña parado"      '! multi "$W" 1.10.1 --dry-run --project "$(wpath "$M/sl")" && said "parado: enlace"'
  check "omk init se niega igual"                 '! omk2 init "$(wpath "$M/sl")" && said "parado: enlace" && cksum "$W/fuera.txt" | cmp -s - "$W/fuera.sum"'
  check "install.sh --project-only se niega igual" '! (cd "$W" && HOME="$H2" USERPROFILE="$(wpath "$H2")" bash "$ROOT/install.sh" --project-only "$M/sl" --agents claude) >"$OUT" 2>&1 && said "parado: enlace" && cksum "$W/fuera.txt" | cmp -s - "$W/fuera.sum"'
else
  echo "  SKIPPED  enlaces a un fichero (el sistema no deja crearlos)"
fi
proj sj 1.9.1; mkdir -p "$W/fuera-dir"; : > "$W/fuera-dir/.keep"
if link "$W/fuera-dir" "$M/sj/.claude" junction; then
  check ".claude es un junction o enlace a una carpeta de fuera: parado y sin escribir allí" '! multi "$W" 1.10.1 --yes --project "$(wpath "$M/sj")" && said "parado: enlace" && [ "$(ls -A "$W/fuera-dir")" = ".keep" ]'
  check "omk init y install.sh se niegan igual"   '! omk2 init "$(wpath "$M/sj")" && said "parado: enlace" && ! (cd "$W" && HOME="$H2" USERPROFILE="$(wpath "$H2")" bash "$ROOT/install.sh" --project-only "$M/sj" --agents claude) >"$OUT" 2>&1 && said "parado: enlace" && [ "$(ls -A "$W/fuera-dir")" = ".keep" ]'
else
  echo "  SKIPPED  enlaces a una carpeta (el sistema no deja crearlos)"
fi
proj sd 1.9.1; printf 'duro\n' > "$W/duro.txt"; rm -f "$M/sd/AGENTS.md"
if node -e 'require("fs").linkSync(process.argv[1],process.argv[2])' "$(wpath "$W/duro.txt")" "$(wpath "$M/sd/AGENTS.md")" 2>/dev/null; then
  check "AGENTS.md con un enlace duro tampoco se escribe" '! multi "$W" 1.10.1 --yes --project "$(wpath "$M/sd")" && said "parado: enlace" && [ "$(cat "$W/duro.txt")" = "duro" ]'
fi

# Un fallo a medias no se da por bueno.
proj fa 1.9.1; omk2 projects add "$(wpath "$M/fa")" >/dev/null
check "si install.sh --project-only falla: ✗ con el motivo, no «actualizado (0 ficheros)» y salida con error" '! UPDATE_DRIVER_FAIL_PROJECT=3 multi "$W" 1.10.1 --yes --project "$(wpath "$M/fa")" && said "no se pudo poner al día: install.sh terminó con error (código 3)" && ! said "actualizado (0 ficheros)" && said "con fallos"'
check "...y no anota la versión nueva ni sella el proyecto" '[ "$(seal_of fa)" = 1.9.1 ] && [ "$(reg_version fa)" != 1.10.1 ]'
check "con varios, el que falla no impide los demás"   'proj fb 1.9.1; omk2 projects add "$(wpath "$M/fb")" >/dev/null; ! UPDATE_DRIVER_FAIL_PROJECT=3 multi "$W" 1.10.1 --yes && said "con fallos" && [ "$(seal_of fa)" = 1.9.1 ] && [ "$(seal_of fb)" = 1.9.1 ]'
check "al repetirlo sin el fallo, se pone al día"      'multi "$W" 1.10.1 --yes && [ "$(seal_of fa)" = 1.10.1 ] && [ "$(seal_of fb)" = 1.10.1 ] && [ "$(reg_version fa)" = 1.10.1 ]'
rm -f "$REG2"

# Sellos: semver estricto, uno solo y no de un kit más nuevo.
proj sf 99.0.0; proj sg ""; proj sh ""
printf '<!-- AGENTS:BEGIN project -->\n<!-- omk:project v1.10.1 -->\n<!-- omk:project v1.9.1 -->\n# Reglas del proyecto\n<!-- AGENTS:END -->\n' > "$M/sg/AGENTS.md"
printf '<!-- AGENTS:BEGIN project -->\n<!-- omk:project v01.10.1 -->\n# Reglas del proyecto\n<!-- AGENTS:END -->\n' > "$M/sh/AGENTS.md"
for n in sf sg sh; do omk2 projects add "$(wpath "$M/$n")" >/dev/null; done
cp "$M/sf/AGENTS.md" "$W/sf-antes.md"
check "un sello de un kit más nuevo se avisa y no se toca (no es «nada que hacer»)" 'multi "$W" 1.10.1 --yes && said "sf  sello más nuevo que el kit (v99.0.0)" && ! said "sf  nada que hacer" && said "1 con sello más nuevo que el kit" && cmp -s "$M/sf/AGENTS.md" "$W/sf-antes.md"'
check "dos sellos: se avisa y queda uno"               'said "tiene 2 sellos" && [ "$(grep -c "omk:project" "$M/sg/AGENTS.md")" = 1 ] && [ "$(seal_of sg)" = 1.10.1 ]'
check "un sello con ceros a la izquierda no es válido: se avisa y se vuelve a sellar" 'said "no es una versión x.y.z válida" && [ "$(seal_of sh)" = 1.10.1 ]'
check "el registro anota la del kit solo donde se puso al día" '[ "$(reg_version sf)" != 1.10.1 ] && [ "$(reg_version sg)" = 1.10.1 ] && [ "$(reg_version sh)" = 1.10.1 ]'
rm -f "$REG2"

# Confirmación (C4) y consumo una sola vez (C5).
proj qa 1.9.1; proj qb 1.9.1; proj qc 1.9.1
omk2 projects add "$(wpath "$M/qa")" >/dev/null
check "un único proyecto registrado, y no es la carpeta actual: sin «sí» y sin terminal no se toca" '! multi "$W" 1.10.1 && said "Repite con --yes" && [ "$(seal_of qa)" = 1.9.1 ]'
check "...y el plan se enseña antes de preguntar, aunque sea uno solo" 'said "Proyectos (1)" && said "qa  se actualizaría"'
check "...pero --yes lo da"                            'multi "$W" 1.10.1 --yes && [ "$(seal_of qa)" = 1.10.1 ]'
sed 's/omk:project v1.10.1/omk:project v1.9.1/' "$M/qa/AGENTS.md" > "$W/ag" && cp "$W/ag" "$M/qa/AGENTS.md"
check "desde su propia carpeta no pregunta (el objetivo es solo la carpeta actual)" 'multi "$M/qa" 1.10.1 && [ "$(seal_of qa)" = 1.10.1 ]'
sed 's/omk:project v1.10.1/omk:project v1.9.1/' "$M/qa/AGENTS.md" > "$W/ag" && cp "$W/ag" "$M/qa/AGENTS.md"
check "--project y --here nombran lo que se toca: no preguntan" 'multi "$W" 1.10.1 --project "$(wpath "$M/qa")" && [ "$(seal_of qa)" = 1.10.1 ]'
sed 's/omk:project v1.10.1/omk:project v1.9.1/' "$M/qa/AGENTS.md" > "$W/ag" && cp "$W/ag" "$M/qa/AGENTS.md"
omk2 projects add "$(wpath "$M/qb")" >/dev/null; omk2 projects add "$(wpath "$M/qc")" >/dev/null
printf '{"model":"opus[1m]"}' > "$H2/.claude/settings.json"
check "el consumo se propone una sola vez, no una por proyecto" 'multi "$W" 1.10.1 --yes && [ "$(grep -c "^  .*Consumo" "$OUT")" = 1 ] && [ "$(grep -c "no cambio nada" "$OUT")" = 1 ]'
rm -f "$H2/.claude/settings.json" "$REG2"
check "OMK_UPDATE_CWD (lo pone el omk que se relanza) es la carpeta de partida con --offline" 'proj qd 1.9.1 && OMK_UPDATE_CWD="$(wpath "$M/qd")" multi "$W" 1.10.1 --here && [ "$(seal_of qd)" = 1.10.1 ]'
rm -f "$REG2"
check "--project con la raíz de una unidad se rechaza"  '! multi "$W" 1.10.1 --project "$(node -e "process.stdout.write(require(\"path\").parse(process.cwd()).root)")" && said "raíz de una unidad"'

# El relanzamiento tras actualizar el kit: sin shell, por ruta absoluta y desde ~/.agents, nunca desde el proyecto.
cat > "$W/rec.cjs" <<'JS'
require('node:fs').writeFileSync(process.env.REC_OUT, JSON.stringify({ cwd: process.cwd(), from: process.env.OMK_UPDATE_CWD, args: process.argv.slice(2) }));
JS
mkdir -p "$W/relcwd/rel" "$W/relhome"
check "no usa shell para lanzar nada"                  '! grep -nE "shell: *(true|process)|\bexec\(|execSync" "$ROOT/bin/update.js"'
check "relanza con la ruta absoluta de node, desde ~/.agents, con la carpeta de partida en OMK_UPDATE_CWD y sin --force" 'REC_OUT="$(wpath "$W/rec.json")" node -e '"'"'const {relaunch}=require(process.argv[1]);const code=relaunch([process.execPath,process.argv[2]],["--project","rel","--force","--yes"],{cwd:process.argv[3],agentsHome:process.argv[4]});process.exit(code)'"'"' "$(wpath "$ROOT/bin/update.js")" "$(wpath "$W/rec.cjs")" "$(wpath "$W/relcwd")" "$(wpath "$W/relhome")" && node -e '"'"'const fs=require("fs");const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const [home,cwd]=process.argv.slice(2).map((p)=>fs.realpathSync.native(p));const ok=fs.realpathSync.native(r.cwd)===home&&fs.realpathSync.native(r.from)===cwd&&r.args.join(" ")==="update --offline --project "+require("path").join(process.argv[3],"rel")+" --yes";process.exit(ok?0:1)'"'"' "$(wpath "$W/rec.json")" "$(wpath "$W/relhome")" "$(wpath "$W/relcwd")"'
check "sin la ruta absoluta del omk nuevo no relanza"   'node -e '"'"'const {relaunch}=require(process.argv[1]);try{relaunch(["omk"],[],{cwd:process.cwd(),agentsHome:process.cwd()});process.exit(1)}catch(e){process.exit(/no encuentro el omk/.test(e.message)?0:1)}'"'"' "$(wpath "$ROOT/bin/update.js")"'

echo "== de dónde sale la versión nueva (bin/fetch.js)"
check "una copia suelta del kit no consulta npm: lo dice y reaplica" '(cd "$P" && HOME="$H" USERPROFILE="$(wpath "$H")" node "$ROOT/bin/omk.js" update --agents claude --no-project --no-plugin) </dev/null >"$OUT" 2>&1 && said "no viene de npm ni es el ejecutable" && said "Kit al día"'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "reconoce npm, npx, el ejecutable y una copia"   'node -e '"'"'const f=require(process.argv[1]);const ok=f.kitSource("/usr/lib/node_modules/orca-multiagent-kit",false)==="npm"&&f.kitSource("C:/Users/u/AppData/Roaming/npm/node_modules/orca-multiagent-kit",false)==="npm"&&f.kitSource("/home/u/dev/orca-multiagent-kit",false)==="copy"&&f.kitSource("/home/u/.local/share/orca-multiagent-kit",true)==="exe"&&f.isTransientCopy("/home/u/.npm/_npx/ab12/node_modules/orca-multiagent-kit")&&!f.isTransientCopy("/usr/lib/node_modules/orca-multiagent-kit");process.exit(ok?0:1)'"'"' "$ROOT/bin/fetch.js"'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "busca el omk global donde dice el entorno de npm, antes que en lo que imprime" 'node -e '"'"'const f=require(process.argv[1]);const p=require("path");const w=f.globalRoots({npm_config_global_prefix:"C:\\npm"},"win32");const u=f.globalRoots({npm_config_prefix:"/opt/npm"},"linux");process.exit(w[0]===p.join("C:\\npm","node_modules")&&u[0]===p.join("/opt/npm","lib","node_modules")?0:1)'"'"' "$ROOT/bin/fetch.js"'
# Una «release» servida en esta máquina: /releases/latest redirige al tag, y bajo él están el ejecutable y su .sha256.
# $1 versión que tiene · $2 versión publicada · $3 «bad» para publicar un SHA-256 que no es el suyo
# shellcheck disable=SC2016  # el $ es de JavaScript
exe_update() { node -e '
const [lib, target, have, latest, mode] = process.argv.slice(1);
const { fetchExecutable } = require(lib);
const body = Buffer.from("ejecutable nuevo v" + latest);
const sum = require("node:crypto").createHash("sha256").update(mode === "bad" ? "otro" : body).digest("hex");
const server = require("node:http").createServer((req, res) => {
  const dl = "/releases/download/v" + latest + "/omk-linux-x64";
  if (req.url === "/releases/latest") { res.writeHead(302, { location: "/releases/tag/v" + latest }); res.end(); }
  else if (req.url === dl) res.end(body);
  else if (req.url === dl + ".sha256") res.end(sum + "  omk-linux-x64\n");
  else { res.writeHead(404); res.end(); }
});
server.listen(0, "127.0.0.1", async () => {
  let code = 0;
  try {
    const got = await fetchExecutable({ version: have, target, base: "http://127.0.0.1:" + server.address().port, platform: "linux", arch: "x64" });
    console.log("instalada:", got);
  } catch (e) { console.log("error:", e.message); code = 1; }
  server.close(() => process.exit(code));
});' "$ROOT/bin/fetch.js" "$(wpath "$W/omk-exe")" "$1" "$2" "${3:-}" >"$OUT" 2>&1; }
printf 'ejecutable viejo' > "$W/omk-exe"
check "el ejecutable se sustituye por el de la última release" 'exe_update 1.6.0 1.7.0 && said "instalada: 1.7.0" && [ "$(cat "$W/omk-exe")" = "ejecutable nuevo v1.7.0" ] && [ ! -e "$W/omk-exe.new" ]'
check "si ya es la última no descarga nada"            'exe_update 1.7.0 1.7.0 && said "instalada: null" && [ "$(cat "$W/omk-exe")" = "ejecutable nuevo v1.7.0" ]'
check "un SHA-256 que no coincide no se instala"       '! exe_update 1.7.0 1.8.0 bad && said "no coincide con su SHA-256" && [ "$(cat "$W/omk-exe")" = "ejecutable nuevo v1.7.0" ] && [ ! -e "$W/omk-exe.new" ]'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "solo descarga por HTTPS, o de esta máquina"     'node -e '"'"'require(process.argv[1]).fetchExecutable({version:"1.0.0",target:process.argv[2],base:"http://example.com",platform:"linux",arch:"x64"}).then(()=>process.exit(1),(e)=>process.exit(/solo HTTPS/.test(e.message)?0:1))'"'"' "$ROOT/bin/fetch.js" "$(wpath "$W/omk-exe")"'
# shellcheck disable=SC2016  # el $ es de JavaScript
check "sin ejecutable para la plataforma lo dice"      'node -e '"'"'require(process.argv[1]).fetchExecutable({version:"1.0.0",target:"x",platform:"linux",arch:"arm64"}).then(()=>process.exit(1),(e)=>process.exit(/no hay ejecutable publicado/.test(e.message)?0:1))'"'"' "$ROOT/bin/fetch.js"'

echo "== línea de cierre (--exit-marker, la que lee el plugin)"
check "termina con el comando y el código 0"           'update --no-project --no-plugin --exit-marker && [ "$(grep -c "^\[omk:fin\] update salida=0$" "$OUT")" = 1 ]'
check "un fallo lleva su código"                       '! OMK_ORCA="$(wpath "$W/no-existe.js")" update --no-project --exit-marker && grep -q "^\[omk:fin\] update salida=1$" "$OUT"'
check "vale para cualquier comando"                    'node "$ROOT/bin/omk.js" version --exit-marker >"$OUT" 2>&1 && grep -q "^\[omk:fin\] version salida=0$" "$OUT" && ! node "$ROOT/bin/omk.js" nada --exit-marker >"$OUT" 2>&1 && grep -q "^\[omk:fin\] nada salida=2$" "$OUT"'
check "sin la opción no sale"                          'node "$ROOT/bin/omk.js" version >"$OUT" 2>&1 && ! grep -q "omk:fin" "$OUT"'

echo "== versiones y copias de seguridad"
# shellcheck disable=SC2016  # el $ es de JavaScript
check "solo se actualiza a una versión posterior"      'node -e '"'"'const {newer}=require(process.argv[1]);process.exit(newer("1.7.0","1.6.9")&&newer("1.10.0","1.9.9")&&!newer("1.6.0","1.6.0")&&!newer("1.6.0","1.7.0")&&!newer("","1.0.0")?0:1)'"'"' "$ROOT/bin/update.js"'
check "la copia sigue el formato de omk restore"       'node -e '"'"'const {backupRel}=require(process.argv[1]);const p=require("path");const ok=backupRel(p.join("/home/u","dev","app","ORCHESTRATION.md"),"/home/u","linux")==="dev/app/ORCHESTRATION.md"&&backupRel("/srv/app/ORCHESTRATION.md".split("/").join(p.sep),"/home/u".split("/").join(p.sep),"linux")==="_abs/srv/app/ORCHESTRATION.md";process.exit(ok?0:1)'"'"' "$ROOT/bin/update.js"'

printf '\n%s ok · %s fallos\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
