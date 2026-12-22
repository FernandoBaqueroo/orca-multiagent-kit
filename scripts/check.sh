#!/usr/bin/env bash
# Comprobaciones estáticas del kit: sintaxis, skills, versiones y rutas neutrales.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; cd "$ROOT"
FAIL=0
err(){ printf '  FAIL  %s\n' "$1"; FAIL=1; }
ok(){ printf '  ok    %s\n' "$1"; }

echo "== sintaxis bash"
for f in bin/*.js bin/run/*.js hooks/*.cjs scripts/*.js tests/fixtures/*.js; do
  node --check "$f" 2>/dev/null && ok "$f" || { command -v node >/dev/null && err "$f"; }
done
for f in install.sh scripts/*.sh tests/*.sh; do bash -n "$f" && ok "$f" || err "$f"; done
# bash 3.2 (macOS) lee un carácter no ASCII pegado a $VAR como parte del nombre: «$FIX»» falla con set -u. Usa ${VAR}.
for f in install.sh scripts/*.sh tests/*.sh; do
  if LC_ALL=C grep -nE '\$[A-Za-z_][A-Za-z0-9_]*[^ -~]' "$f" | LC_ALL=C grep -vqE '^[0-9]+:[[:space:]]*#' ; [ "${PIPESTATUS[1]}" -eq 0 ]; then err "$f: \$VAR pegado a un carácter no ASCII (usa \${VAR})"; fi
done

echo "== skills (frontmatter estándar SKILL.md)"
for f in skills/*/SKILL.md; do
  d="$(basename "$(dirname "$f")")"
  [ "$(sed -n '1p' "$f")" = "---" ] || { err "$f: sin frontmatter"; continue; }
  n="$(sed -n 's/^name: //p' "$f" | head -1)"
  desc="$(sed -n 's/^description: //p' "$f" | head -1)"
  [ "$n" = "$d" ] || err "$f: name '$n' no coincide con la carpeta"
  [ -n "$desc" ] || err "$f: sin description"
  [ "${#desc}" -le 1024 ] || err "$f: description > 1024 caracteres"
  case "$desc" in *'<'*|*'>'*) err "$f: description con < o >";; esac
  # La description es un escalar YAML sin comillas: «: » o « #» dentro la rompen y el agente se queda sin ella.
  case "$desc" in *': '*|*' #'*) err "$f: description con «: » o « #» (rompe el YAML del frontmatter)";; esac
done
ok "$(ls -d skills/*/ | wc -l | tr -d ' ') skills revisadas"

echo "== skills listadas en install.sh y en el núcleo"
for d in skills/*/; do s="$(basename "$d")"
  grep -Eq "^KIT_SKILLS=\"([^\"]* )?$s( |\")" install.sh || err "$s no está en KIT_SKILLS de install.sh"
  grep -q "\`$s\`" core/AGENTS.md || err "$s no está en el router de core/AGENTS.md"
done
ok "todas las skills están en install.sh y en el router"

echo "== versión coherente"
V="$(tr -d '[:space:]' < VERSION)"
echo "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || err "VERSION no es SemVer: $V"
grep -q "v$V" core/AGENTS.md || err "core/AGENTS.md no menciona v$V"
grep -q "## \[$V\]" CHANGELOG.md || err "CHANGELOG.md no tiene la sección [$V]"
grep -q "V$V" assets/banner.svg 2>/dev/null || python3 - "$V" <<'EOF' || err "assets/banner.svg no corresponde a v$V (ejecuta scripts/banner.py assets)"
import sys,subprocess,tempfile,pathlib
d=tempfile.mkdtemp(); subprocess.run([sys.executable,'scripts/banner.py',d],check=True)
sys.exit(0 if pathlib.Path(d,'banner.svg').read_text()==pathlib.Path('assets/banner.svg').read_text() else 1)
EOF
PV="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)"
[ "$PV" = "$V" ] || err "package.json ($PV) no coincide con VERSION ($V)"
grep -q "<span id=\"ver\">v$V</span>" site/index.html || err "site/index.html: el pie no dice v$V"
ok "versión $V"

echo "== manifiesto de cambios en proyectos (project-changes.json: una entrada por versión)"
if command -v node >/dev/null; then
  node - "$V" <<'EOF' && ok "project-changes.json con entrada para v$V" || err "project-changes.json"
const fs = require('fs')
const { OPS } = require('./bin/projects.js')
const problems = []
let versions
try { versions = JSON.parse(fs.readFileSync('project-changes.json', 'utf8')).versions } catch (e) { console.error(`  ${e.message}`); process.exit(1) }
if (!versions || typeof versions !== 'object' || Array.isArray(versions)) { console.error('  falta "versions"'); process.exit(1) }
if (!versions[process.argv[2]]) problems.push(`sin entrada para la versión ${process.argv[2]} (VERSION): declara "changes": "none" o la lista de cambios en los proyectos`)
for (const [v, entry] of Object.entries(versions)) {
  if (!/^\d+\.\d+\.\d+$/.test(v) && v !== 'unreleased') problems.push(`${v}: la clave debe ser una versión x.y.z o "unreleased"`)
  const ch = entry && entry.changes
  if (ch === 'none') continue
  if (!Array.isArray(ch) || ch.length === 0) { problems.push(`${v}: "changes" es "none" o una lista no vacía`); continue }
  for (const x of ch) {
    if (!x || !OPS.includes(x.op)) problems.push(`${v}: op no válida (${OPS.join(', ')})`)
    else if (x.op !== 'manual' && typeof x.file !== 'string') problems.push(`${v}: ${x.op} sin "file"`)
    if (x && typeof x.ai !== 'boolean') problems.push(`${v}: "ai" debe ser true o false`)
  }
}
problems.forEach((p) => console.error(`  ${p}`))
process.exit(problems.length ? 1 : 0)
EOF
else ok "project-changes.json sin comprobar (no hay node)"; fi

echo "== Olimpo (roles con nivel válido, modelos solo en models.md)"
OL=skills/orca/references/olimpo.md
NROL=0
while IFS= read -r line; do
  NROL=$((NROL+1))
  lvl="$(printf '%s' "$line" | awk -F'|' '{gsub(/^[ \t]+|[ \t]+$/,"",$4); print $4}')"
  case "$lvl" in alto|medio|bajo) ;; *) err "$OL: rol sin nivel válido (alto|medio|bajo): $(printf '%s' "$line" | cut -c1-60)" ;; esac
done <<EOF
$(grep -E '^\| \*\*' "$OL")
EOF
[ "$NROL" -ge 10 ] || err "$OL: solo $NROL roles (se esperan al menos 10)"
for lvl in alto medio bajo; do
  grep -Eq "^\| $lvl \|" templates/models.md || err "templates/models.md: falta la fila del nivel $lvl"
  grep -Eq "^\| \`$lvl\` \|" "$OL" || err "$OL: falta la definición del nivel $lvl"
done
# El kit no nombra versiones de modelo: caducan. Los nombres viven en ~/.agents/models.md, que es del usuario.
MODEL_ID='(claude-(opus|sonnet|haiku)-[0-9]|gpt-[0-9]|gemini-[0-9]|o[0-9]-(mini|pro))'
if grep -rnEi "$MODEL_ID" core rules skills templates >/dev/null; then
  grep -rnEi "$MODEL_ID" core rules skills templates | sed 's/^/  /'; err "versión concreta de un modelo en reglas, skills o plantillas"
fi
grep -q 'Agentes por capa' templates/ORCHESTRATION.md && err "templates/ORCHESTRATION.md conserva la tabla «Agentes por capa» (el reparto sale de olimpo.md)"
for f in SKILL.md references/units.md references/ledger.md references/integrate.md; do
  grep -q 'olimpo\|role\|cleanup' "skills/orca/$f" || err "skills/orca/$f no enlaza con Olimpo ni con la limpieza"
done
ok "$NROL roles · 3 niveles · sin versiones de modelo en el kit"
# omk team y el panel Equipo del plugin llevan su propia lista de roles: debe ser la de Olimpo sin Hefesto.
OLROLES="$(grep -E '^\| \*\*' "$OL" | sed -E 's/^\| \*\*([^*]+)\*\*.*/\1/' | grep -vx 'Hefesto' | sort | tr '\n' ' ')"
TEAMROLES="$(grep -oE "\['[a-z]+', '[^']+'\]" bin/team.js | sed -E "s/.*, '([^']+)'\]/\1/" | sort | tr '\n' ' ')"
PLUGROLES="$(grep -oE "name: '[^']+', work:" orca-plugin/src/kit.ts | sed -E "s/name: '([^']+)'.*/\1/" | sort | tr '\n' ' ')"
[ "$TEAMROLES" = "$OLROLES" ] || err "bin/team.js (ROLES) no lista los roles de $OL: ${TEAMROLES}≠ ${OLROLES}"
[ "$PLUGROLES" = "$OLROLES" ] || err "orca-plugin/src/kit.ts (TEAM_ROLES) no lista los roles de $OL: ${PLUGROLES}≠ ${OLROLES}"
ok "omk team y el plugin conocen los mismos roles que Olimpo"
# omk budget y la pestaña Consumo del plugin llevan cada uno sus listas, topes y valores recomendados: deben coincidir,
# lista a lista y clave a clave (un intercambio entre maxWorkers y maxShots no puede pasar).
budvals() { # fichero nombre-de-la-constante
  grep -E "^(export )?const $2 =" "$1" | { grep -oE "[A-Za-z]+: (\[[0-9]+, [0-9]+\]|[0-9]+)|'[a-z0-9]+'" || true; } | tr '\n' ' '
}
BUDOK=1
for name in MODELS EFFORTS LIMITS RECOMMENDED; do
  cli="$(budvals bin/budget.js "$name")"; plug="$(budvals orca-plugin/src/budget.ts "BUDGET_$name")"
  if [ -z "$cli" ] || [ "$cli" != "$plug" ]; then BUDOK=0; err "orca-plugin/src/budget.ts (BUDGET_$name) no coincide con bin/budget.js ($name): '$plug' ≠ '$cli'"; fi
done
if [ "$BUDOK" = 1 ]; then ok "omk budget y la pestaña Consumo del plugin tienen los mismos valores"; fi

echo "== confirmación 1 (quién confirma el plan de rondas; nadie el suyo)"
CONFOK=1
conf() { grep -qF -- "$2" "$1" || { CONFOK=0; err "$1: falta «$2»"; }; }
for f in AGENTS.md templates/AGENTS.md core/AGENTS.md rules/95-multi-agent.md skills/orca/SKILL.md; do
  conf "$f" "Nadie confirma su propio plan"
  conf "$f" "agente que dio la orden"
done
for f in AGENTS.md templates/AGENTS.md core/AGENTS.md rules/10-communication.md skills/orca/SKILL.md skills/orca/references/plan.md skills/orca/references/integrate.md skills/orca/references/plan-card.md skills/orca/references/ledger.md; do
  conf "$f" "§Quién confirma el plan de rondas"
done
conf rules/95-multi-agent.md "## Quién confirma el plan de rondas"
conf skills/orca/SKILL.md 'confirm1="<fecha> · <quién>"'
if [ "$CONFOK" = 1 ]; then ok "la regla está en 95-multi-agent.md y todos los sitios remiten a ella"; fi

echo "== oficina de bots (prompt del owner literal, montaje con todos sus roles)"
OFP=skills/oficina/references/prompt.md; OFM=skills/oficina/references/montaje.md
# El prompt es del owner y no se toca. Si el owner entrega otro, se sustituye el fichero y este valor (git hash-object).
OFSHA=2cc53cdb26a7b53848b084d2aaa731aeda59c06b
[ "$(git hash-object "$OFP")" = "$OFSHA" ] || err "$OFP no es el prompt literal del owner"
OFROLES="$(sed -nE 's/^- ([a-z]+(-[a-z]+)?): .*/\1/p' "$OFP")"
OFCLANS="$(sed -nE 's/^CLAN ([A-Z]+) .*/\1/p' "$OFP" | tr '[:upper:]' '[:lower:]')"
for r in $OFROLES; do
  [ "$(grep -E '^\| `' "$OFM" | cut -d'|' -f2,3 | grep -c "\`$r\`")" -eq 1 ] || err "$OFM: el rol $r del prompt no está en una sola fila"
done
for c in $OFCLANS; do grep -q "^| \`$c\` |" "$OFM" || err "$OFM: falta el bot del clan $c"; done
NOFR="$(printf '%s\n' "$OFROLES" | grep -c .)"; NOFB="$(grep -cE '^\| `' "$OFM")"
[ "$NOFR" -eq 32 ] && [ "$NOFB" -eq 14 ] || err "oficina: $NOFR roles y $NOFB bots (se esperan 32 y 14)"
ok "$NOFR roles en $NOFB bots"

echo "== rutas neutrales (sin ~/.claude/rules ni ~/.gemini/rules en reglas y skills)"
# shellcheck disable=SC2088  # se busca el texto literal "~/", no una ruta
if grep -rnE '~/\.(claude|gemini)/rules' core rules skills templates output-styles >/dev/null; then
  # shellcheck disable=SC2088
  grep -rnE '~/\.(claude|gemini)/rules' core rules skills templates output-styles | sed 's/^/  /'; err "rutas específicas de un agente"
else ok "sin rutas específicas"; fi

echo "== plugin de Orca (manifiesto, sin Orca; la validación completa es \`orca plugin validate orca-plugin\`)"
if command -v node >/dev/null; then
  node - orca-plugin <<'EOF' && ok "orca-plugin/orca-plugin.json" || err "orca-plugin/orca-plugin.json"
const fs = require('fs'), path = require('path')
const dir = process.argv[2], problems = []
let m
try { m = JSON.parse(fs.readFileSync(path.join(dir, 'orca-plugin.json'), 'utf8')) } catch (e) { console.error(`  ${e.message}`); process.exit(1) }
const c = m.contributes || {}
if (m.manifestVersion !== 2) problems.push('manifestVersion debe ser 2')
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.id || '') || m.id.startsWith('orca-')) problems.push(`id no válido o reservado: ${m.id}`)
if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) problems.push(`version no es SemVer: ${m.version}`)
if (!/^>=\d+\.\d+\.\d+$/.test((m.engines || {}).orca || '')) problems.push('engines.orca debe ser >=x.y.z')
if (m.main && !fs.existsSync(path.join(dir, m.main))) problems.push(`main no existe: ${m.main}`)
for (const p of c.panels || []) if (!fs.existsSync(path.join(dir, p.entry))) problems.push(`panels.${p.id}: entry no existe: ${p.entry}`)
const ids = new Set((c.commands || []).map((x) => x.id))
for (const item of c.statusBarItems || []) if (item.command && !ids.has(item.command)) problems.push(`statusBarItems.${item.id}: comando ${item.command} no declarado`)
const kinds = new Set((m.capabilities || []).map((x) => x.kind))
if ((c.settings || []).length && !kinds.has('settings:own')) problems.push('settings sin la capacidad settings:own')
problems.forEach((p) => console.error(`  ${p}`))
process.exit(problems.length ? 1 : 0)
EOF
else ok "plugin de Orca sin comprobar (no hay node)"; fi

echo "== release.yml (la reparación a mano solo repone ejecutables: ni crea release ni publica en npm)"
RY=.github/workflows/release.yml; RYOK=1
ry() { [ "$1" = 0 ] || { RYOK=0; err "$RY: $2"; }; }
job() { awk -v j="  $1:" '$0 == j {f=1; next} f && /^  [a-z]+:$/ {exit} f' "$RY"; }
RYREL="$(job release)"; RYEXE="$(job exe)"
rc=0; grep -qF "if: github.event_name != 'workflow_dispatch'" <<<"$RYREL" || rc=1; ry "$rc" "el job release (publica) debe saltarse en workflow_dispatch"
rc=0; grep -qE 'needs:.*exe' <<<"$RYREL" && rc=1; ry "$rc" "la publicación no puede depender de los ejecutables"
rc=0; grep -qE 'id-token|npm publish|gh release (create|edit)|git (tag|push)' <<<"$RYEXE" && rc=1; ry "$rc" "el job exe no puede etiquetar, crear releases ni publicar"
rc=0; grep -q 'gh release upload "\$TAG" --clobber' <<<"$RYEXE" || rc=1; ry "$rc" "el job exe debe subir con gh release upload --clobber"
rc=0; grep -F 'inputs.tag' "$RY" | grep -qvE '^[[:space:]]*(TAG|ref):' && rc=1; ry "$rc" "inputs.tag solo puede ir en env o ref, nunca dentro de una orden"
if [ "$RYOK" = 1 ]; then ok "$RY"; fi

echo "== tamaño del núcleo (≤ 200 líneas)"
n="$(wc -l < core/AGENTS.md | tr -d ' ')"; [ "$n" -le 200 ] && ok "$n líneas" || err "core/AGENTS.md tiene $n líneas"

[ "$FAIL" -eq 0 ] && echo "TODO OK" || { echo "HAY FALLOS"; exit 1; }
