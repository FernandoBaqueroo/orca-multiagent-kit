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
// Versión x.y.z estricta: sin ceros a la izquierda (el sello y el manifiesto no aceptan «01.2.3»).
const SEMVER_SRC = '(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)';
const SEMVER = new RegExp(`^${SEMVER_SRC}$`);
const SEAL_ANY = /<!-- omk:project v(\S*?) -->/g;
const SEAL_LINE = /<!-- omk:project v\S*? -->\r?\n?/g;
// Operaciones que puede declarar el manifiesto: block y create las hace el instalador del proyecto,
// sync pone al día una plantilla (ORCHESTRATION.md, STACK.md), hooks los de .claude/settings.json y
// manual lo que no se hace solo.
const OPS = ['block', 'create', 'sync', 'hooks', 'manual'];
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_DEPTH = 8;
const DEFAULT_DEPTH = 3;
const MAX_SCAN_DIRS = 20000;
const MAX_PATH_LENGTH = 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
const LOCK_TRIES = 50;
const LOCK_STALE_MS = 30 * 1000;
// Lo que el instalador del proyecto escribe: ninguno puede ser un enlace ni salir del proyecto.
const LINK_CHECKED = [
  'AGENTS.md', 'CLAUDE.md', 'STACK.md', 'ORCHESTRATION.md', 'orca.yaml', '.worktreeinclude', '.gitignore',
  '.claude', '.claude/settings.json', '.specify', '.specify/extensions.yml',
];

const out = (s = '') => process.stdout.write(s + '\n');
const caseless = process.platform === 'win32';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Texto de fuera (rutas, nombres, motivos) listo para imprimir: sin caracteres de control ni secuencias de escape. */
const show = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
/** Una ruta o un nombre entre comillas simples, para pegarlo en una orden de shell. */
const quote = (text) => `'${show(text).replace(/'/g, "'\\''")}'`;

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

/**
 * Por qué una ruta no vale como proyecto registrado, o null si vale: tiene que ser absoluta y de tamaño
 * razonable, sin caracteres de control, ni de red (UNC), ni de dispositivo (\\.\ y \\?\), ni la raíz de una unidad.
 */
function pathProblem(p) {
  if (typeof p !== 'string' || p === '') return 'ruta vacía';
  if (p.length > MAX_PATH_LENGTH) return 'ruta desmesurada';
  if (CONTROL.test(p)) return 'caracteres de control';
  if (/^[\\/]{2}/.test(p)) return 'ruta de red o de dispositivo';
  if (!path.isAbsolute(p)) return 'ruta no absoluta';
  const full = path.resolve(p);
  if (path.parse(full).root === full) return 'raíz de una unidad';
  return null;
}

/**
 * Una rama preferida válida: lista blanca (letras, cifras y . _ / + -) y, además, el formato de git check-ref-format.
 * git acepta nombres como «$(id)» o «a|sh», y la rama acaba en órdenes que lee la skill de actualización.
 */
function validBranch(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200) return false;
  if (!/^[A-Za-z0-9._/+-]+$/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//') || name === '@') return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

/** El texto de un fichero normal de hasta 1 MiB, o null si no existe, no es un fichero normal (un enlace) o es mayor. */
function readSmall(file) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
  if (!st.isFile() || st.size > MAX_TEXT_BYTES) return null;
  return fs.readFileSync(file, 'utf8');
}

/** La carpeta, si es un proyecto preparado con el kit: tiene ORCHESTRATION.md o el bloque del kit en AGENTS.md. */
function kitProject(dir) {
  if (fs.existsSync(path.join(dir, 'ORCHESTRATION.md'))) return dir;
  const text = readSmall(path.join(dir, 'AGENTS.md'));
  return text !== null && PROJECT_BLOCK.test(text) ? dir : null;
}

/** Por qué el instalador no debe escribir en el proyecto (un enlace, un enlace duro o algo que sale de él), o null. */
function linkProblem(project) {
  let root;
  try {
    root = fs.realpathSync.native(project);
  } catch {
    return 'la carpeta del proyecto no se puede resolver';
  }
  for (const rel of LINK_CHECKED) {
    const file = path.join(project, rel);
    let st;
    try {
      st = fs.lstatSync(file);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue;
      return `${rel} no se puede comprobar (${e.code})`;
    }
    if (st.isSymbolicLink()) return `${rel} es un enlace`;
    if (st.isFile() && st.nlink > 1) return `${rel} tiene enlaces duros`;
    let real;
    try {
      real = fs.realpathSync.native(file);
    } catch {
      return `${rel} no se puede resolver`;
    }
    const inside = path.relative(root, real);
    if (inside.startsWith('..') || path.isAbsolute(inside)) return `${rel} sale del proyecto`;
  }
  return null;
}

// ------------------------------------------------------------------------------------- sello

/**
 * El sello del bloque de AGENTS.md: `{ version, count, problem }`. `version` solo si hay un sello válido;
 * `problem` es 'varios' (más de uno) o 'inválido' (no es x.y.z estricto).
 */
function readSealInfo(project) {
  const text = readSmall(path.join(project, 'AGENTS.md'));
  const block = text === null ? null : BLOCK.exec(text);
  const seals = block ? [...block[0].matchAll(SEAL_ANY)].map((m) => m[1]) : [];
  if (seals.length === 0) return { version: null, count: 0, problem: null };
  if (seals.length > 1) return { version: null, count: seals.length, problem: 'varios' };
  if (!SEMVER.test(seals[0])) return { version: null, count: 1, problem: 'inválido' };
  return { version: seals[0], count: 1, problem: null };
}

/** La versión del kit con la que se puso al día el proyecto, o null si no hay un único sello válido. */
const readSeal = (project) => readSealInfo(project).version;

/**
 * Deja el sello `version` en el bloque del kit de AGENTS.md, justo tras su cabecera (y quita los demás
 * sellos). No escribe si ya está igual ni si el fichero no tiene el bloque ni es un fichero normal.
 * Antes de escribir llama a `backup(file)`. Devuelve si escribió.
 */
function setSeal(project, version, { backup = null } = {}) {
  if (!SEMVER.test(version)) throw new Error(`sello no válido: ${show(version)}`);
  const file = path.join(project, 'AGENTS.md');
  const text = readSmall(file);
  const block = text === null ? null : BLOCK.exec(text);
  if (!block) return false;
  const seal = `<!-- omk:project v${version} -->`;
  const bare = block[0].replace(SEAL_LINE, '');
  const sealed = bare.replace(/^(<!-- AGENTS:BEGIN project[^\n]*-->)(\r?\n)/, `$1$2${seal}$2`);
  if (sealed === block[0]) return false;
  if (backup) backup(file);
  require('./budget').writeAtomic(file, text.slice(0, block.index) + sealed + text.slice(block.index + block[0].length));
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

/**
 * El registro: `{ entries, corrupt, reason, skipped }`. Uno que no es JSON o no tiene la forma esperada
 * cuenta como corrupto y vacío. Una entrada mala (ruta no válida) se salta y se cuenta en `skipped`; las
 * rutas repetidas se quedan en una.
 */
function load(agentsHome) {
  let text;
  try {
    text = fs.readFileSync(registryFile(agentsHome), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { entries: [], corrupt: false, skipped: [] };
    return { entries: [], corrupt: true, reason: e.code || e.message, skipped: [] };
  }
  let list;
  try {
    const data = JSON.parse(text);
    list = data && Array.isArray(data.projects) ? data.projects : null;
    if (!list) throw new Error('no tiene la forma esperada (projects: [{ path, … }])');
  } catch (e) {
    return { entries: [], corrupt: true, reason: e.message, skipped: [] };
  }
  const entries = [];
  const skipped = [];
  const seen = new Set();
  list.forEach((p, index) => {
    const problem = p && typeof p === 'object' ? pathProblem(p.path) : 'no es una entrada';
    if (problem) { skipped.push({ index: index + 1, why: problem }); return; }
    const where = path.resolve(p.path);
    const key = caseless ? where.toLowerCase() : where;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      path: where,
      name: path.basename(where),
      version: typeof p.version === 'string' && SEMVER.test(p.version) ? p.version : '',
      branch: validBranch(p.branch) ? p.branch : '',
    });
  });
  return { entries, corrupt: false, skipped };
}

/** Cuenta que el registro estaba corrupto o que se han saltado entradas malas. */
function report(agentsHome, found) {
  if (found.corrupt) out(`  ${sym.warn} ${show(registryFile(agentsHome))} no es válido (${show(found.reason)}): lo trato como vacío y, si lo reescribo, dejo antes una copia.`);
  for (const { index, why } of found.skipped) out(`  ${sym.warn} Entrada ${index} de ${show(registryFile(agentsHome))} ignorada: ${why}.`);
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
  require('./budget').writeAtomic(file, `${JSON.stringify({ version: 1, projects: entries }, null, 2)}\n`);
  return saved;
}

/** Ejecuta `fn` con el cerrojo del registro (projects.json.lock, creado con «wx»): dos omk a la vez no se pisan. */
function withLock(agentsHome, fn) {
  fs.mkdirSync(agentsHome, { recursive: true });
  const lock = `${registryFile(agentsHome)}.lock`;
  let fd = null;
  for (let attempt = 1; fd === null; attempt += 1) {
    try {
      fd = fs.openSync(lock, 'wx');
    } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.rmSync(lock, { force: true }); continue; }
      } catch {
        // Lo han quitado entre medias: se reintenta.
      }
      if (attempt >= LOCK_TRIES) throw new Error(`el registro está bloqueado por otro omk (${show(lock)}); si no hay ninguno en marcha, borra ese fichero`);
      sleepMs(100);
    }
  }
  try {
    return fn();
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Lee el registro con el cerrojo puesto, deja que `change(entries)` lo modifique (devuelve las entradas
 * nuevas, o null si no hay nada que escribir) y lo escribe. Devuelve la copia de un registro corrupto, o null.
 */
function mutate(agentsHome, change) {
  return withLock(agentsHome, () => {
    const next = change(load(agentsHome).entries);
    return next === null ? null : save(agentsHome, next);
  });
}

/**
 * Añade la carpeta al registro; si ya estaba y se da `branch`, actualiza su rama preferida. Devuelve
 * `{ added, updated, saved }` (saved: la copia de un registro corrupto).
 */
function add(agentsHome, dir, { version = '', branch = null } = {}) {
  const key = keyOf(dir);
  const result = { added: false, updated: false, saved: null };
  result.saved = mutate(agentsHome, (entries) => {
    const entry = entries.find((p) => keyOf(p.path) === key);
    if (entry) {
      if (branch === null || entry.branch === branch) return null;
      entry.branch = branch;
      result.updated = true;
      return entries;
    }
    const where = canonical(dir);
    result.added = true;
    return [...entries, { path: where, name: path.basename(where), version, branch: branch || '' }];
  });
  return result;
}

/** Quita la carpeta del registro. Devuelve si estaba. */
function remove(agentsHome, dir) {
  const key = keyOf(dir);
  let removed = false;
  mutate(agentsHome, (entries) => {
    const rest = entries.filter((p) => keyOf(p.path) !== key);
    removed = rest.length !== entries.length;
    return removed ? rest : null;
  });
  return removed;
}

/** Anota la versión aplicada de un proyecto ya registrado. No hace nada si no está o ya la tiene. */
function setVersion(agentsHome, dir, version) {
  const key = keyOf(dir);
  mutate(agentsHome, (entries) => {
    const entry = entries.find((p) => keyOf(p.path) === key);
    if (!entry || entry.version === version) return null;
    entry.version = version;
    return entries;
  });
}

/**
 * Registra la carpeta (la usan omk init y omk update). Un fallo de escritura se cuenta pero no es del
 * comando que registra: nunca lo hace fallar.
 */
function register(agentsHome, dir, version) {
  try {
    const problem = pathProblem(path.resolve(dir));
    if (problem) throw new Error(problem);
    const found = load(agentsHome);
    report(agentsHome, found);
    const { added, saved } = add(agentsHome, dir, { version });
    if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${show(saved)}`)}`);
    if (added) out(`  ${sym.info} ${c.grey(`Registrado en ${show(registryFile(agentsHome))} (omk projects)`)}`);
  } catch (e) {
    out(`  ${sym.warn} No pude registrar el proyecto en ${show(registryFile(agentsHome))} (${show(e.message)})`);
  }
}

// -------------------------------------------------------------------------------------- scan

/**
 * Los proyectos del kit bajo `root` hasta `depth` niveles: `{ found, truncated }`. No sigue enlaces ni
 * entra en node_modules ni .git, y visita como mucho MAX_SCAN_DIRS carpetas (`truncated` si se llegó).
 */
function scan(root, depth, { maxDirs = MAX_SCAN_DIRS } = {}) {
  const found = [];
  let visited = 0;
  let truncated = false;
  const walk = (dir, level) => {
    if (visited >= maxDirs) { truncated = true; return; }
    visited += 1;
    let project = null;
    try {
      project = kitProject(dir);
    } catch {
      // Un AGENTS.md ilegible no es un proyecto que se pueda registrar: se sigue de largo.
    }
    if (project && !pathProblem(dir)) found.push(dir);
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
  return { found, truncated };
}

// -------------------------------------------------------------------------------------- comando

const HELP = `Uso: omk projects [list|add|remove|scan] [opciones]

Los proyectos preparados con el kit, en ~/.agents/projects.json (o AGENT_KIT_HOME). omk init y omk update
registran solos la carpeta donde se ejecutan; omk update pone al día todos los registrados.
  list                      Ruta, versión del kit aplicada, rama preferida y si existe (sin subcomando, es list)
  add [ruta] [--branch R]   Registra un proyecto del kit (por defecto, la carpeta actual); con --branch guarda su rama
                            preferida (sin espacios ni caracteres de control; si ya estaba registrado, la actualiza)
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
    } else if (a.startsWith('-')) throw new Error(`opción desconocida: ${show(a)}`);
    else if (opts.folder === null) opts.folder = a;
    else throw new Error(`sobra un argumento: ${show(a)}`);
  }
  if (opts.folder === null) throw new Error('falta la carpeta: omk projects scan <carpeta>');
  return opts;
}

function parseAdd(args) {
  const opts = { folder: null, branch: null };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--branch') {
      i += 1;
      if (!validBranch(args[i])) throw new Error('--branch pide una rama válida (sin espacios ni caracteres de control, con el formato de git check-ref-format)');
      opts.branch = args[i];
    } else if (a.startsWith('-')) throw new Error(`opción desconocida: ${show(a)} (uso: omk projects add [ruta] [--branch rama])`);
    else if (opts.folder === null) opts.folder = a;
    else throw new Error(`sobra un argumento: ${show(a)}`);
  }
  return opts;
}

function list(agentsHome) {
  const found = load(agentsHome);
  report(agentsHome, found);
  if (found.entries.length === 0) {
    out(`  ${sym.info} No hay proyectos registrados. Añade uno con omk projects add [ruta], búscalos con omk projects scan <carpeta> o ejecuta omk init en el proyecto.`);
    return found.corrupt ? 1 : 0;
  }
  out();
  out(`  ${c.lime('◆')} ${c.bold('Proyectos registrados')} ${c.grey(`(${found.entries.length})`)}`);
  const missing = [];
  for (const p of found.entries) {
    const exists = fs.existsSync(p.path);
    if (!exists) missing.push(p);
    out(`  ${exists ? sym.ok : sym.fail} ${show(p.path)}  ${c.grey(p.version ? `v${p.version}` : 'sin versión')}${p.branch ? `  ${c.grey(`rama ${p.branch}`)}` : ''}  ${exists ? 'existe' : c.red('no existe')}`);
  }
  for (const p of missing) out(`      ${sym.todo} ${show(p.path)} ya no existe: omk projects remove ${quote(p.path)}`);
  out();
  return found.corrupt ? 1 : 0;
}

async function addCommand(args, { agentsHome, cwd, version }) {
  const opts = parseAdd(args);
  const dir = canonical(path.resolve(cwd, opts.folder || '.'));
  const problem = pathProblem(dir);
  if (problem) throw new Error(`${show(dir)}: ${problem}`);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`no existe la carpeta ${show(dir)}`);
  if (!kitProject(dir)) throw new Error(`${show(dir)} no es un proyecto preparado con el kit (omk init)`);
  report(agentsHome, load(agentsHome));
  const { added, updated, saved } = add(agentsHome, dir, { version: readSeal(dir) || version || '', branch: opts.branch });
  if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${show(saved)}`)}`);
  out(`  ${sym.ok} ${added ? 'Registrado' : 'Ya estaba registrado'}: ${show(dir)}`);
  if (opts.branch !== null) out(`  ${sym.ok} Rama preferida${added || updated ? '' : ' (ya era esa)'}: ${opts.branch}`);
  return 0;
}

function removeCommand(args, { agentsHome, cwd }) {
  if (args.length !== 1 || args[0].startsWith('-')) throw new Error('uso: omk projects remove <ruta>');
  const dir = path.resolve(cwd, args[0]);
  if (!remove(agentsHome, dir)) {
    out(`  ${sym.fail} ${c.red(`${show(dir)} no está registrado (omk projects)`)}`);
    return 1;
  }
  out(`  ${sym.ok} Quitado del registro: ${show(dir)} ${c.grey('(la carpeta no se toca)')}`);
  return 0;
}

async function scanCommand(args, { agentsHome, cwd, ask, interactive }) {
  const opts = parseScan(args);
  const root = path.resolve(cwd, opts.folder);
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch {
    throw new Error(`no existe la carpeta ${show(root)}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${show(root)} no es una carpeta (los enlaces no se siguen)`);
  const { found, truncated } = scan(root, opts.depth);
  const have = new Set(load(agentsHome).entries.map((p) => keyOf(p.path)));
  const fresh = found.filter((p) => !have.has(keyOf(p)));
  out();
  out(`  ${c.lime('◆')} ${c.bold('Proyectos del kit bajo')} ${show(root)} ${c.grey(`(hasta ${opts.depth} niveles)`)}`);
  for (const p of found) out(`  ${have.has(keyOf(p)) ? sym.keep : sym.add} ${show(p)} ${c.grey(have.has(keyOf(p)) ? 'ya registrado' : 'nuevo')}`);
  if (found.length === 0) out(`  ${sym.info} No he encontrado ninguno.`);
  if (truncated) out(`  ${sym.warn} Paro la búsqueda a las ${MAX_SCAN_DIRS} carpetas: puede haber más. Busca en una carpeta más concreta o con menos --depth.`);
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
  report(agentsHome, load(agentsHome));
  const saved = mutate(agentsHome, (entries) => {
    const known = new Set(entries.map((p) => keyOf(p.path)));
    const extra = fresh.filter((p) => !known.has(keyOf(p))).map((p) => ({ path: canonical(p), name: path.basename(p), version: readSeal(p) || '', branch: '' }));
    return [...entries, ...extra];
  });
  if (saved) out(`  ${sym.info} ${c.grey(`Copia del registro anterior: ${show(saved)}`)}`);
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
    process.stderr.write(`omk projects: ${show(e.message)}\n`);
    return 2;
  }
  process.stderr.write(`omk projects: ${sub === 'list' ? 'list no lleva argumentos' : `subcomando desconocido: ${show(sub)}`}\n${HELP}\n`);
  return 2;
}

module.exports = {
  HELP, MANIFEST, OPS, SEMVER, show, quote, pathProblem, validBranch, readSmall, keyOf, kitProject, linkProblem, readSeal, readSealInfo, setSeal,
  loadManifest, changesBetween, load, report, save, add, remove, setVersion, register, scan, main,
};
