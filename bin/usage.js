// omk usage: mide el consumo de tokens de las sesiones de Claude Code a partir de sus registros
// locales (<config de Claude>/projects/**/*.jsonl, subagentes incluidos).
//
// Privacidad (los registros contienen conversaciones): solo se leen y se suman cifras. Del resto de cada
// línea solo se usan el id del mensaje, la marca de tiempo, el id de sesión (se imprimen sus 8 primeros
// caracteres, aleatorios) y, solo con --projects, el último componente del cwd. El contenido de los
// mensajes, sus herramientas y cualquier ruta que lleven no se guardan ni se imprimen, y nada sale de la
// máquina. Nunca se imprime la carpeta codificada del registro (lleva el usuario y el proyecto): sin cwd,
// el proyecto sale como «?». Ningún error saca una ruta: se cuenta como «ilegible». Lo que se imprime pasa
// por `safeLabel`/`safeNumber`: un registro manipulado no cuela secuencias de control ni cifras que no lo son.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_THRESHOLD = 150000;
const DEFAULT_TOP = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const NEWLINE = '\n';
// Una línea mayor que esto no se acumula en memoria: se descarta y se cuenta. Un mensaje de asistente
// con su uso pesa decenas de KB; unos pocos MB si lleva un fichero entero escrito por una herramienta.
const MAX_LINE = 32 * 1024 * 1024;
// Ninguna cifra de un solo mensaje se acerca a esto: más es un registro manipulado y cuenta 0, y así
// los totales no desbordan.
const MAX_TOKENS = 1e9;

const HELP = `Uso:
  omk usage [--since 1d|7d|AAAA-MM-DD] [--top N] [--session <id>] [--threshold <tokens>] [--projects] [--json] [--dir <carpeta>]

Mide el consumo de tus sesiones de Claude Code leyendo sus registros locales (solo cifras: nunca
imprime mensajes ni rutas, y nada sale de tu ordenador). Una fila por sesión, con su id corto (8
caracteres); los subagentes van en su propia fila. Las columnas:
  releídos   tokens leídos de la caché de contexto (lo que cuesta una conversación larga)
  nuevos     tokens de entrada que no estaban en caché
  escritos   tokens escritos en la caché
  salida     tokens generados
  historial  tamaño del contexto en el último mensaje (se marca ⚠ si pasa del umbral)

Opciones:
  --since     solo mensajes desde hace 1d, 7d… (Nd) o desde una fecha AAAA-MM-DD (hora local)
  --top       cuántas sesiones enseñar, las que más releen (por defecto ${DEFAULT_TOP})
  --session   solo la sesión con ese id (los 8 primeros caracteres o el id entero) y sus subagentes;
              --top no la recorta, y los totales son los suyos
  --projects  añade el nombre del proyecto (la última carpeta de su cwd); por defecto no se enseña
  --threshold umbral de historial en tokens (por defecto el de ~/.agents/budget.json, o ${DEFAULT_THRESHOLD})
  --json      salida en JSON, con las mismas cifras
  --dir       otra carpeta de registros (la de «projects»); se puede repetir

Dónde busca: <carpeta de Claude Code>/projects, la de CLAUDE_CONFIG_DIR si la hay y, en Windows, los
perfiles de Orca (%APPDATA%\\orca\\claude-profiles\\*\\home\\projects).
`;

const localDate = (ms) => {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const format = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Solo cifras enteras, nunca negativas y de un tamaño razonable por mensaje: lo que venga de un registro no se fía. */
function safeNumber(value) {
  return typeof value === 'number' && value >= 0 && value <= MAX_TOKENS ? Math.floor(value) : 0;
}

/** Suma que nunca pasa del mayor entero exacto. */
const add = (a, b) => Math.min(Number.MAX_SAFE_INTEGER, a + b);

/** Texto corto sin caracteres de control ni nada fuera de letras, cifras y signos simples. */
function safeLabel(value, max = 40) {
  return String(value ?? '').replace(/[^\p{L}\p{N}._ -]/gu, '?').slice(0, max);
}

/** `1d`, `7d`, `30d` o `AAAA-MM-DD` → milisegundos desde la época; lanza un Error si no vale. */
function parseSince(text, now = Date.now()) {
  const days = /^(\d{1,4})d$/.exec(text);
  if (days) {
    if (Number(days[1]) < 1) throw new Error(`--since ${text}: usa 1d o más`);
    return now - Number(days[1]) * DAY_MS;
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (date) {
    const [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
    const at = new Date(year, month - 1, day);
    if (at.getFullYear() === year && at.getMonth() === month - 1 && at.getDate() === day) return at.getTime();
  }
  throw new Error(`--since ${text}: usa 1d, 7d… o una fecha AAAA-MM-DD`);
}

/** Entero positivo; admite 150000, 150.000 y 150_000. */
function parsePositive(text, flag, what) {
  if (!/^\d[\d._]*$/.test(text)) throw new Error(`${flag} ${text}: usa ${what}`);
  const n = Number(text.replace(/[._]/g, ''));
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${flag} ${text}: usa ${what} mayor que 0`);
  return n;
}

/**
 * Umbral guardado en ~/.agents/budget.json (lo escribe omk budget). Sin fichero o sin cifra válida, el de
 * fábrica. Un fichero que existe y no se puede leer (permisos, no es un fichero) no aborta: cuenta como ilegible.
 */
function savedThreshold(agentsHome, stats = { unreadable: 0 }) {
  try {
    const budget = JSON.parse(fs.readFileSync(path.join(agentsHome, 'budget.json'), 'utf8'));
    for (const key of ['threshold', 'umbral']) {
      if (budget && Number.isSafeInteger(budget[key]) && budget[key] > 0) return budget[key];
    }
  } catch (e) {
    if (e.code && e.code !== 'ENOENT' && e.code !== 'ENOTDIR') stats.unreadable++;
  }
  return DEFAULT_THRESHOLD;
}

function parseArgs(args) {
  const opts = { since: null, top: DEFAULT_TOP, threshold: null, session: null, projects: false, json: false, dirs: [], help: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = () => {
      if (i + 1 >= args.length) throw new Error(`${flag} necesita un valor`);
      return args[++i];
    };
    if (flag === '--json') opts.json = true;
    else if (flag === '--projects') opts.projects = true;
    else if (flag === '--session') {
      const id = value();
      if (!/^[0-9a-f-]{8,36}$/i.test(id)) throw new Error(`--session ${safeLabel(id)}: usa el id de sesión (8 caracteres o más, como los que enseña omk usage)`);
      opts.session = id.toLowerCase();
    }
    else if (flag === '--help' || flag === '-h') opts.help = true;
    else if (flag === '--since') opts.since = value();
    else if (flag === '--top') opts.top = parsePositive(value(), '--top', 'un número de sesiones');
    else if (flag === '--threshold') opts.threshold = parsePositive(value(), '--threshold', 'un número de tokens (150000 o 150.000)');
    else if (flag === '--dir') opts.dirs.push(path.resolve(value()));
    else throw new Error(`opción desconocida: ${flag}`);
  }
  return opts;
}

/** Carpetas `projects` donde puede haber registros; solo se usan las que existen. */
function projectRoots(env, extra, stats) {
  const { claudeDir } = require('./hooks');
  const roots = [path.join(claudeDir(env), 'projects')];
  if (env.CLAUDE_CONFIG_DIR) roots.push(path.join(env.CLAUDE_CONFIG_DIR, 'projects'));
  if (process.platform === 'win32' && env.APPDATA) {
    const profiles = path.join(env.APPDATA, 'orca', 'claude-profiles');
    try {
      for (const entry of fs.readdirSync(profiles, { withFileTypes: true })) {
        if (entry.isDirectory()) roots.push(path.join(profiles, entry.name, 'home', 'projects'));
      }
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') stats.unreadable_dirs++;
    }
  }
  roots.push(...extra);
  // La carpeta de Claude Code y CLAUDE_CONFIG_DIR suelen ser la misma: cada una se mira (y se cuenta) una vez.
  return [...new Set(roots.map((dir) => path.resolve(dir)))].filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') stats.unreadable_dirs++;
      return false;
    }
  });
}

/** Todos los .jsonl bajo `dir` (proyectos, sesiones y subagents), sin seguir enlaces a carpetas. */
function listJsonl(dir, stats, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    stats.unreadable_dirs++;
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listJsonl(full, stats, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

const emptyTotals = () => ({ messages: 0, input: 0, cache_read: 0, cache_write: 0, output: 0 });

/** Lo que da `lineIterator` en lugar de una línea que pasa de MAX_LINE. */
const TOO_LONG = Symbol('línea demasiado larga');

/**
 * Las líneas de un fichero, en streaming. Más rápido que readline (que en registros de gigas es el
 * cuello de botella) y sin copiar de más una línea que cruza muchos bloques. Una línea que pasa de
 * MAX_LINE no se acumula (un fichero sin saltos de línea no agota la memoria): se salta entera y se da
 * `TOO_LONG` una sola vez.
 */
async function* lineIterator(file) {
  const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 });
  let pending = [];
  let length = 0;
  let skipping = false;
  try {
    for await (const chunk of stream) {
      let from = 0;
      for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
        if (skipping || length + (at - from) > MAX_LINE) yield TOO_LONG;
        else {
          pending.push(chunk.slice(from, at));
          yield pending.length === 1 ? pending[0] : pending.join('');
        }
        pending = [];
        length = 0;
        skipping = false;
        from = at + 1;
      }
      if (!skipping && from < chunk.length) {
        length += chunk.length - from;
        if (length > MAX_LINE) {
          skipping = true;
          pending = [];
        } else pending.push(chunk.slice(from));
      }
    }
    if (skipping) yield TOO_LONG;
    else if (pending.length) yield pending.join('');
  } finally {
    stream.destroy();
  }
}

/**
 * Lee un registro y devuelve sus mensajes de asistente sin repetir. Claude Code escribe una línea por
 * bloque de contenido y todas llevan el mismo message.id (y requestId) con el mismo uso: sumar las
 * líneas cuenta varias veces la misma respuesta. Por clave se guarda el máximo de cada cifra.
 */
async function readSession(file, since) {
  const messages = new Map();
  const meta = { corrupt: 0, project: '', session: '' };
  let order = 0;
  for await (const line of lineIterator(file)) {
    if (line === TOO_LONG) {
      meta.corrupt++;
      continue;
    }
    // Barato y antes de parsear: la inmensa mayoría de las líneas (mensajes, herramientas) no llevan uso.
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      meta.corrupt++;
      continue;
    }
    const message = entry && entry.type === 'assistant' ? entry.message : null;
    const usage = message && message.usage;
    if (!usage || typeof usage !== 'object') continue;
    const at = Date.parse(entry.timestamp);
    if (since && !(at >= since)) continue;
    const id = message.id || entry.uuid;
    if (typeof id !== 'string') continue;
    const key = `${id}|${typeof entry.requestId === 'string' ? entry.requestId : ''}`;
    const numbers = {
      input: safeNumber(usage.input_tokens),
      cache_read: safeNumber(usage.cache_read_input_tokens),
      cache_write: safeNumber(usage.cache_creation_input_tokens),
      output: safeNumber(usage.output_tokens),
    };
    const seen = messages.get(key);
    if (seen) {
      for (const field of Object.keys(numbers)) seen[field] = Math.max(seen[field], numbers[field]);
      seen.at = Math.max(seen.at, Number.isFinite(at) ? at : 0);
      continue;
    }
    messages.set(key, { ...numbers, at: Number.isFinite(at) ? at : 0, sidechain: entry.isSidechain === true, order: order++ });
    if (!meta.project && typeof entry.cwd === 'string') meta.project = entry.cwd.split(/[\\/]+/).filter(Boolean).pop() || '';
    if (!meta.session && typeof entry.sessionId === 'string' && /^[0-9a-f-]{8,64}$/i.test(entry.sessionId)) meta.session = entry.sessionId.toLowerCase();
  }
  return { messages, meta };
}

/** Une los mensajes de un registro a la fila de su sesión; `seen` evita contar dos veces un mensaje copiado a otro registro. */
function summarize(file, root, parsed, seen, threshold) {
  const row = { ...emptyTotals(), context: 0, date: '', project: '', session: '', sessionId: '', subagent: false, over: false };
  row.subagent = path.relative(root, file).split(path.sep).includes('subagents');
  let last = null;
  for (const [key, msg] of parsed.messages) {
    if (seen.has(key)) continue;
    seen.add(key);
    row.messages++;
    row.input = add(row.input, msg.input);
    row.cache_read = add(row.cache_read, msg.cache_read);
    row.cache_write = add(row.cache_write, msg.cache_write);
    row.output = add(row.output, msg.output);
    if ((row.subagent || !msg.sidechain) && (!last || msg.at > last.at || (msg.at === last.at && msg.order > last.order))) last = msg;
    if (msg.at && (!row.date || msg.at > Date.parse(row.date))) row.date = new Date(msg.at).toISOString();
  }
  if (!row.messages) return null;
  row.context = last ? add(add(last.input, last.cache_read), last.cache_write) : 0;
  row.over = row.context > threshold;
  // Sin cwd, «?»: la carpeta del registro está codificada con la ruta del usuario y nunca se imprime.
  row.project = safeLabel(parsed.meta.project, 40) || '?';
  row.sessionId = parsed.meta.session;
  row.session = parsed.meta.session.slice(0, 8);
  row.date = row.date ? row.date.slice(0, 10) : '';
  return row;
}

async function collect(roots, since, threshold, stats) {
  const rows = [];
  const seenFiles = new Set();
  const seenMessages = new Set();
  const files = [];
  for (const root of roots) {
    for (const file of listJsonl(root, stats)) {
      let real;
      let mtime;
      try {
        real = fs.realpathSync(file);
        mtime = fs.statSync(real).mtimeMs;
      } catch {
        stats.unreadable++;
        continue;
      }
      if (seenFiles.has(real) || (since && mtime < since)) continue;
      seenFiles.add(real);
      files.push({ file, root, mtime });
    }
  }
  // Los más antiguos primero: si una sesión retomada copia mensajes de otra, los cuenta la original.
  files.sort((a, b) => a.mtime - b.mtime);
  for (const { file, root } of files) {
    let parsed;
    try {
      parsed = await readSession(file, since);
    } catch {
      stats.unreadable++;
      continue;
    }
    stats.files++;
    stats.corrupt += parsed.meta.corrupt;
    const row = summarize(file, root, parsed, seenMessages, threshold);
    if (row) rows.push(row);
  }
  return rows;
}

function render(report) {
  const { rows, totals, stats, since, threshold, top } = report;
  const shown = rows.slice(0, top);
  const out = [];
  out.push(`omk usage · ${since ? 'desde ' + since : 'todo lo registrado'} · umbral de historial ${format(threshold)} tokens`);
  if (!rows.length) {
    out.push('No hay mensajes con consumo en ese periodo.');
  } else {
    const num = (n) => format(n);
    const table = shown.map((r) => ({
      id: `${r.session || '·'}${r.subagent ? ' sub' : ''}`,
      project: r.project,
      date: r.date || '·',
      messages: num(r.messages),
      cache_read: num(r.cache_read),
      input: num(r.input),
      cache_write: num(r.cache_write),
      output: num(r.output),
      context: num(r.context),
      mark: r.over ? '⚠' : '',
    }));
    const columns = [
      ['id', 'sesión', 'l'], ...(report.projects ? [['project', 'proyecto', 'l']] : []), ['date', 'fecha', 'l'], ['messages', 'msgs', 'r'],
      ['cache_read', 'releídos', 'r'], ['input', 'nuevos', 'r'], ['cache_write', 'escritos', 'r'], ['output', 'salida', 'r'],
      ['context', 'historial', 'r'],
    ];
    const widths = columns.map(([key, title]) => Math.max(title.length, ...table.map((r) => r[key].length)));
    const cell = (text, width, align) => (align === 'r' ? text.padStart(width) : text.padEnd(width));
    out.push(columns.map(([, title, align], i) => cell(title, widths[i], align)).join('  '));
    for (const r of table) out.push(`${columns.map(([key, , align], i) => cell(r[key], widths[i], align)).join('  ')}  ${r.mark}`.trimEnd());
    out.push(`Total: ${format(totals.sessions)} ${totals.sessions === 1 ? 'sesión' : 'sesiones'} (se enseñan ${shown.length}) · ${format(totals.messages)} mensajes · ${format(totals.cache_read)} releídos · ${format(totals.input)} nuevos · ${format(totals.cache_write)} escritos · ${format(totals.output)} salida`);
    out.push(totals.over
      ? `⚠ ${format(totals.over)} ${totals.over === 1 ? 'sesión pasa' : 'sesiones pasan'} del umbral: propón un chat nuevo con el estado guardado antes de seguir.`
      : 'Ninguna sesión pasa del umbral.');
  }
  if (stats.corrupt) out.push(`Aviso: ${format(stats.corrupt)} ${stats.corrupt === 1 ? 'línea dañada o demasiado larga ignorada' : 'líneas dañadas o demasiado largas ignoradas'}.`);
  const unreadable = stats.unreadable + stats.unreadable_dirs;
  if (unreadable) out.push(`Aviso: ${format(unreadable)} ${unreadable === 1 ? 'fichero o carpeta sin poder leer' : 'ficheros o carpetas sin poder leer'}.`);
  return out.join('\n');
}

/** omk usage. Devuelve el código de salida. */
async function main(args, env = process.env, write = (text) => process.stdout.write(text)) {
  let opts;
  try {
    opts = parseArgs(args);
  } catch (e) {
    process.stderr.write(`omk usage: ${e.message}\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    write(HELP);
    return 0;
  }
  let since = null;
  try {
    since = opts.since ? parseSince(opts.since) : null;
  } catch (e) {
    process.stderr.write(`omk usage: ${e.message}\n`);
    return 2;
  }
  const stats = { files: 0, unreadable: 0, unreadable_dirs: 0, corrupt: 0 };
  const agentsHome = env.AGENT_KIT_HOME || path.join(env.HOME || os.homedir(), '.agents');
  const threshold = opts.threshold || savedThreshold(agentsHome, stats);
  const collected = await collect(projectRoots(env, opts.dirs, stats), since, threshold, stats);
  // --session filtra antes de --top: la fila que se busca no se queda fuera del recorte.
  const rows = opts.session ? collected.filter((r) => r.sessionId.startsWith(opts.session)) : collected;
  rows.sort((a, b) => b.cache_read - a.cache_read || b.context - a.context);
  const totals = rows.reduce((sum, r) => {
    for (const field of ['messages', 'input', 'cache_read', 'cache_write', 'output']) sum[field] = add(sum[field], r[field]);
    sum.sessions++;
    if (r.over) sum.over++;
    return sum;
  }, { ...emptyTotals(), sessions: 0, over: 0 });
  // Con --session no hay recorte: la sesión pedida y sus subagentes salen enteros, pase lo que pase con --top.
  const top = opts.session ? Infinity : opts.top;
  const report = { rows, totals, stats, since: opts.since ? localDate(since) : null, threshold, top, projects: opts.projects };
  if (opts.json) {
    const publicRow = (r) => {
      const out = { ...r };
      delete out.sessionId; // solo el id corto sale
      if (!opts.projects) delete out.project;
      return out;
    };
    write(`${JSON.stringify({
      since: report.since,
      threshold,
      totals,
      sessions: rows.slice(0, top).map(publicRow),
      skipped: { corrupt_lines: stats.corrupt, unreadable_files: stats.unreadable, unreadable_dirs: stats.unreadable_dirs },
    }, null, 2)}\n`);
  } else {
    write(`${render(report)}\n`);
  }
  return 0;
}

module.exports = { main, parseSince, savedThreshold, DEFAULT_THRESHOLD, HELP };
