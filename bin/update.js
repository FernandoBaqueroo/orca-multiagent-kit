// omk update: pone al día todo lo que el kit instala, con un solo comando y sea cual sea la forma en
// que se instaló. El propio kit (npm o el ejecutable autónomo: bin/fetch.js), la fuente única de
// ~/.agents (una vez), todos los proyectos registrados (bin/projects.js: bloques de AGENTS.md y
// CLAUDE.md, ficheros que falten y apartados nuevos de ORCHESTRATION.md y STACK.md con bin/sync.js; solo
// los que el manifiesto project-changes.json dice que necesitan cambios), los hooks de reparto de
// Claude Code (bin/hooks.js) y el plugin de Orca. No hace commits ni push en los proyectos.
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { backupRel, makeBackup } = require('./backup');
const { fetchExecutable, fetchPackage, globalEntry, kitSource, newer } = require('./fetch');
const { applyHooks } = require('./hooks');
const { refreshPlugin } = require('./setup');
const projects = require('./projects');
const { syncFile } = require('./sync');
const { c, sym } = require('./ui');

// Ficheros de proyecto que se ponen al día con su plantilla, y qué hacer la primera vez (sin sello).
// ORCHESTRATION.md recibe todo lo que le falte: omk team y la skill orca cuentan con esos campos.
// STACK.md pide borrar lo que no aplique, así que la primera vez solo se sella: a partir de ahí
// recibe lo que la plantilla estrene.
const SYNCED = [
  { name: 'ORCHESTRATION.md', firstRun: 'add' },
  { name: 'STACK.md', firstRun: 'stamp' },
];
const { kitProject } = projects;
// Ficheros del kit que viven en el proyecto y se versionan (rules/60-git-workflow.md): un worktree
// nuevo solo los trae si están commiteados en su rama base.
const KIT_PROJECT_FILES = [
  'AGENTS.md', 'CLAUDE.md', 'STACK.md', 'ORCHESTRATION.md', 'orca.yaml', '.worktreeinclude',
  '.claude/settings.json', '.specify/extensions.yml', '.gitignore',
];

/**
 * Los ficheros del kit que el proyecto tiene sin commitear (cambiados o nuevos), según git. Fuera de
 * un repositorio git, o si git falla, ninguno: el aviso es una ayuda, no una comprobación.
 */
function uncommittedKitFiles(project) {
  const res = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...KIT_PROJECT_FILES], {
    cwd: project, encoding: 'utf8', windowsHide: true,
  });
  if (res.error || res.status !== 0) return [];
  return res.stdout.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3));
}

const out = (s = '') => process.stdout.write(s + '\n');
const ok = (s) => out(`  ${sym.ok} ${s}`);
const warn = (s) => out(`  ${sym.warn} ${s}`);
const fail = (s) => out(`  ${sym.fail} ${c.red(s)}`);
const todo = (s) => out(`      ${sym.todo} ${s}`);
const detail = (s) => out(`      ${sym.info} ${c.grey(s)}`);
const heading = (s) => { out(); out(`  ${c.lime('◆')} ${c.bold(s)}`); };

/** Separa las opciones de omk update de las que van a install.sh (--agents, --dry-run…). */
function parseOptions(args) {
  const own = { offline: false, force: false, yes: false, noProject: false, noPlugin: false, noHooks: false, dryRun: false, here: false, project: null };
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--offline') own.offline = true;
    else if (a === '--force') own.force = true;
    else if (a === '--yes' || a === '-y') own.yes = true;
    else if (a === '--no-project') own.noProject = true;
    else if (a === '--no-plugin') own.noPlugin = true;
    else if (a === '--no-hooks') own.noHooks = true;
    else if (a === '--here') own.here = true;
    else if (a === '--project') {
      i += 1;
      if (!args[i] || args[i].startsWith('-')) throw new Error('--project pide la ruta del proyecto: omk update --project <ruta>');
      own.project = args[i];
    } else { if (a === '--dry-run') own.dryRun = true; rest.push(a); }
  }
  if (own.project !== null && own.here) throw new Error('--here y --project no se combinan: o la carpeta actual o una ruta');
  if (own.noProject && (own.here || own.project !== null)) throw new Error('--no-project no se combina con --here ni con --project');
  return { ...own, rest };
}

/** Huella de los ficheros del kit del proyecto: ruta -> hash (null si no existe). Sirve para contar los que cambian. */
function kitFilesState(project) {
  const state = new Map();
  for (const rel of KIT_PROJECT_FILES) {
    try {
      state.set(rel, crypto.createHash('sha1').update(fs.readFileSync(path.join(project, rel))).digest('hex'));
    } catch {
      state.set(rel, null);
    }
  }
  return state;
}

/** Qué hay que hacer en un proyecto: según su sello y lo que declara el manifiesto entre su versión y la de este kit. */
function planProject(project, version, manifest) {
  const plan = { project, name: path.basename(project), state: 'none', seal: null, legacy: false, ai: false, changes: [] };
  let found = null;
  try {
    found = kitProject(project);
  } catch {
    // Un AGENTS.md ilegible: no se puede saber, no se toca.
  }
  if (!found) return { ...plan, state: 'missing' };
  plan.seal = projects.readSeal(project);
  // Sin sello (o sin manifiesto) el proyecto es de antes: recibe la actualización completa de siempre.
  if (!plan.seal || !manifest) return { ...plan, legacy: true, state: 'write' };
  plan.changes = projects.changesBetween(manifest, plan.seal, version);
  plan.ai = plan.changes.some((ch) => ch.ai);
  const mechanical = plan.changes.some((ch) => ch.op !== 'manual');
  plan.state = mechanical ? 'write' : plan.ai ? 'ai' : 'none';
  return plan;
}

/** Los proyectos que toca esta ejecución: `--project`, `--here` o todos los registrados más la carpeta actual. */
function resolveTargets({ opts, cwd, agentsHome }) {
  if (opts.noProject) return { list: [], here: null };
  if (opts.project !== null) return { list: [path.resolve(cwd, opts.project)], here: null, explicit: true };
  let here = null;
  try {
    here = kitProject(cwd);
  } catch {
    // Sin poder leer su AGENTS.md, la carpeta actual no cuenta.
  }
  if (opts.here) return { list: here ? [here] : [], here };
  const registry = projects.load(agentsHome);
  if (registry.corrupt) warn(`${path.join(agentsHome, 'projects.json')} no es válido (${registry.reason}): sigo sin lista de proyectos y, si lo reescribo, dejo copia.`);
  const list = registry.entries.map((entry) => entry.path);
  if (here && !list.some((p) => projects.keyOf(p) === projects.keyOf(here))) list.push(here);
  return { list, here };
}

/** Lo que se enseña de un proyecto en el plan y en el resumen. */
function describe(plan, { dryRun, files = null }) {
  if (plan.state === 'missing') return { mark: sym.fail, text: c.red('no encontrado') };
  if (plan.state === 'none') return { mark: sym.keep, text: 'nada que hacer' };
  const ai = plan.ai ? 'necesita IA: kit-init' : '';
  if (plan.state === 'ai') return { mark: sym.todo, text: ai };
  const what = plan.legacy ? 'sin sello del kit: actualización completa' : [...new Set(plan.changes.map((ch) => ch.file).filter(Boolean))].join(', ');
  const done = dryRun || files === null ? `se actualizaría${what ? ` (${what})` : ''}` : `actualizado (${files} ${files === 1 ? 'fichero' : 'ficheros'})`;
  return { mark: dryRun || files === null ? sym.dry : sym.ok, text: ai ? `${done} · ${ai}` : done };
}

/** Enseña la lista de proyectos con lo que haría (o hizo) en cada uno. */
function showProjects(title, plans, { dryRun, results = new Map() }) {
  heading(`${title} ${c.grey(`(${plans.length})`)}`);
  for (const plan of plans) {
    const { mark, text } = describe(plan, { dryRun, files: results.get(plan.project) ?? null });
    out(`  ${mark} ${c.bold(plan.name)}  ${text}  ${c.grey(plan.project)}`);
    if (plan.state === 'missing') todo(`omk projects remove "${plan.project}" (no se borra del registro solo)`);
    else if (plan.state !== 'none') for (const ch of plan.changes) detail(`v${ch.version} · ${ch.op}${ch.file ? ` ${ch.file}` : ''}${ch.ai ? ' (necesita IA)' : ''}${ch.note ? `: ${ch.note}` : ''}`);
  }
}

/** Deja al día con su plantilla los ficheros de `SYNCED` que existan. Devuelve si todo fue bien. */
function syncProject({ kit, project, agentsHome, dryRun, files = SYNCED, bk = makeBackup(agentsHome) }) {
  heading(`Plantillas del proyecto ${c.grey(path.basename(project))}`);
  const { stamp, backup } = bk;
  let good = true;
  for (const { name, firstRun } of files) {
    const file = path.join(project, name);
    if (!fs.existsSync(file)) continue;
    let added;
    let changed;
    try {
      ({ added, changed } = syncFile(path.join(kit, 'templates', name), file, { dryRun, backup, firstRun }));
    } catch (e) {
      fail(`${name}: no se pudo poner al día (${e.message})`);
      good = false;
      continue;
    }
    if (added.length === 0) {
      ok(`${name} ya tiene todos los apartados de la plantilla`);
      // Solo cambió el sello: la primera vez, o la plantilla estrena algo que este fichero ya tenía.
      if (changed) detail(`${dryRun ? 'Se anotaría' : 'Anotado'} al final qué apartados de la plantilla conoce: lo que borres no volverá.`);
      continue;
    }
    const count = `${added.length} ${added.length === 1 ? 'apartado nuevo' : 'apartados nuevos'}`;
    if (dryRun) warn(`${name}: se añadirían ${count}`);
    else ok(`${name}: ${count} ${c.grey('(lo que ya tenías no se toca)')}`);
    for (const item of added) out(`      ${sym.add} ${item}`);
    if (dryRun) continue;
    todo('Llevan el valor de la plantilla: revísalos, o pide al agente «inicializa el proyecto» para que los rellene.');
    detail(`Copia anterior: omk restore ${stamp}`);
  }
  return good;
}

// Lo que dice «omk update» mientras trae la versión nueva.
const say = {
  current: (version, note) => out(`  ${sym.ok} Ya tienes la última versión (${version})${note ? ` (${note})` : ''}. Reaplicando la instalación…`),
  updating: (version, latest) => out(`  ${c.lime('›')} Actualizando ${c.grey(version)} → ${c.lime(latest)}`),
};

/**
 * Trae la versión nueva del kit según cómo se instaló. Devuelve la orden con la que sigue el omk
 * nuevo (`[programa, ...argumentos]`), o `null` si esta copia ya es la última y sigue ella.
 */
async function fetchKit({ kit, version, standalone, force }) {
  const source = kitSource(kit, standalone);
  if (source === 'exe') {
    out(`  ${c.lime('›')} Buscando la última versión del ejecutable…`);
    const latest = await fetchExecutable({ version, target: process.execPath, force });
    if (latest === null) { say.current(version, ''); return null; }
    say.updating(version, latest);
    detail('Descargado y comprobado con su SHA-256. Sigue el ejecutable nuevo.');
    return [process.execPath];
  }
  if (source === 'npm') {
    if (!fetchPackage(version, force, say)) return null;
    // El omk recién instalado, por su ruta y con este mismo Node; si no se encuentra, el del PATH.
    const entry = globalEntry();
    return entry ? [process.execPath, entry] : ['omk'];
  }
  out(`  ${sym.info} Esta copia del kit (${kit}) no viene de npm ni es el ejecutable: se actualiza como la obtuviste`);
  detail('(git pull, o el zip de la última release). Reaplicando ahora esta versión…');
  return null;
}

/**
 * Pone al día un proyecto: lo que dicen sus cambios declarados (o todo, si es de antes del sello).
 * Nunca hace commit ni push. Devuelve `{ good, files }` (los ficheros del kit que han cambiado).
 */
async function applyProject(plan, { kit, version, opts, installer, agentsHome }) {
  const ops = plan.legacy ? new Set(['block', 'create', 'sync', 'hooks']) : new Set(plan.changes.map((ch) => ch.op));
  const synced = plan.legacy ? SYNCED : SYNCED.filter(({ name }) => plan.changes.some((ch) => ch.op === 'sync' && ch.file === name));
  const bk = makeBackup(agentsHome);
  const before = kitFilesState(plan.project);
  let good = true;
  if (ops.has('block') || ops.has('create')) {
    // Con un cambio que necesita IA el sello no avanza: se sigue avisando hasta que kit-init lo ponga al día.
    if (plan.ai && plan.seal) process.env.OMK_PROJECT_SEAL = plan.seal;
    let code;
    try {
      code = await installer(['--project-only', plan.project, ...opts.rest]);
    } finally {
      delete process.env.OMK_PROJECT_SEAL;
    }
    if (code !== 0) return { good: false, files: 0 };
  }
  if (synced.length) good = syncProject({ kit, project: plan.project, agentsHome, dryRun: opts.dryRun, files: synced, bk }) && good;
  if (ops.has('hooks')) good = applyHooks({ kit, agentsHome, project: plan.project, global: false, dryRun: opts.dryRun, skip: opts.noHooks }) && good;
  if (!opts.dryRun && good && !plan.ai) projects.setSeal(plan.project, version, { backup: bk.backup });
  const after = kitFilesState(plan.project);
  return { good, files: [...after].filter(([rel, hash]) => before.get(rel) !== hash).length };
}

/** «N proyectos no necesitan nada, M sí» (y los que no se encuentran). */
function countLine(plans) {
  const count = (state) => plans.filter((p) => p.state === state).length;
  const none = count('none');
  const yes = count('write') + count('ai');
  const missing = count('missing');
  const text = `${none} ${none === 1 ? 'proyecto no necesita' : 'proyectos no necesitan'} nada, ${yes} sí${missing ? `, ${missing} no encontrado${missing === 1 ? '' : 's'}` : ''}`;
  out();
  out(`  ${sym.info} ${c.bold(text)}`);
}

/** omk update. Devuelve el código de salida. */
async function update({ kit, version, args, installer, standalone, agentsHome, cwd = process.cwd() }) {
  const opts = parseOptions(args);
  if (!opts.offline) {
    const next = await fetchKit({ kit, version, standalone, force: opts.force });
    if (next) {
      // El resto lo hace el omk recién instalado: es el que trae las plantillas y el plugin nuevos.
      const [program, ...prefix] = next;
      const forwarded = args.filter((a) => a !== '--force');
      const run = spawnSync(program, [...prefix, 'update', '--offline', ...forwarded], {
        stdio: 'inherit', shell: program === 'omk' && process.platform === 'win32',
      });
      if (run.error) throw new Error(`no pude seguir con el omk nuevo (${run.error.message}). Repite: omk update --offline`);
      return run.status === null ? 1 : run.status;
    }
  }

  const manifest = projects.loadManifest(kit);
  const targets = resolveTargets({ opts, cwd, agentsHome });
  const plans = targets.list.map((project) => planProject(project, version, manifest));
  if (opts.project !== null && plans[0].state === 'missing') {
    fail(`${plans[0].project} no existe o no es un proyecto preparado con el kit: no toco nada`);
    return 1;
  }
  const writes = plans.filter((plan) => plan.state === 'write');
  let good = true;
  let go = true;
  if (plans.length > 1 || (opts.dryRun && plans.length > 0)) {
    showProjects('Proyectos', plans, { dryRun: opts.dryRun });
    if (!manifest) detail('Sin project-changes.json: todos los proyectos reciben la actualización completa.');
  }
  // Varios proyectos: se enseña el plan y se pide el «sí» (--yes lo da de antemano) antes de escribir en ellos.
  if (!opts.dryRun && plans.length > 1 && writes.length > 0 && !opts.yes) {
    if (process.stdin.isTTY) {
      go = await require('./setup').ask(`  ${sym.todo} ¿Actualizo ${writes.length === 1 ? 'el proyecto' : `los ${writes.length} proyectos`} que lo necesitan? [s/N] `, { timeoutMs: 5 * 60 * 1000 });
      if (!go) detail('No toco los proyectos. Cuando quieras: omk update (con --yes si no hay terminal).');
    } else {
      go = false;
      good = false;
      warn('Varios proyectos y sin terminal interactivo para dar el «sí»: solo pongo al día lo global. Repite con --yes.');
    }
  }

  const code = await installer(opts.rest);
  if (code !== 0) return code;

  if (!opts.dryRun && targets.here) projects.register(agentsHome, targets.here, planProject(targets.here, version, manifest).seal || '');
  const results = new Map();
  const done = [];
  for (const plan of go ? plans : []) {
    if (plan.state === 'write') {
      try {
        const result = await applyProject(plan, { kit, version, opts, installer, agentsHome });
        good = result.good && good;
        results.set(plan.project, result.files);
        if (result.good) done.push(plan);
      } catch (e) {
        fail(`${plan.name}: no se pudo poner al día (${e.message})`);
        good = false;
        continue;
      }
    }
    if (!opts.dryRun && (plan.state === 'none' || plan.state === 'write')) {
      try {
        projects.setVersion(agentsHome, plan.project, plan.ai ? plan.seal || '' : version);
      } catch (e) {
        warn(`${plan.name}: no pude anotar su versión en el registro (${e.message})`);
      }
    }
  }
  if (plans.length === 0 && !opts.noProject) {
    heading('Proyecto');
    detail(`${cwd} no es un proyecto preparado con el kit: no hay nada que poner al día aquí.`);
    detail('Para prepararlo: omk init, o «inicializa el proyecto» en el agente.');
  }
  if (go && !opts.dryRun && plans.length > 0) showProjects('Resumen', plans, { dryRun: false, results });
  if (go && plans.length > 0) countLine(plans);

  const omkBinary = standalone ? require('./setup').installedOmk() : null;
  good = applyHooks({ kit, agentsHome, project: null, dryRun: opts.dryRun, skip: opts.noHooks, omkBinary }) && good;
  // Un valor de consumo que ya fijaste (p. ej. 3 workers) solo cambia si lo aceptas en una terminal; --yes no lo aplica.
  for (const project of done.length ? done.map((plan) => plan.project) : [null]) {
    good = (await require('./budget').propose({ agentsHome, project, yes: opts.yes, dryRun: opts.dryRun })) && good;
  }
  if (!opts.noPlugin) good = (await refreshPlugin({ kit, yes: opts.yes, dryRun: opts.dryRun })) && good;

  for (const plan of opts.dryRun ? [] : done) {
    const pending = uncommittedKitFiles(plan.project);
    if (!pending.length) continue;
    heading(`Ficheros del kit sin commitear ${c.grey(plan.name)}`);
    for (const file of pending) out(`      ${sym.add} ${file}`);
    todo('Commitéalos y llévalos a la rama base (main, develop…): un worktree nuevo solo trae lo commiteado.');
  }

  out();
  if (opts.dryRun) out(`  ${c.amber('Simulación:')} no se ha escrito nada.`);
  else if (good) out(`  ${sym.ok} ${c.bold(`Kit al día (v${version})`)}`);
  else out(`  ${sym.fail} ${c.bold(c.red('La actualización ha terminado con fallos'))} ${c.grey('(arriba, con ✗)')}`);
  out();
  return good ? 0 : 1;
}

module.exports = { update, parseOptions, planProject, newer, kitProject, backupRel };
