// omk projects: el registro de los proyectos preparados con el kit (~/.agents/projects.json), el sello
// de versión que el kit deja en el AGENTS.md de cada proyecto y el manifiesto project-changes.json que
// dice qué versiones exigen tocar los proyectos. Lo usan «omk update» (pone al día todos los proyectos
// registrados) y «omk init». El registro solo guarda ruta, nombre, versión aplicada y rama preferida.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { newer } = require('./fetch');
const { c, sym } = require('./ui');

const REGISTRY = 'projects.json';
const MANIFEST = 'project-changes.json';
const PROJECT_BLOCK = /<!-- AGENTS:BEGIN project/;
const BLOCK = /<!-- AGENTS:BEGIN project[^\n]*-->[\s\S]*?<!-- AGENTS:END -->/;
const SEAL = /<!-- omk:project v(\d+\.\d+\.\d+) -->/;
const SEMVER = /^\d+\.\d+\.\d+$/;
// Operaciones que puede declarar el manifiesto: block y create las hace el instalador del proyecto,
// sync pone al día una plantilla (ORCHESTRATION.md, STACK.md), hooks los de .claude/settings.json y
// manual lo que no se hace solo.
const OPS = ['block', 'create', 'sync', 'hooks', 'manual'];
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_DEPTH = 8;
const DEFAULT_DEPTH = 3;

const out = (s = '') => process.stdout.write(s + '\n');
const caseless = process.platform === 'win32';

/** La ruta absoluta y canónica (sin enlaces ni nombres cortos de Windows): así una carpeta no se registra dos veces. Si no existe, la de su carpeta madre más su nombre. */
function canonical(dir) {
  const full = path.resolve(dir);
  for (const [base, tail] of [[full, ''], [path.dirname(full), path.basename(full)]]) {
    try {
      return path.join(fs.realpathSync.native(base), tail);
    } catch {
      // Sin esa ruta: se prueba con su carpeta madre.
    }
  }
  return full;
}
const keyOf = (p) => (caseless ? canonical(p).toLowerCase() : canonical(p));

/** La carpeta, si es un proyecto preparado con el kit: tiene ORCHESTRATION.md o el bloque del kit en AGENTS.md. */
function kitProject(dir) {
  if (fs.existsSync(path.join(dir, 'ORCHESTRATION.md'))) return dir;
  try {
    return PROJECT_BLOCK.test(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')) ? dir : null;
  } catch (e) {
    // Sin AGENTS.md no es un proyecto del kit; cualquier otro fallo de lectura sí se cuenta.
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// ------------------------------------------------------------------------------------- sello

/** La versión del kit con la que se puso al día el proyecto (el sello del bloque de AGENTS.md), o null. */
function readSeal(project) {
  try {
    const block = BLOCK.exec(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'));
    const seal = block ? SEAL.exec(block[0]) : null;
    return seal ? seal[1] : null;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return null;
    throw e;
  }
}

/**
 * Deja el sello `version` en el bloque del kit de AGENTS.md, justo tras su cabecera. No escribe si ya
 * está igual ni si el fichero no tiene el bloque ni es un fichero normal. Antes de escribir llama a
 * `backup(file)`; la escritura es atómica. Devuelve si escribió.
 */
function setSeal(project, version, { backup = null } = {}) {
  const file = path.join(project, 'AGENTS.md');
  let text;
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
  const block = BLOCK.exec(text);
  if (!block) return false;
  const seal = `<!-- omk:project v${version} -->`;
  let sealed;
  if (SEAL.test(block[0])) sealed = block[0].replace(SEAL, seal);
  else sealed = block[0].replace(/^(<!-- AGENTS:BEGIN project[^\n]*-->)(\r?\n)/, `$1$2${seal}$2`);
  if (sealed === block[0]) return false;
  if (backup) backup(file);
  const tmp = `${file}.omk-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text.slice(0, block.index) + sealed + text.slice(block.index + block[0].length), { flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return true;
}

// ----------------------------------------------------------------------------------- manifiesto

/**
 * Lo que declara project-changes.json por versión, `{ '1.9.1': { changes: 'none' | [...] } }`, o null si
 * no está o no se entiende (entonces todos los proyectos reciben la actualización completa, como antes).
 */
function loadManifest(kit) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(kit, MANIFEST), 'utf8'));
    return data && typeof data.versions === 'object' && data.versions !== null && !Array.isArray(data.versions) ? data.versions : null;
  } catch {
    return null;
  }
}

/** Los cambios de una entrada del manifiesto como lista de `{ op, file, ai, note }`. Lo que no se entiende cuenta como un cambio de bloque. */
function entryChanges(entry) {
  const changes = entry && entry.changes;
  if (changes === 'none') return [];
  if (!Array.isArray(changes)) return [{ op: 'block', file: 'AGENTS.md', ai: false, note: 'entrada del manifiesto ilegible' }];
  return changes.map((ch) => ({
    op: OPS.includes(ch && ch.op) ? ch.op : 'block',
    file: ch && typeof ch.file === 'string' ? ch.file : '',
    ai: Boolean(ch && ch.ai),
    note: ch && typeof ch.note === 'string' ? ch.note : '',
  }));
}

/** Los cambios que declaran las versiones posteriores a `seal` y hasta `version` (la «Sin publicar» no entra: aún no es una versión). */
function changesBetween(manifest, seal, version) {
  return Object.keys(manifest)
    .filter((v) => SEMVER.test(v) && newer(v, seal) && !newer(v, version))
    .sort((a, b) => (newer(a, b) ? 1 : -1))
    .flatMap((v) => entryChanges(manifest[v]).map((ch) => ({ ...ch, version: v })));
}

// ------------------------------------------------------------------------------------ registro

const registryFile = (agentsHome) => path.join(agentsHome, REGISTRY);

/** El registro: `{ entries, corrupt, reason }`. Uno que no es JSON o no tiene la forma esperada cuenta como corrupto y vacío. */
function load(agentsHome) {
  let text;
  try {
    text = fs.readFileSync(registryFile(agentsHome), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { entries: [], corrupt: false };
    return { entries: [], corrupt: true, reason: e.code || e.message };
  }
  try {
    const data = JSON.parse(text);
    const list = data && Array.isArray(data.projects) ? data.projects : null;
    const valid = list && list.every((p) => p && typeof p === 'object' && typeof p.path === 'string' && path.isAbsolute(p.path));
    if (!valid) throw new Error('no tiene la forma esperada (projects: [{ path, … }])');
    return {
      entries: list.map((p) => ({
        path: p.path,
        name: typeof p.name === 'string' ? p.name : path.basename(p.path),
        version: typeof p.version === 'string' ? p.version : '',
        branch: typeof p.branch === 'string' ? p.branch : '',
      })),
      corrupt: false,
    };
  } catch (e) {
    return { entries: [], corrupt: true, reason: e.message };
  }
}

/** Escribe el registro de forma atómica. Si el que hay está corrupto, lo copia antes a projects.json.corrupt-<fecha>; devuelve esa copia o null. */
function save(agentsHome, entries) {
  const file = registryFile(agentsHome);
  let saved = null;
  if (load(agentsHome).corrupt) {
    saved = `${file}.corrupt-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${process.pid}`;
    fs.copyFileSync(file, saved);
  }
  fs.mkdirSync(agentsHome, { recursive: true });
  const tmp = `${file}.omk-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, projects: entries }, null, 2)}\n`, { flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return saved;
}

/** Cuenta que el registro estaba corrupto, y que se sigue con él vacío. */
function warnCorrupt(agentsHome, reason) {
  out(`  ${sym.warn} ${registryFile(agentsHome)} no es válido (${reason}): lo trato como vacío y, si lo reescribo, dejo antes una copia.`);
}

/** Añade la carpeta al registro si no estaba. Devuelve `{ added, saved }` (saved: la copia de un registro corrupto). */
function add(agentsHome, dir, version = '') {
  const { entries } = load(agentsHome);
  const key = keyOf(dir);
  if (entries.some((p) => keyOf(p.path) === key)) return { added: false, saved: null };
  const where = canonical(dir);
  const saved = save(agentsHome, [...entries, { path: where, name: path.basename(where), version, branch: '' }]);
  return { added: true, saved };
}

/** Quita la carpeta del registro. Devuelve si estaba. */
function remove(agentsHome, dir) {
  const { entries } = load(agentsHome);
  const key = keyOf(dir);
  const rest = entries.filter((p) => keyOf(p.path) !== key);
  if (rest.length === entries.length) return false;
  save(agentsHome, rest);
  return true;
}

/** Anota la versión aplicada de un proyecto ya registrado. No hace nada si no está o ya la tiene. */
function setVersion(agentsHome, dir, version) {
  const { entries } = load(agentsHome);
  const key = keyOf(dir);
  const entry = entries.find((p) => keyOf(p.path) === key);
  if (!entry || entry.version === version) return;
  entry.version = version;
  save(agentsHome, entries);
}

/**
 * Registra la carpeta (la usan omk init y omk update). Un fallo de escritura se cuenta pero no es del
 * comando que registra: nunca lo hace fallar.
 */
function register(agentsHome, dir, version) {
  try {
    const found = load(agentsHome);
    if (found.corrupt) warnCorrupt(agentsHome, found.reason);
    const { added, saved } = add(agentsHome, dir, version);
    if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${saved}`)}`);
    if (added) out(`  ${sym.info} ${c.grey(`Registrado en ${registryFile(agentsHome)} (omk projects)`)}`);
  } catch (e) {
    out(`  ${sym.warn} No pude registrar el proyecto en ${registryFile(agentsHome)} (${e.message})`);
  }
}

// -------------------------------------------------------------------------------------- scan

/** Los proyectos del kit bajo `root` hasta `depth` niveles. No sigue enlaces ni entra en node_modules ni .git. */
function scan(root, depth) {
  const found = [];
  const walk = (dir, level) => {
    let project = null;
    try {
      project = kitProject(dir);
    } catch {
      // Un AGENTS.md ilegible no es un proyecto que se pueda registrar: se sigue de largo.
    }
    if (project) found.push(dir);
    if (level >= depth) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => (a.name < b.name ? -1 : 1));
    // Dirent.isDirectory() es falso para un enlace: así no se entra por ellos.
    for (const item of items) if (item.isDirectory() && !SKIP_DIRS.has(item.name)) walk(path.join(dir, item.name), level + 1);
  };
  walk(root, 0);
  return found;
}

// -------------------------------------------------------------------------------------- comando

const HELP = `Uso: omk projects [list|add|remove|scan] [opciones]

Los proyectos preparados con el kit, en ~/.agents/projects.json (o AGENT_KIT_HOME). omk init y omk update
registran solos la carpeta donde se ejecutan; omk update pone al día todos los registrados.
  list                      Ruta, versión del kit aplicada y si existe (sin subcomando, es list)
  add [ruta]                Registra un proyecto del kit (por defecto, la carpeta actual)
  remove <ruta>             Lo quita del registro (no toca la carpeta)
  scan <carpeta>            Busca proyectos del kit y pregunta antes de registrarlos
    --depth N               Niveles bajo la carpeta (0-${MAX_DEPTH}, por defecto ${DEFAULT_DEPTH}); no sigue enlaces ni entra en node_modules ni .git
    --yes, -y               Los registra sin preguntar`;

function parseScan(args) {
  const opts = { yes: false, depth: DEFAULT_DEPTH, folder: null };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--depth') {
      const raw = args[i + 1];
      i += 1;
      if (!/^\d+$/.test(raw || '') || Number(raw) > MAX_DEPTH) throw new Error(`--depth pide un entero entre 0 y ${MAX_DEPTH}`);
      opts.depth = Number(raw);
    } else if (a.startsWith('-')) throw new Error(`opción desconocida: ${a}`);
    else if (opts.folder === null) opts.folder = a;
    else throw new Error(`sobra un argumento: ${a}`);
  }
  if (opts.folder === null) throw new Error('falta la carpeta: omk projects scan <carpeta>');
  return opts;
}

function list(agentsHome) {
  const found = load(agentsHome);
  if (found.corrupt) warnCorrupt(agentsHome, found.reason);
  if (found.entries.length === 0) {
    out(`  ${sym.info} No hay proyectos registrados. Añade uno con omk projects add [ruta], búscalos con omk projects scan <carpeta> o ejecuta omk init en el proyecto.`);
    return found.corrupt ? 1 : 0;
  }
  out();
  out(`  ${c.lime('◆')} ${c.bold('Proyectos registrados')} ${c.grey(`(${found.entries.length})`)}`);
  for (const p of found.entries) {
    const exists = fs.existsSync(p.path);
    out(`  ${exists ? sym.ok : sym.fail} ${p.path}  ${c.grey(p.version ? `v${p.version}` : 'sin versión')}  ${exists ? 'existe' : c.red('no existe')}`);
  }
  const missing = found.entries.filter((p) => !fs.existsSync(p.path));
  for (const p of missing) out(`      ${sym.todo} ${p.path} ya no existe: omk projects remove "${p.path}"`);
  out();
  return found.corrupt ? 1 : 0;
}

async function addCommand(args, { agentsHome, cwd, version }) {
  if (args.length > 1 || (args[0] || '').startsWith('-')) throw new Error('uso: omk projects add [ruta]');
  const dir = canonical(path.resolve(cwd, args[0] || '.'));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`no existe la carpeta ${dir}`);
  if (!kitProject(dir)) throw new Error(`${dir} no es un proyecto preparado con el kit (omk init)`);
  const found = load(agentsHome);
  if (found.corrupt) warnCorrupt(agentsHome, found.reason);
  const { added, saved } = add(agentsHome, dir, readSeal(dir) || version || '');
  if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${saved}`)}`);
  out(`  ${sym.ok} ${added ? 'Registrado' : 'Ya estaba registrado'}: ${dir}`);
  return 0;
}

function removeCommand(args, { agentsHome, cwd }) {
  if (args.length !== 1 || args[0].startsWith('-')) throw new Error('uso: omk projects remove <ruta>');
  const dir = path.resolve(cwd, args[0]);
  if (!remove(agentsHome, dir)) {
    out(`  ${sym.fail} ${c.red(`${dir} no está registrado (omk projects)`)}`);
    return 1;
  }
  out(`  ${sym.ok} Quitado del registro: ${dir} ${c.grey('(la carpeta no se toca)')}`);
  return 0;
}

async function scanCommand(args, { agentsHome, cwd, ask, interactive }) {
  const opts = parseScan(args);
  const root = path.resolve(cwd, opts.folder);
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch {
    throw new Error(`no existe la carpeta ${root}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${root} no es una carpeta (los enlaces no se siguen)`);
  const found = scan(root, opts.depth);
  const have = new Set(load(agentsHome).entries.map((p) => keyOf(p.path)));
  const fresh = found.filter((p) => !have.has(keyOf(p)));
  out();
  out(`  ${c.lime('◆')} ${c.bold('Proyectos del kit bajo')} ${root} ${c.grey(`(hasta ${opts.depth} niveles)`)}`);
  for (const p of found) out(`  ${have.has(keyOf(p)) ? sym.keep : sym.add} ${p} ${c.grey(have.has(keyOf(p)) ? 'ya registrado' : 'nuevo')}`);
  if (found.length === 0) out(`  ${sym.info} No he encontrado ninguno.`);
  if (fresh.length === 0) { out(); return 0; }
  let yes = opts.yes;
  if (!yes) {
    if (!interactive) {
      out(`  ${sym.info} Sin terminal interactivo no registro nada. Repite con --yes.`);
      out();
      return 0;
    }
    yes = await ask(`  ${sym.todo} ¿Registro ${fresh.length === 1 ? 'este proyecto' : `estos ${fresh.length} proyectos`}? [s/N] `);
  }
  if (!yes) {
    out(`  ${sym.info} No registro nada.`);
    out();
    return 0;
  }
  const found0 = load(agentsHome);
  if (found0.corrupt) warnCorrupt(agentsHome, found0.reason);
  const entries = [...found0.entries, ...fresh.map((p) => ({ path: canonical(p), name: path.basename(p), version: readSeal(p) || '', branch: '' }))];
  const saved = save(agentsHome, entries);
  if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${saved}`)}`);
  out(`  ${sym.ok} ${fresh.length} ${fresh.length === 1 ? 'proyecto registrado' : 'proyectos registrados'}`);
  out();
  return 0;
}

/** omk projects. Devuelve el código de salida. */
async function main(args, { agentsHome, cwd = process.cwd(), version = '', ask = (q) => require('./setup').ask(q, { timeoutMs: 5 * 60 * 1000 }), interactive = Boolean(process.stdin.isTTY) }) {
  const [sub = 'list', ...rest] = args;
  try {
    if (sub === 'list' && rest.length === 0) return list(agentsHome);
    if (sub === 'add') return await addCommand(rest, { agentsHome, cwd, version });
    if (sub === 'remove') return removeCommand(rest, { agentsHome, cwd });
    if (sub === 'scan') return await scanCommand(rest, { agentsHome, cwd, ask, interactive });
  } catch (e) {
    process.stderr.write(`omk projects: ${e.message}\n`);
    return 2;
  }
  process.stderr.write(`omk projects: ${sub === 'list' ? 'list no lleva argumentos' : `subcomando desconocido: ${sub}`}\n${HELP}\n`);
  return 2;
}

module.exports = {
  HELP, MANIFEST, OPS, keyOf, kitProject, readSeal, setSeal, loadManifest, changesBetween, load, save, add, remove, setVersion, register, scan, main,
};
