// omk update: pone al día todo lo que el kit instala, con un solo comando y sea cual sea la forma en
// que se instaló. El propio kit (npm o el ejecutable autónomo: bin/fetch.js), la fuente única de
// ~/.agents (una vez), todos los proyectos registrados (bin/projects.js: bloques de AGENTS.md y
// CLAUDE.md, ficheros que falten y apartados nuevos de ORCHESTRATION.md y STACK.md con bin/sync.js; solo
// los que el manifiesto project-changes.json dice que necesitan cambios), los hooks de reparto de
// Claude Code (bin/hooks.js) y el plugin de Orca. No hace commits ni push en los proyectos.
'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { backupRel, makeBackup } = require('./backup');
const { fetchExecutable, fetchPackage, globalEntry, kitSource, newer } = require('./fetch');
const { applyHooks } = require('./hooks');
const { refreshPlugin } = require('./setup');
const projects = require('./projects');
const { syncFile } = require('./sync');
const { c, sym } = require('./ui');

const { kitProject, show, quote } = projects;
// Ficheros de proyecto que se ponen al día con su plantilla, y qué hacer la primera vez (sin sello).
// ORCHESTRATION.md recibe todo lo que le falte: omk team y la skill orca cuentan con esos campos.
// STACK.md pide borrar lo que no aplique, así que la primera vez solo se sella: a partir de ahí
// recibe lo que la plantilla estrene.
const SYNCED = [
  { name: 'ORCHESTRATION.md', firstRun: 'add' },
  { name: 'STACK.md', firstRun: 'stamp' },
];
// Ficheros del kit que viven en el proyecto y se versionan (rules/60-git-workflow.md): un worktree
// nuevo solo los trae si están commiteados en su rama base.
const KIT_PROJECT_FILES = [
  'AGENTS.md', 'CLAUDE.md', 'STACK.md', 'ORCHESTRATION.md', 'orca.yaml', '.worktreeinclude',
  '.claude/settings.json', '.specify/extensions.yml', '.gitignore',
];

/**
 * git por su ruta absoluta, buscado en el PATH sin mirar la carpeta actual, la del proyecto ni las
 * entradas relativas: en Windows un git.exe del proyecto se ejecutaría antes que el del sistema.
 */
function findGit(project) {
  const names = process.platform === 'win32' ? ['git.exe'] : ['git'];
  // La forma canónica: en Windows una carpeta tiene nombre largo y corto (FERNAN~1) y un enlace lleva a otro sitio.
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const same = (p) => (process.platform === 'win32' ? real(p).toLowerCase() : real(p));
  const within = (dir, base) => {
    const rel = path.relative(same(base), same(dir));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) continue;
    const dir = path.resolve(entry);
    if (within(dir, project) || within(dir, process.cwd())) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (!fs.statSync(file).isFile()) continue;
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // No está en esta carpeta del PATH.
      }
    }
  }
  return null;
}

/**
 * Los argumentos `-c` que anulan TODOS los filtros que conoce la configuración de git (la del repositorio, la
 * global y la del sistema): un atributo `filter=` puede venir de .gitattributes, de <gitdir>/info/attributes
 * (también cuando .git es un fichero, como en un worktree) o de un atributo de otro sitio, y ejecuta la orden
 * que dice la configuración. Sin esa orden no hay nada que ejecutar. null si no se puede saber (git falla o un
 * nombre no es seguro).
 */
function filterOverrides(git, project) {
  const res = spawnSync(git, ['--no-optional-locks', 'config', '--name-only', '--get-regexp', '^filter\\.'], {
    cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (res.error) return null;
  if (res.status === 1) return [];
  if (res.status !== 0) return null;
  const names = new Set();
  for (const key of res.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
    const found = key.match(/^filter\.(.+)\.[^.]+$/);
    if (!found || !/^[A-Za-z0-9_.-]{1,64}$/.test(found[1])) return null;
    names.add(found[1]);
  }
  const args = [];
  for (const name of names) {
    for (const key of ['clean', 'smudge', 'process']) args.push('-c', `filter.${name}.${key}=`);
    args.push('-c', `filter.${name}.required=false`);
  }
  return args;
}

/**
 * Los ficheros del kit que el proyecto tiene sin commitear (cambiados o nuevos), según git. Solo se llama
 * para la carpeta actual, nunca para los demás proyectos registrados: git ejecuta lo que dice la
 * configuración del repositorio (core.fsmonitor, filtros). Aun así, va por su ruta absoluta, sin
 * fsmonitor y con los filtros anulados. Fuera de un repositorio git, o si git falla, ninguno: el aviso es
 * una ayuda, no una comprobación.
 */
function uncommittedKitFiles(project) {
  const git = findGit(project);
  if (git === null) return [];
  const overrides = filterOverrides(git, project);
  if (overrides === null) return [];
  const args = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=', ...overrides,
    'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--', ...KIT_PROJECT_FILES];
  const res = spawnSync(git, args, {
    cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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
    const file = path.join(project, rel);
    let text = null;
    try {
      text = projects.readSmall(file);
    } catch {
      // Ilegible: se mira por su tamaño y su fecha.
    }
    if (text !== null) { state.set(rel, crypto.createHash('sha1').update(text).digest('hex')); continue; }
    try {
      const st = fs.lstatSync(file);
      state.set(rel, `${st.size}:${st.mtimeMs}`);
    } catch {
      state.set(rel, null);
    }
  }
  return state;
}

/** Qué hay que hacer en un proyecto: según su sello y lo que declara el manifiesto entre su versión y la de este kit. */
function planProject(project, version, manifest) {
  const plan = { project, name: path.basename(project), state: 'none', seal: null, legacy: false, ai: false, changes: [], notes: [], reason: '' };
  let found = null;
  try {
    found = kitProject(project);
  } catch {
    // Un AGENTS.md ilegible: no se puede saber, no se toca.
  }
  if (!found) return { ...plan, state: 'missing' };
  const info = projects.readSealInfo(project);
  plan.seal = info.version;
  if (info.problem === 'varios') plan.notes.push(`tiene ${info.count} sellos omk:project: se deja uno`);
  if (info.problem === 'inválido') plan.notes.push('su sello omk:project no es una versión x.y.z válida: se vuelve a sellar');
  // Un sello de una versión posterior a este kit: no se sabe qué necesita; se avisa y no se toca.
  if (plan.seal && newer(plan.seal, version)) return { ...plan, state: 'newer' };
  // Sin sello (o sin manifiesto) el proyecto es de antes: recibe la actualización completa de siempre.
  if (!plan.seal || !manifest) {
    plan.legacy = true;
    plan.state = 'write';
  } else {
    plan.changes = projects.changesBetween(manifest, plan.seal, version);
    plan.ai = plan.changes.some((ch) => ch.ai);
    const mechanical = plan.changes.some((ch) => ch.op !== 'manual');
    plan.state = mechanical ? 'write' : plan.ai ? 'ai' : 'none';
  }
  if (plan.state === 'write') {
    const link = projects.linkProblem(project);
    if (link) return { ...plan, state: 'blocked', reason: `parado: enlace (${link})` };
  }
  return plan;
}

/** Los proyectos que toca esta ejecución: `--project`, `--here` o todos los registrados más la carpeta actual. */
function resolveTargets({ opts, cwd, agentsHome }) {
  if (opts.noProject) return { list: [], here: null };
  if (opts.project !== null) {
    const explicit = path.resolve(cwd, opts.project);
    const problem = projects.pathProblem(explicit);
    if (problem) throw new Error(`--project ${show(opts.project)}: ${problem}`);
    return { list: [explicit], here: null };
  }
  let here = null;
  try {
    here = kitProject(cwd);
  } catch {
    // Sin poder leer su AGENTS.md, la carpeta actual no cuenta.
  }
  if (here && projects.pathProblem(path.resolve(here))) here = null;
  if (opts.here) return { list: here ? [here] : [], here };
  const registry = projects.load(agentsHome);
  projects.report(agentsHome, registry);
  const byKey = new Map();
  for (const entry of registry.entries) if (!byKey.has(projects.keyOf(entry.path))) byKey.set(projects.keyOf(entry.path), entry.path);
  if (here && !byKey.has(projects.keyOf(here))) byKey.set(projects.keyOf(here), here);
  return { list: [...byKey.values()], here };
}

/** Lo que se enseña de un proyecto en el plan y en el resumen. `result` es lo que pasó al ponerlo al día, si se hizo. */
function describe(plan, { dryRun, result = null }) {
  if (plan.state === 'missing') return { mark: sym.fail, text: c.red('no encontrado') };
  if (plan.state === 'none') return { mark: sym.keep, text: 'nada que hacer' };
  if (plan.state === 'newer') return { mark: sym.warn, text: `sello más nuevo que el kit (v${plan.seal}): actualiza el kit antes de tocar este proyecto` };
  if (plan.state === 'blocked') return { mark: sym.fail, text: c.red(show(plan.reason)) };
  const ai = plan.ai ? 'necesita IA: kit-init' : '';
  if (plan.state === 'ai') return { mark: sym.todo, text: ai };
  if (result && !result.good) return { mark: sym.fail, text: c.red(`no se pudo poner al día: ${show(result.reason)}`) };
  const what = plan.legacy ? 'sin sello del kit: actualización completa' : [...new Set(plan.changes.map((ch) => ch.file).filter(Boolean))].map(show).join(', ');
  const done = dryRun || result === null ? `se actualizaría${what ? ` (${what})` : ''}` : `actualizado (${result.files} ${result.files === 1 ? 'fichero' : 'ficheros'})`;
  return { mark: dryRun || result === null ? sym.dry : sym.ok, text: ai ? `${done} · ${ai}` : done };
}

/** Enseña la lista de proyectos con lo que haría (o hizo) en cada uno. */
function showProjects(title, plans, { dryRun, results = new Map() }) {
  heading(`${title} ${c.grey(`(${plans.length})`)}`);
  for (const plan of plans) {
    const { mark, text } = describe(plan, { dryRun, result: results.get(plan.project) ?? null });
    out(`  ${mark} ${c.bold(show(plan.name))}  ${text}  ${c.grey(show(plan.project))}`);
    for (const note of plan.notes) detail(note);
    if (plan.state === 'missing') todo(`omk projects remove ${quote(plan.project)} (no se borra del registro solo)`);
    else if (plan.state === 'write' || plan.state === 'ai') for (const ch of plan.changes) detail(`v${ch.version} · ${ch.op}${ch.file ? ` ${show(ch.file)}` : ''}${ch.ai ? ' (necesita IA)' : ''}${ch.note ? `: ${show(ch.note)}` : ''}`);
  }
}

/** Deja al día con su plantilla los ficheros de `SYNCED` que existan. Devuelve si todo fue bien. */
function syncProject({ kit, project, agentsHome, dryRun, files = SYNCED, bk = makeBackup(agentsHome) }) {
  heading(`Plantillas del proyecto ${c.grey(show(path.basename(project)))}`);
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
    // El omk recién instalado, por su ruta y con este mismo Node. Sin su ruta no se sigue: buscar «omk» en el PATH obligaría a usar un shell.
    const entry = globalEntry();
    if (!entry) throw new Error('no encuentro el omk recién instalado (npm root -g). Repite: omk update --offline');
    return [process.execPath, entry];
  }
  out(`  ${sym.info} Esta copia del kit (${kit}) no viene de npm ni es el ejecutable: se actualiza como la obtuviste`);
  detail('(git pull, o el zip de la última release). Reaplicando ahora esta versión…');
  return null;
}

/**
 * Pone al día un proyecto: lo que dicen sus cambios declarados (o todo, si es de antes del sello).
 * Nunca hace commit ni push, y se niega si algo que el instalador escribe es un enlace o sale del
 * proyecto. Devuelve `{ good, files, reason }` (los ficheros del kit que han cambiado y, si falló, por qué).
 */
async function applyProject(plan, { kit, version, opts, installer, agentsHome }) {
  const link = projects.linkProblem(plan.project);
  if (link) return { good: false, files: 0, reason: `parado: enlace (${link})` };
  const ops = plan.legacy ? new Set(['block', 'create', 'sync', 'hooks']) : new Set(plan.changes.map((ch) => ch.op));
  const synced = plan.legacy ? SYNCED : SYNCED.filter(({ name }) => plan.changes.some((ch) => ch.op === 'sync' && ch.file === name));
  const bk = makeBackup(agentsHome);
  const before = kitFilesState(plan.project);
  const failures = [];
  if (ops.has('block') || ops.has('create')) {
    // Con un cambio que necesita IA el sello no avanza: se sigue avisando hasta que kit-init lo ponga al día.
    if (plan.ai && plan.seal) process.env.OMK_PROJECT_SEAL = plan.seal;
    let code;
    try {
      code = await installer(['--project-only', plan.project, ...opts.rest]);
    } finally {
      delete process.env.OMK_PROJECT_SEAL;
    }
    if (code !== 0) return { good: false, files: 0, reason: `install.sh terminó con error (código ${code})` };
  }
  if (synced.length && !syncProject({ kit, project: plan.project, agentsHome, dryRun: opts.dryRun, files: synced, bk })) failures.push('una plantilla no se pudo poner al día');
  if (ops.has('hooks') && !applyHooks({ kit, agentsHome, project: plan.project, global: false, dryRun: opts.dryRun, skip: opts.noHooks })) failures.push('los hooks de reparto fallaron');
  if (!opts.dryRun && failures.length === 0 && !plan.ai) projects.setSeal(plan.project, version, { backup: bk.backup });
  const after = kitFilesState(plan.project);
  return { good: failures.length === 0, files: [...after].filter(([rel, hash]) => before.get(rel) !== hash).length, reason: failures.join('; ') };
}

/** «N proyectos no necesitan nada, M sí» (y los que no se encuentran, están parados o fallaron). */
function countLine(plans, results) {
  const failed = (plan) => plan.state === 'blocked' || (results.get(plan.project) && !results.get(plan.project).good);
  const none = plans.filter((p) => p.state === 'none').length;
  const bad = plans.filter(failed).length;
  const yes = plans.filter((p) => (p.state === 'write' || p.state === 'ai') && !failed(p)).length;
  const missing = plans.filter((p) => p.state === 'missing').length;
  const newerSeal = plans.filter((p) => p.state === 'newer').length;
  const extra = [
    missing ? `${missing} no encontrado${missing === 1 ? '' : 's'}` : '',
    newerSeal ? `${newerSeal} con sello más nuevo que el kit` : '',
    bad ? `${bad} con fallos` : '',
  ].filter(Boolean);
  out();
  out(`  ${sym.info} ${c.bold(`${none} ${none === 1 ? 'proyecto no necesita' : 'proyectos no necesitan'} nada, ${yes} sí${extra.length ? `, ${extra.join(', ')}` : ''}`)}`);
}

/**
 * Sigue con el omk recién instalado, sin shell y por su ruta absoluta, desde ~/.agents (o la carpeta de
 * usuario): nunca desde el proyecto, donde un ejecutable o un módulo suyo podría adelantarse. La carpeta
 * actual le llega en OMK_UPDATE_CWD, y un `--project` relativo se resuelve antes de cambiar de carpeta.
 * Devuelve el código de salida.
 */
function relaunch(next, args, { cwd, agentsHome }) {
  const [program, ...prefix] = next;
  if (!program || !path.isAbsolute(program)) throw new Error('no encuentro el omk recién instalado. Repite: omk update --offline');
  const forwarded = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--force') continue;
    if (args[i] === '--project' && i + 1 < args.length) { forwarded.push('--project', path.resolve(cwd, args[i + 1])); i += 1; continue; }
    forwarded.push(args[i]);
  }
  const home = fs.existsSync(agentsHome) ? agentsHome : os.homedir();
  const run = spawnSync(program, [...prefix, 'update', '--offline', ...forwarded], {
    stdio: 'inherit', cwd: home, env: { ...process.env, OMK_UPDATE_CWD: cwd }, windowsHide: true,
  });
  if (run.error) throw new Error(`no pude seguir con el omk nuevo (${run.error.message}). Repite: omk update --offline`);
  return run.status === null ? 1 : run.status;
}

/** La carpeta desde la que se lanzó omk update: la que le pasó el omk anterior al relanzarse, o la actual. */
function launchDir(offline) {
  const given = process.env.OMK_UPDATE_CWD;
  if (offline && given && path.isAbsolute(given) && fs.existsSync(given)) return given;
  return process.cwd();
}

/** omk update. Devuelve el código de salida. */
async function update({ kit, version, args, installer, standalone, agentsHome, cwd = null }) {
  const opts = parseOptions(args);
  const here = cwd || launchDir(opts.offline);
  if (!opts.offline) {
    const next = await fetchKit({ kit, version, standalone, force: opts.force });
    if (next) return relaunch(next, args, { cwd: here, agentsHome });
  }

  const manifest = projects.loadManifest(kit);
  const targets = resolveTargets({ opts, cwd: here, agentsHome });
  const plans = targets.list.map((project) => planProject(project, version, manifest));
  if (opts.project !== null && plans[0].state === 'missing') {
    fail(`${show(plans[0].project)} no existe o no es un proyecto preparado con el kit: no toco nada`);
    return 1;
  }
  const writes = plans.filter((plan) => plan.state === 'write');
  let good = true;
  let go = true;
  // Sin --here ni --project, la lista sale del registro: el «sí» se pide siempre que el objetivo no sea solo la carpeta
  // actual (--yes lo da de antemano), aunque haya un único proyecto registrado.
  const onlyHere = plans.length === 1 && targets.here !== null && projects.keyOf(plans[0].project) === projects.keyOf(targets.here);
  const fromRegistry = !opts.here && opts.project === null && !opts.noProject;
  const mustAsk = !opts.dryRun && fromRegistry && !onlyHere && writes.length > 0 && !opts.yes;
  // El plan se enseña antes de preguntar, con uno o con varios proyectos.
  if (plans.length > 1 || mustAsk || (opts.dryRun && plans.length > 0)) {
    showProjects('Proyectos', plans, { dryRun: opts.dryRun });
    if (!manifest) detail('Sin project-changes.json: todos los proyectos reciben la actualización completa.');
  }
  if (mustAsk) {
    if (process.stdin.isTTY) {
      go = await require('./setup').ask(`  ${sym.todo} ¿Actualizo ${writes.length === 1 ? 'el proyecto' : `los ${writes.length} proyectos`} que lo necesitan? [s/N] `, { timeoutMs: 5 * 60 * 1000 });
      if (!go) detail('No toco los proyectos. Cuando quieras: omk update (con --yes si no hay terminal).');
    } else {
      go = false;
      good = false;
      warn('Proyectos registrados y sin terminal interactivo para dar el «sí»: solo pongo al día lo global. Repite con --yes.');
    }
  }

  const code = await installer(opts.rest);
  if (code !== 0) return code;

  if (!opts.dryRun && targets.here) projects.register(agentsHome, targets.here, projects.readSeal(targets.here) || '');
  const results = new Map();
  const done = [];
  for (const plan of go ? plans : []) {
    if (plan.state === 'blocked') { good = false; continue; }
    let healthy = plan.state !== 'newer' && plan.state !== 'missing';
    if (plan.state === 'write') {
      try {
        const result = await applyProject(plan, { kit, version, opts, installer, agentsHome });
        results.set(plan.project, result);
        healthy = result.good;
        if (result.good) done.push(plan);
      } catch (e) {
        results.set(plan.project, { good: false, files: 0, reason: e.message });
        healthy = false;
      }
      good = healthy && good;
    }
    // La versión aplicada solo se anota de lo que quedó bien: un fallo no la adelanta.
    if (!opts.dryRun && healthy && (plan.state === 'none' || plan.state === 'write')) {
      try {
        projects.setVersion(agentsHome, plan.project, plan.ai ? plan.seal || '' : version);
      } catch (e) {
        warn(`${show(plan.name)}: no pude anotar su versión en el registro (${show(e.message)})`);
      }
    }
  }
  if (plans.length === 0 && !opts.noProject) {
    heading('Proyecto');
    detail(`${show(here)} no es un proyecto preparado con el kit: no hay nada que poner al día aquí.`);
    detail('Para prepararlo: omk init, o «inicializa el proyecto» en el agente.');
  }
  if (go && !opts.dryRun && plans.length > 0) showProjects('Resumen', plans, { dryRun: false, results });
  if (go && plans.length > 0) countLine(plans, results);

  const omkBinary = standalone ? require('./setup').installedOmk() : null;
  good = applyHooks({ kit, agentsHome, project: null, dryRun: opts.dryRun, skip: opts.noHooks, omkBinary }) && good;
  // Un valor de consumo que ya fijaste (p. ej. 3 workers) solo cambia si lo aceptas en una terminal; --yes no lo aplica.
  // Una sola vez: con el ORCHESTRATION.md de la carpeta actual si se ha puesto al día, y si no, solo lo global.
  const budgetProject = done.find((plan) => targets.here && projects.keyOf(plan.project) === projects.keyOf(targets.here));
  good = (await require('./budget').propose({ agentsHome, project: budgetProject ? budgetProject.project : null, yes: opts.yes, dryRun: opts.dryRun })) && good;
  if (!opts.noPlugin) good = (await refreshPlugin({ kit, yes: opts.yes, dryRun: opts.dryRun })) && good;
  // Solo informa (lectura de `orca bot list`); no cuenta para el resultado de la actualización.
  if (!opts.noPlugin) require('./setup').showOffice();

  // El aviso de ficheros sin commitear usa git, y git ejecuta lo que dice la configuración del repositorio: solo la carpeta actual.
  const current = opts.dryRun ? null : done.find((plan) => targets.here && projects.keyOf(plan.project) === projects.keyOf(targets.here));
  const pending = current ? uncommittedKitFiles(current.project) : [];
  if (pending.length) {
    heading(`Ficheros del kit sin commitear ${c.grey(show(current.name))}`);
    for (const file of pending) out(`      ${sym.add} ${show(file)}`);
    todo('Commitéalos y llévalos a la rama base (main, develop…): un worktree nuevo solo trae lo commiteado.');
  }
  if (!opts.dryRun && done.some((plan) => !targets.here || projects.keyOf(plan.project) !== projects.keyOf(targets.here))) {
    detail('Los demás proyectos no se commitean ni se comprueban con git desde aquí: revisa sus cambios con git y confírmalos en cada uno (o con la skill kit-update).');
  }

  out();
  if (opts.dryRun) out(`  ${c.amber('Simulación:')} no se ha escrito nada.`);
  else if (good) out(`  ${sym.ok} ${c.bold(`Kit al día (v${version})`)}`);
  else out(`  ${sym.fail} ${c.bold(c.red('La actualización ha terminado con fallos'))} ${c.grey('(arriba, con ✗)')}`);
  out();
  return good ? 0 : 1;
}

module.exports = { update, parseOptions, planProject, relaunch, uncommittedKitFiles, newer, kitProject, backupRel };
