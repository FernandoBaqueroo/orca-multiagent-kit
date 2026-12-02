// omk budget: la configuración de consumo. Enseña y cambia, siempre con tu «sí» y una copia antes de
// escribir, lo que más tokens gasta: el modelo y el esfuerzo de Claude Code (settings.json global y, si
// lo pides, los perfiles de Orca), los workers simultáneos y las capturas por revisión visual
// (ORCHESTRATION.md del proyecto) y el umbral de conversación larga (~/.agents/budget.json).
// Nunca impone ni pisa en silencio el modelo del usuario: solo propone. Lo recomendado es 2 workers,
// 10 capturas, 150.000 tokens de historial y un modelo sin «[1m]» (contexto de 1M: cada mensaje relee
// mucho más historial).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeBackup } = require('./backup');
const { claudeDir } = require('./hooks');
const { c, sym } = require('./ui');

const RECOMMENDED = { maxWorkers: 2, maxShots: 10, threshold: 150000 };
// Alias de modelo de la documentación de Claude Code (model-config) sin el sufijo «[1m]».
const MODELS = ['opus', 'sonnet', 'haiku'];
// Valores de «effortLevel» en settings.json según la referencia de ajustes de Claude Code
// (code.claude.com/docs/en/settings-reference). «max» solo vale por sesión: no se escribe.
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const LIMITS = { maxWorkers: [1, 16], maxShots: [1, 100], threshold: [10000, 2000000] };
const ONE_M = /\[1m\]/gi;
const STRIP = Symbol('strip');
const ASK_TIMEOUT_MS = 10 * 60 * 1000;

const WORKERS_LINE = /^(\s*- Máximo de workers simultáneos:)[ \t]*(.*?)([ \t]*<!--.*-->)?[ \t]*$/;
const SHOTS_LINE = /^(\s*- Capturas por revisión visual:)[ \t]*(.*?)([ \t]*<!--.*-->)?[ \t]*$/;

const HELP = `Uso:
  omk budget [--file ruta]           Enseña los valores de consumo y marca lo que se sale de lo recomendado
  omk budget set [opciones]          Cambia valores (enseña el cambio, pide «sí» y hace copia antes de escribir)
    --model opus|sonnet|haiku        Modelo por defecto de Claude Code (sin «[1m]»)
    --effort low|medium|high|xhigh   Esfuerzo por defecto (effortLevel de settings.json)
    --max-workers <n>                Máximo de workers simultáneos (ORCHESTRATION.md)
    --max-shots <n>                  Capturas por revisión visual (ORCHESTRATION.md)
    --threshold <tokens>             Aviso de conversación larga, en tokens de historial (~/.agents/budget.json)
    --profiles                       Aplica también el modelo y el esfuerzo a los perfiles de Orca
                                     (y quita su «[1m]»)
    --yes                            No preguntar (obligatorio sin terminal)
    --file <ruta>                    Otro ORCHESTRATION.md (por defecto, el de la carpeta actual)
  omk budget recomendado [--profiles] [--yes] [--file ruta]
                                     Propone modelo sin «[1m]», ${RECOMMENDED.maxWorkers} workers, ${RECOMMENDED.maxShots} capturas y ${RECOMMENDED.threshold} tokens, y aplica con «sí»`;

class BudgetError extends Error {}

const out = (s = '') => process.stdout.write(s + '\n');
const ok = (s) => out(`  ${sym.ok} ${s}`);
const warn = (s) => out(`  ${sym.warn} ${s}`);
const fail = (s) => out(`  ${sym.fail} ${c.red(s)}`);
const todo = (s) => out(`      ${sym.todo} ${s}`);
const detail = (s) => out(`      ${sym.info} ${c.grey(s)}`);
const heading = (s) => { out(); out(`  ${c.lime('◆')} ${c.bold(s)}`); };

// Lo que viene de ficheros ajenos (valores, nombres de perfil) se muestra sin caracteres de control.
const safe = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
const has1m = (model) => typeof model === 'string' && /\[1m\]/i.test(model);
const strip1m = (model) => model.replace(ONE_M, '').trim();
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const home = (env = process.env) => env.HOME || os.homedir();
const shortPath = (file, env = process.env) => {
  const h = home(env);
  const rel = path.relative(h, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join('/')}` : file;
};

/** La carpeta de los perfiles de Claude Code que gestiona Orca (<datos de Orca>/claude-profiles). */
function profilesRoot(env = process.env, platform = process.platform) {
  if (env.OMK_ORCA_PROFILES) return path.resolve(env.OMK_ORCA_PROFILES);
  const h = home(env);
  if (platform === 'win32') return path.join(env.APPDATA || path.join(h, 'AppData', 'Roaming'), 'orca', 'claude-profiles');
  if (platform === 'darwin') return path.join(h, 'Library', 'Application Support', 'orca', 'claude-profiles');
  return path.join(env.XDG_CONFIG_HOME || path.join(h, '.config'), 'orca', 'claude-profiles');
}

// ------------------------------------------------------------------------------------- lectura

/** Un fichero JSON de configuración: `{ file, exists, data, error }` (data es `{}` si no existe o no sirve). */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { file, exists: false, data: {}, error: null };
    return { file, exists: true, data: {}, error: e.message };
  }
  try {
    const data = JSON.parse(text);
    if (!isObject(data)) return { file, exists: true, data: {}, error: 'no es un objeto JSON' };
    return { file, exists: true, data, error: null };
  } catch (e) {
    return { file, exists: true, data: {}, error: `no es JSON válido (${e.message})` };
  }
}

/** ORCHESTRATION.md: sus líneas de workers y de capturas (`null` = sin número, o sea, sin tope). */
function readOrchestration(file) {
  if (!file) return { file: null, exists: false, workers: null, shots: null, hasWorkers: false, hasShots: false };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { file, exists: false, workers: null, shots: null, hasWorkers: false, hasShots: false };
    throw e;
  }
  const lines = text.split(/\r?\n/);
  const find = (re) => {
    const line = lines.map((l) => re.exec(l)).find(Boolean);
    if (!line) return { has: false, value: null };
    const n = /^(\d+)(?!\S)/.exec(line[2]);
    return { has: true, value: n ? Number(n[1]) : null };
  };
  const w = find(WORKERS_LINE);
  const s = find(SHOTS_LINE);
  return { file, exists: true, workers: w.value, shots: s.value, hasWorkers: w.has, hasShots: s.has };
}

/**
 * Lo que hay hoy: modelo y esfuerzo de Claude Code (global y perfiles de Orca), ORCHESTRATION.md y
 * umbral. `orchFile: null` = sin proyecto.
 */
function readState({ orchFile = null, agentsHome, env = process.env }) {
  const global = readJson(path.join(claudeDir(env), 'settings.json'));
  const root = profilesRoot(env);
  let ids = [];
  try {
    ids = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const profiles = ids
    .map((id) => ({ id, ...readJson(path.join(root, id, 'home', 'settings.json')) }))
    .filter((p) => p.exists);
  const budget = readJson(path.join(agentsHome, 'budget.json'));
  const raw = budget.data.threshold;
  return {
    global, profiles, orch: readOrchestration(orchFile), budget,
    threshold: Number.isInteger(raw) && raw > 0 ? raw : null,
  };
}

/** Lo que se sale de lo recomendado: `{ id, text }`. Es lo que avisa verify y lo que proponen setup, install y update. */
function findings(state) {
  const list = [];
  if (has1m(state.global.data.model)) list.push({ id: 'global-1m', text: `~/.claude/settings.json: el modelo «${safe(state.global.data.model)}» lleva «[1m]» (contexto de 1M: cada mensaje relee mucho más historial)` });
  for (const p of state.profiles) {
    if (has1m(p.data.model)) list.push({ id: `profile-1m-${p.id}`, text: `perfil de Orca ${safe(p.id.slice(0, 8))}: el modelo «${safe(p.data.model)}» lleva «[1m]» (contexto de 1M: cada mensaje relee mucho más historial)` });
  }
  if (state.orch.exists && state.orch.hasWorkers && state.orch.workers > RECOMMENDED.maxWorkers) {
    list.push({ id: 'workers', text: `ORCHESTRATION.md: ${state.orch.workers} workers simultáneos (recomendado ${RECOMMENDED.maxWorkers})` });
  }
  if (state.orch.exists && state.orch.shots === null) {
    list.push({ id: 'shots', text: `ORCHESTRATION.md: capturas por revisión visual sin tope (recomendado ${RECOMMENDED.maxShots})` });
  }
  if (state.threshold === null) list.push({ id: 'threshold', text: `sin umbral de conversación larga en ~/.agents/budget.json (recomendado ${RECOMMENDED.threshold} tokens)` });
  return list;
}

/** Los avisos de verify: lo mismo que `findings`, como texto. */
function verifyWarnings({ orchFile = null, agentsHome, env = process.env }) {
  try {
    return findings(readState({ orchFile, agentsHome, env })).map((f) => f.text);
  } catch (e) {
    return [`no pude comprobar el consumo (${e.message})`];
  }
}

// --------------------------------------------------------------------------------- cambios

/**
 * Lo que `wanted` cambia de verdad. `wanted`: model (alias o STRIP), effort, maxWorkers, maxShots,
 * threshold. Los perfiles de Orca solo entran con `profiles`. Devuelve `{ changes, notes }`: cada
 * cambio lleva fichero, etiqueta, valor actual y nuevo; las notas dicen lo que no se puede cambiar.
 */
function buildChanges(state, wanted, { profiles = false } = {}) {
  const changes = [];
  const notes = [];
  const targets = [{ label: 'Claude Code', st: state.global, create: true }];
  if (profiles) for (const p of state.profiles) targets.push({ label: `perfil de Orca ${safe(p.id.slice(0, 8))}`, st: p, create: false });

  for (const [field, key, label] of [['model', 'model', 'modelo'], ['effort', 'effortLevel', 'esfuerzo']]) {
    if (wanted[field] === undefined) continue;
    for (const t of targets) {
      const from = t.st.data[key];
      const to = wanted[field] === STRIP ? (typeof from === 'string' && has1m(from) ? strip1m(from) : from) : wanted[field];
      if (to === undefined || to === from) continue;
      if (t.st.error) { notes.push(`${shortPath(t.st.file)} ${t.st.error}: no lo toco`); continue; }
      changes.push({ kind: 'json', file: t.st.file, where: t.label, label, key, from, to });
    }
  }

  const { orch } = state;
  if (wanted.maxWorkers !== undefined || wanted.maxShots !== undefined) {
    if (!orch.file || !orch.exists) {
      notes.push(`no hay ORCHESTRATION.md${orch.file ? ` en ${orch.file}` : ' en esta carpeta'}: workers y capturas se omiten (omk init lo prepara)`);
    } else if (!orch.hasWorkers) {
      notes.push('ORCHESTRATION.md no tiene la línea «Máximo de workers simultáneos»: omk update la añade');
    } else {
      if (wanted.maxWorkers !== undefined && wanted.maxWorkers !== orch.workers) {
        changes.push({ kind: 'orch', file: orch.file, where: 'ORCHESTRATION.md', label: 'workers a la vez', line: WORKERS_LINE, from: orch.workers, to: wanted.maxWorkers });
      }
      if (wanted.maxShots !== undefined && wanted.maxShots !== orch.shots) {
        changes.push({ kind: 'orch', file: orch.file, where: 'ORCHESTRATION.md', label: 'capturas por revisión', line: SHOTS_LINE, from: orch.shots, to: wanted.maxShots });
      }
    }
  }

  if (wanted.threshold !== undefined && wanted.threshold !== state.threshold) {
    if (state.budget.error) notes.push(`${shortPath(state.budget.file)} ${state.budget.error}: no lo toco`);
    else changes.push({ kind: 'json', file: state.budget.file, where: '~/.agents/budget.json', label: 'umbral de conversación', key: 'threshold', from: state.threshold === null ? undefined : state.threshold, to: wanted.threshold });
  }
  return { changes, notes };
}

/** Lo que propone setup/install/update: solo lo que está peor que lo recomendado, sin perfiles de Orca. */
function proposalWanted(state) {
  const ids = new Set(findings(state).map((f) => f.id));
  const wanted = {};
  if (ids.has('global-1m')) wanted.model = STRIP;
  if (ids.has('workers')) wanted.maxWorkers = RECOMMENDED.maxWorkers;
  if (ids.has('shots')) wanted.maxShots = RECOMMENDED.maxShots;
  if (ids.has('threshold')) wanted.threshold = RECOMMENDED.threshold;
  return wanted;
}

const show = (v) => (v === undefined || v === null ? c.grey('sin definir') : safe(v));

function printChanges(changes) {
  for (const ch of changes) out(`      ${sym.add} ${ch.label.padEnd(24)} ${c.grey(ch.where)}  ${show(ch.from)} → ${c.lime(String(ch.to))}`);
}

function writeAtomic(file, text) {
  const tmp = `${file}.omk-${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text, { flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Cambia el valor de la línea `re` (o, si falta la de capturas, la añade tras la de workers) conservando comentario y finales de línea. */
function editLine(text, re, value) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => re.test(l));
  if (at !== -1) {
    const m = re.exec(lines[at]);
    lines[at] = `${m[1]} ${value}${m[3] || ''}`;
  } else {
    const after = lines.findIndex((l) => WORKERS_LINE.test(l));
    lines.splice(after + 1, 0, `- Capturas por revisión visual: ${value}`);
  }
  return lines.join(eol);
}

/** Escribe los cambios: una copia de cada fichero que ya existía y escritura atómica, fichero a fichero. Devuelve la fecha de la copia. */
function applyChanges(changes, agentsHome) {
  const { stamp, backup } = makeBackup(agentsHome);
  const byFile = new Map();
  for (const ch of changes) byFile.set(ch.file, [...(byFile.get(ch.file) || []), ch]);
  let backed = false;
  for (const [file, list] of byFile) {
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    let next;
    if (list[0].kind === 'json') {
      const data = text === null ? {} : JSON.parse(text);
      for (const ch of list) data[ch.key] = ch.to;
      next = `${JSON.stringify(data, null, 2)}\n`;
    } else {
      next = text;
      for (const ch of list) next = editLine(next, ch.line, ch.to);
    }
    if (text !== null) { backup(file); backed = true; }
    writeAtomic(file, next);
  }
  return backed ? stamp : null;
}

// ------------------------------------------------------------------------------------ vista

function view(state, orchFile) {
  const ids = new Set(findings(state).map((f) => f.id));
  const row = (label, value, mark, hint) => out(`    ${c.grey(label.padEnd(22))} ${String(value).padEnd(16)} ${mark}${hint ? ` ${c.grey(hint)}` : ''}`);
  const good = sym.ok;
  const bad = sym.warn;
  heading('Consumo · omk budget');
  out(`    ${c.bold('Claude Code')} ${c.grey(shortPath(state.global.file))}${state.global.error ? c.red(` ${state.global.error}`) : ''}`);
  const model = state.global.data.model;
  row('modelo', show(model), ids.has('global-1m') ? bad : good, ids.has('global-1m') ? `«[1m]»: recomendado ${safe(strip1m(model))}` : '');
  row('esfuerzo', show(state.global.data.effortLevel), sym.info, 'sin valor recomendado');
  if (state.profiles.length) {
    out(`    ${c.bold('Perfiles de Orca')} ${c.grey(`(${state.profiles.length})`)}`);
    for (const p of state.profiles) {
      const flagged = ids.has(`profile-1m-${p.id}`);
      row(`${safe(p.id.slice(0, 8))} modelo`, show(p.data.model), flagged ? bad : good, flagged ? `«[1m]»: omk budget set --profiles (quita «[1m]»)` : '');
      if (p.data.effortLevel !== undefined) row(`${safe(p.id.slice(0, 8))} esfuerzo`, safe(p.data.effortLevel), sym.info, '');
    }
  }
  out(`    ${c.bold('Proyecto')} ${c.grey(orchFile ? shortPath(orchFile) : 'sin ORCHESTRATION.md')}`);
  if (!state.orch.exists) {
    detail('no hay ORCHESTRATION.md en esta carpeta: workers y capturas no se pueden ver (omk init lo prepara)');
  } else {
    row('workers a la vez', state.orch.hasWorkers ? show(state.orch.workers) : 'sin línea', ids.has('workers') ? bad : good, ids.has('workers') ? `recomendado ${RECOMMENDED.maxWorkers}` : '');
    row('capturas por revisión', state.orch.shots === null ? 'sin tope' : state.orch.shots, ids.has('shots') ? bad : good, ids.has('shots') ? `recomendado ${RECOMMENDED.maxShots}` : '');
  }
  out(`    ${c.bold('Kit')} ${c.grey(shortPath(state.budget.file))}${state.budget.error ? c.red(` ${state.budget.error}`) : ''}`);
  row('umbral (tokens)', state.threshold === null ? 'sin definir' : state.threshold, ids.has('threshold') ? bad : good, ids.has('threshold') ? `recomendado ${RECOMMENDED.threshold}` : '');
  out();
  if (ids.size) {
    warn(`${ids.size} ${ids.size === 1 ? 'valor se sale' : 'valores se salen'} de lo recomendado. Proponer todos: ${c.lime('omk budget recomendado')}`);
  } else ok('Todo dentro de lo recomendado');
  out();
}

// ------------------------------------------------------------------------------- argumentos

function intOption(name, text, [min, max]) {
  if (!/^\d{1,9}$/.test(text)) throw new BudgetError(`${name}: «${text}» no es un número entero`);
  const n = Number(text);
  if (n < min || n > max) throw new BudgetError(`${name}: ${n} fuera de rango (${min}–${max})`);
  return n;
}

function parseArgs(args) {
  const [first, ...more] = args;
  const action = first === 'set' || first === 'recomendado' ? first : 'show';
  const list = action === 'show' ? args : more;
  const opts = { action, file: null, yes: false, profiles: false, wanted: {} };
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    const value = () => {
      const next = list[i + 1];
      if (next === undefined || next.startsWith('--')) throw new BudgetError(`falta el valor de ${arg}`);
      i += 1;
      return next;
    };
    if (arg === '--file') opts.file = value();
    else if (action === 'show') throw new BudgetError(`opción desconocida para omk budget: ${arg}\n${HELP}`);
    else if (arg === '--yes' || arg === '-y') opts.yes = true;
    else if (arg === '--profiles') opts.profiles = true;
    else if (action === 'recomendado') throw new BudgetError(`opción desconocida para omk budget recomendado: ${arg}\n${HELP}`);
    else if (arg === '--model') {
      const model = value();
      if (!MODELS.includes(model)) throw new BudgetError(`--model: «${model}» no vale; usa ${MODELS.join(', ')} (sin «[1m]»)`);
      opts.wanted.model = model;
    } else if (arg === '--effort') {
      const effort = value();
      if (!EFFORTS.includes(effort)) throw new BudgetError(`--effort: «${effort}» no vale; los de Claude Code son ${EFFORTS.join(', ')}`);
      opts.wanted.effort = effort;
    } else if (arg === '--max-workers') opts.wanted.maxWorkers = intOption(arg, value(), LIMITS.maxWorkers);
    else if (arg === '--max-shots') opts.wanted.maxShots = intOption(arg, value(), LIMITS.maxShots);
    else if (arg === '--threshold') opts.wanted.threshold = intOption(arg, value(), LIMITS.threshold);
    else throw new BudgetError(`opción desconocida para omk budget set: ${arg}\n${HELP}`);
  }
  if (action === 'set' && Object.keys(opts.wanted).length === 0 && !opts.profiles) throw new BudgetError(`omk budget set: indica qué cambiar\n${HELP}`);
  return opts;
}

// ------------------------------------------------------------------------------- comandos

const defaultAsk = (question) => require('./setup').ask(question, { timeoutMs: ASK_TIMEOUT_MS });

/** Enseña los cambios, pide el «sí» (o lo da --yes) y escribe. Devuelve el código de salida. */
async function confirmAndApply({ changes, notes, yes, agentsHome, interactive, ask }) {
  for (const n of notes) warn(n);
  if (changes.length === 0) {
    ok('Sin cambios: ya está así');
    return notes.length ? 1 : 0;
  }
  heading('Cambios propuestos');
  printChanges(changes);
  if (!yes) {
    if (!interactive) {
      fail('Sin terminal interactivo no puedo pedirte el «sí»: no cambio nada. Repite con --yes para aplicarlo.');
      return 1;
    }
    if (!(await ask(`  ${sym.todo} ¿Aplico estos cambios? Haré una copia antes. [s/N] `))) {
      out();
      warn('No cambio nada.');
      return 1;
    }
  }
  const stamp = applyChanges(changes, agentsHome);
  ok(`${changes.length} ${changes.length === 1 ? 'cambio aplicado' : 'cambios aplicados'}`);
  if (stamp) detail(`Copia anterior: omk restore ${stamp}`);
  if (changes.some((ch) => ch.key === 'effortLevel')) detail('Los modelos más nuevos pueden ignorar «effortLevel» y tomar su esfuerzo propio: compruébalo con /effort en Claude Code.');
  return notes.length ? 1 : 0;
}

/** omk budget [set|recomendado]. Devuelve el código de salida. */
async function main(args, { cwd = process.cwd(), agentsHome, env = process.env, ask = defaultAsk, interactive = Boolean(process.stdin.isTTY) } = {}) {
  let opts;
  try {
    opts = parseArgs(args);
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    process.stderr.write(`omk budget: ${e.message}\n`);
    return 2;
  }
  const orchFile = opts.file ? path.resolve(cwd, opts.file) : path.join(cwd, 'ORCHESTRATION.md');
  const state = readState({ orchFile, agentsHome, env });
  if (opts.action === 'show') {
    view(state, orchFile);
    return 0;
  }

  const wanted = { ...opts.wanted };
  if (opts.action === 'recomendado') {
    Object.assign(wanted, { maxWorkers: RECOMMENDED.maxWorkers, maxShots: RECOMMENDED.maxShots, threshold: RECOMMENDED.threshold });
    if (has1m(state.global.data.model) || (opts.profiles && state.profiles.some((p) => has1m(p.data.model)))) wanted.model = STRIP;
  } else if (opts.profiles && wanted.model === undefined && state.profiles.some((p) => has1m(p.data.model))) {
    // --profiles sin --model: solo se quita el «[1m]» de los perfiles, sin elegir otro modelo.
    wanted.model = STRIP;
  }
  let { changes, notes } = buildChanges(state, wanted, { profiles: opts.profiles });

  // Sin --profiles, un «[1m]» en un perfil de Orca se ofrece aparte: es la configuración de otra app.
  const flagged = state.profiles.filter((p) => has1m(p.data.model));
  if (!opts.profiles && flagged.length) {
    const extra = buildChanges(state, { model: STRIP }, { profiles: true }).changes.filter((ch) => ch.where !== 'Claude Code');
    if (opts.yes || !interactive) {
      warn(`${flagged.length} ${flagged.length === 1 ? 'perfil de Orca lleva' : 'perfiles de Orca llevan'} «[1m]» y no se tocan sin --profiles.`);
    } else {
      out();
      warn(`${flagged.length} ${flagged.length === 1 ? 'perfil de Orca lleva' : 'perfiles de Orca llevan'} «[1m]» en el modelo (configuración de Orca, no del kit):`);
      printChanges(extra);
      if (await ask(`  ${sym.todo} ¿Corrijo también ${flagged.length === 1 ? 'ese perfil' : 'esos perfiles'}? Haré una copia antes. [s/N] `)) {
        changes = [...changes, ...extra.filter((ch) => !changes.some((x) => x.file === ch.file && x.key === ch.key))];
      }
    }
  }
  return confirmAndApply({ changes, notes, yes: opts.yes, agentsHome, interactive, ask });
}

/**
 * La propuesta de setup, install y update: lo que se sale de lo recomendado, con una pregunta [s/N].
 * Nunca aplica sin «sí»: con `yes` aplica; sin terminal solo avisa. No toca los perfiles de Orca
 * (omk budget set --profiles). `project` es la carpeta del proyecto del kit, si hay. Devuelve `false`
 * solo si fallo al escribir.
 */
async function propose({ agentsHome, project = null, yes = false, dryRun = false, env = process.env, ask = defaultAsk, interactive = Boolean(process.stdin.isTTY) }) {
  let state;
  try {
    state = readState({ orchFile: project ? path.join(project, 'ORCHESTRATION.md') : null, agentsHome, env });
  } catch (e) {
    warn(`No pude leer la configuración de consumo (${e.message})`);
    return true;
  }
  const wanted = proposalWanted(state);
  const { changes, notes } = buildChanges(state, wanted);
  const profile1m = state.profiles.filter((p) => has1m(p.data.model)).length;
  if (changes.length === 0 && notes.length === 0 && profile1m === 0) return true;
  heading('Consumo');
  for (const n of notes) warn(n);
  if (profile1m) {
    warn(`${profile1m} ${profile1m === 1 ? 'perfil de Orca lleva' : 'perfiles de Orca llevan'} «[1m]» en el modelo.`);
    todo('Corregirlo (con tu «sí» y copia): omk budget set --profiles');
  }
  if (changes.length === 0) return true;
  warn('Estos valores se salen de lo recomendado para gastar menos:');
  printChanges(changes);
  if (dryRun) {
    detail('Simulación: no se ha escrito nada.');
    return true;
  }
  if (!yes) {
    if (!interactive) {
      detail('Sin terminal interactivo no cambio nada. Cuando quieras: omk budget recomendado');
      return true;
    }
    if (!(await ask(`  ${sym.todo} ¿Aplico estos valores? Haré una copia antes. [s/N] `))) {
      detail('No cambio nada. Cuando quieras: omk budget recomendado');
      return true;
    }
  }
  try {
    const stamp = applyChanges(changes, agentsHome);
    ok(`${changes.length} ${changes.length === 1 ? 'valor puesto' : 'valores puestos'} en lo recomendado`);
    if (stamp) detail(`Copia anterior: omk restore ${stamp}`);
    return true;
  } catch (e) {
    fail(`No pude escribir la configuración de consumo (${e.message})`);
    return false;
  }
}

module.exports = {
  RECOMMENDED, MODELS, EFFORTS, STRIP, HELP, profilesRoot, readState, findings, verifyWarnings, buildChanges, applyChanges,
  parseArgs, main, propose,
};
