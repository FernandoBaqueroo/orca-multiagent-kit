// Hooks de Claude Code del kit. Los de templates/claude-settings.json recuerdan la puerta de reparto en
// cada mensaje y al aprobar un plan; van en la configuración global y en la de cada proyecto. En la
// global va además la puerta obligatoria (hooks/orca-gate.cjs, instalada en ~/.agents/hooks): deniega
// editar hasta que el veredicto de la skill orca esté en el chat y, si reparte, hasta que la persona
// responda al plan. Se fusionan en un settings.json que ya existe sin tocar nada más: solo se añaden o
// se ponen al día las entradas marcadas con el nombre del kit.
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Herramientas que la puerta vigila: las de edición, las de shell y las que lanzan subagentes.
const GATE_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Agent|Task';
const GATE_TIMEOUT_S = 10;
// Aviso de versión nueva al abrir (startup) o retomar (resume) una sesión: no al limpiar ni compactar.
// La consulta (hooks/omk-notice.cjs) corta a los 6 s; el hook, a los 10.
const SESSION_MATCHER = 'startup|resume';
const SESSION_TIMEOUT_S = 10;
// La ruta va entre comillas dobles en una orden que ejecutan bash o PowerShell: nada que expandan.
const SAFE_PATH = /^[\w .:/()+@~-]+$/;

const KIT_MARK = '[Orca Multiagent Kit]';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isKitHook = (hook) => isObject(hook) && typeof hook.command === 'string' && hook.command.includes(KIT_MARK);

/**
 * La carpeta de configuración de Claude Code, como la resuelve install.sh: CLAUDE_CONFIG_DIR, salvo
 * que sea un perfil que gestiona la app Orca (importa ~/.claude y no se toca).
 */
function claudeDir(env = process.env, home = env.HOME || os.homedir()) {
  const dir = env.CLAUDE_CONFIG_DIR;
  const orcaProfile = dir && (/[\\/]orca[\\/]claude-profiles[\\/]/i.test(dir) || dir === env.ORCA_CLAUDE_INJECTED_CONFIG_DIR);
  return dir && !orcaProfile ? dir : path.join(home, '.claude');
}

/**
 * `settings` con los hooks del kit de `template`. Devuelve `{ settings, changed }`, o `null` si la
 * clave `hooks` de `settings` no tiene la forma esperada (no se toca). Los hooks que no son del kit
 * se conservan tal cual, también dentro de una entrada compartida con uno del kit.
 */
function mergeKitHooks(settings, template) {
  const current = settings.hooks === undefined ? {} : settings.hooks;
  if (!isObject(current) || !isObject(template.hooks)) return null;
  const hooks = { ...current };
  let changed = false;
  for (const [event, entries] of Object.entries(template.hooks)) {
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) return null;
    const list = [...(hooks[event] || [])];
    for (const entry of entries) {
      const at = list.findIndex((existing) => isObject(existing) && (existing.matcher || '') === (entry.matcher || '')
        && Array.isArray(existing.hooks) && existing.hooks.some(isKitHook));
      if (at === -1) { list.push(entry); changed = true; continue; }
      const merged = { ...list[at], hooks: [...list[at].hooks.filter((hook) => !isKitHook(hook)), ...entry.hooks] };
      if (JSON.stringify(merged) !== JSON.stringify(list[at])) { list[at] = merged; changed = true; }
    }
    hooks[event] = list;
  }
  return { settings: { ...settings, hooks }, changed };
}

/**
 * La orden del hook de la puerta, o `null` si no hay con qué ejecutarla: `node` si está en el PATH
 * (Claude Code lo lanza desde su shell) o, con el ejecutable autónomo, el propio omk instalado.
 */
function gateCommand({ agentsHome, omkBinary = null, hasNode = nodeOnPath() }) {
  const script = path.join(agentsHome, 'hooks', 'orca-gate.cjs').split(path.sep).join('/');
  if (hasNode && SAFE_PATH.test(script)) return `node "${script}" "${KIT_MARK}"`;
  const binary = omkBinary && omkBinary.split(path.sep).join('/');
  if (binary && SAFE_PATH.test(binary)) return `"${binary}" gate hook "${KIT_MARK}"`;
  return null;
}

function nodeOnPath() {
  // Desde la carpeta de usuario: en Windows, una orden sin ruta se busca primero en la carpeta de trabajo.
  const r = spawnSync(process.platform === 'win32' ? 'node.exe' : 'node', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15000, cwd: os.homedir() });
  return r.status === 0 && /^v\d+/.test((r.stdout || '').trim());
}

/**
 * La orden del hook SessionStart (el aviso de versión), o `null` si no hay con qué ejecutarla. Como la de
 * la puerta, no depende de dónde esté el kit (que puede ser una caché de npx, un clon o un worktree que se
 * borra): `node` (del PATH, desde la shell de Claude Code) con el lanzador que install.sh copia a
 * ~/.agents/hooks, o el propio omk instalado si es el ejecutable autónomo. Va solo en la configuración
 * global: en cada proyecto saldría repetido.
 */
function sessionCommand({ agentsHome, omkBinary = null, hasNode = nodeOnPath() }) {
  const script = path.join(agentsHome, 'hooks', 'omk-notice.cjs').split(path.sep).join('/');
  if (hasNode && SAFE_PATH.test(script)) return `node "${script}" "${KIT_MARK}"`;
  const binary = omkBinary && omkBinary.split(path.sep).join('/');
  if (binary && SAFE_PATH.test(binary)) return `"${binary}" update --check "${KIT_MARK}"`;
  return null;
}

/** El motivo, en una frase, de que no haya orden para los hooks (`gateCommand` y `sessionCommand` fallan por lo mismo). */
const noCommandReason = (hasNode, omkBinary) => (!hasNode && !omkBinary
  ? 'Sin node en el PATH ni ejecutable de omk'
  : 'La ruta de ~/.agents (o la de omk) tiene caracteres que una orden de shell no admite (solo ASCII, espacios y . _ - + @ ~ ( ) : /)');

const sessionEntry = (command) => ({ matcher: SESSION_MATCHER, hooks: [{ type: 'command', command, timeout: SESSION_TIMEOUT_S }] });

/** Quita de `settings` los hooks del kit de los eventos `events` (y las entradas que se quedan vacías). */
function removeKitHooks(settings, events) {
  if (!isObject(settings.hooks)) return { settings, changed: false };
  const hooks = { ...settings.hooks };
  let changed = false;
  for (const event of events) {
    if (!Array.isArray(hooks[event])) continue;
    const list = [];
    for (const entry of hooks[event]) {
      if (!isObject(entry) || !Array.isArray(entry.hooks) || !entry.hooks.some(isKitHook)) { list.push(entry); continue; }
      changed = true;
      const rest = entry.hooks.filter((hook) => !isKitHook(hook));
      if (rest.length > 0) list.push({ ...entry, hooks: rest });
    }
    if (list.length > 0) hooks[event] = list;
    else delete hooks[event];
  }
  return { settings: { ...settings, hooks }, changed };
}

/**
 * La plantilla de la configuración global: la del proyecto más la puerta en UserPromptSubmit,
 * PreToolUse y PostToolUse (si hay `command`) y el aviso de versión en SessionStart (si hay `session`).
 */
function globalTemplate(template, command, session = null) {
  const hooks = JSON.parse(JSON.stringify(template.hooks));
  if (command) {
    const gate = { type: 'command', command, timeout: GATE_TIMEOUT_S };
    const prompt = (hooks.UserPromptSubmit || []).find((entry) => !entry.matcher);
    if (prompt) prompt.hooks.push(gate);
    else hooks.UserPromptSubmit = [...(hooks.UserPromptSubmit || []), { hooks: [gate] }];
    hooks.PreToolUse = [...(hooks.PreToolUse || []), { matcher: GATE_MATCHER, hooks: [gate] }];
    // Cuándo se carga la skill orca: Skill es poco frecuente, así que este hook no frena el trabajo normal.
    hooks.PostToolUse = [...(hooks.PostToolUse || []), { matcher: 'Skill', hooks: [gate] }];
  }
  if (session) hooks.SessionStart = [...(hooks.SessionStart || []), sessionEntry(session)];
  return { ...template, hooks };
}

/**
 * Deja en `file` los hooks del kit de `template` (el objeto de la plantilla). Devuelve qué pasó:
 * 'created' (no existía y `create`), 'missing' (no existía), 'added' / 'removed' / 'current' (ya estaban
 * al día), 'invalid' (no es un JSON con la forma esperada) o 'link' (es un enlace, p. ej. de un gestor de
 * dotfiles): en esos dos no se toca. `remove` son eventos de los que se quitan los hooks del kit (sin
 * tocar los del usuario). `backup(file)` se llama antes de escribir sobre un fichero que ya existía; se
 * escribe como budget.js (temporal, modo conservado, reintento de EPERM/EBUSY).
 */
function syncClaudeHooks(file, template, { dryRun = false, create = false, backup = null, remove = [] } = {}) {
  const { writeAtomic, lstatRegular } = require('./budget');
  try {
    lstatRegular(file);
  } catch (e) {
    if (e.code === 'ENOTREGULAR') return 'link';
    throw e;
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (!create) return 'missing';
    if (!dryRun) writeAtomic(file, `${JSON.stringify({ hooks: template.hooks }, null, 2)}\n`);
    return 'created';
  }
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    // Un settings.json que no es JSON válido no lo arregla el kit: se deja como está y se avisa.
    return 'invalid';
  }
  if (!isObject(settings)) return 'invalid';
  const merged = mergeKitHooks(settings, template);
  if (merged === null) return 'invalid';
  const removed = removeKitHooks(merged.settings, remove);
  if (!merged.changed && !removed.changed) return 'current';
  if (!dryRun) {
    if (backup) backup(file);
    writeAtomic(file, `${JSON.stringify(removed.settings, null, 2)}\n`);
  }
  return merged.changed ? 'added' : 'removed';
}

/**
 * omk update --notify on|off: pone (`on`) o quita (`off`) el hook SessionStart del kit en la configuración
 * global de Claude Code, sin tocar nada más. Devuelve 'added', 'removed', 'current', 'invalid', 'link',
 * 'unsafe' (no hay ruta segura para la orden), 'nolauncher' (el lanzador o el omk instalado no existe: no se
 * repone el hook) o 'none' (no hay configuración de Claude Code).
 */
function setSessionHook({ agentsHome, omkBinary = null, on, dryRun = false }) {
  const dir = claudeDir();
  if (!fs.existsSync(dir)) return 'none';
  const command = on ? sessionCommand({ agentsHome, omkBinary }) : null;
  if (on && command === null) return 'unsafe';
  // Reponer una orden que apunta a algo que no está daría un «hook failed» en cada sesión.
  if (on && !fs.existsSync(command.startsWith('node ') ? path.join(agentsHome, 'hooks', 'omk-notice.cjs') : omkBinary)) return 'nolauncher';
  const { makeBackup } = require('./backup');
  const { backup } = makeBackup(agentsHome);
  const hooks = on ? { SessionStart: [sessionEntry(command)] } : {};
  return syncClaudeHooks(path.join(dir, 'settings.json'), { hooks }, { dryRun, create: false, backup, remove: on ? [] : ['SessionStart'] });
}

/**
 * Pone los hooks de reparto en la configuración global de Claude Code (`global`) y en la del
 * proyecto, si tiene `.claude/settings.json`. Sin Claude Code no hace ni dice nada. Devuelve
 * `false` solo si algo falló. `OMK_NO_HOOKS=1` (o `--no-hooks`, que llega como `skip`) lo desactiva.
 */
function applyHooks({ kit, agentsHome, project = null, global = true, dryRun = false, skip = false, omkBinary = null }) {
  if (skip || process.env.OMK_NO_HOOKS === '1') return true;
  const { c, sym } = require('./ui');
  const { makeBackup } = require('./backup');
  const out = (s = '') => process.stdout.write(s + '\n');
  const template = JSON.parse(fs.readFileSync(path.join(kit, 'templates', 'claude-settings.json'), 'utf8'));
  const targets = [];
  const dir = claudeDir();
  let gateMissing = false;
  let reason = '';
  // Quien apagó el aviso con --notify off no lo vuelve a tener: ni se pone ni se deja el que hubiera.
  const notify = require(path.join(__dirname, '..', 'hooks', 'omk-notice.cjs')).readState(agentsHome).notify;
  if (global && fs.existsSync(dir)) {
    const hasNode = nodeOnPath();
    const command = gateCommand({ agentsHome, omkBinary, hasNode });
    const session = notify ? sessionCommand({ agentsHome, omkBinary, hasNode }) : null;
    gateMissing = command === null;
    reason = gateMissing ? noCommandReason(hasNode, omkBinary) : '';
    targets.push({ file: path.join(dir, 'settings.json'), label: 'Claude Code', create: true, template: globalTemplate(template, command, session), remove: notify ? [] : ['SessionStart'] });
  }
  if (project && fs.existsSync(path.join(project, '.claude', 'settings.json'))) {
    targets.push({ file: path.join(project, '.claude', 'settings.json'), label: `Proyecto ${path.basename(project)}`, create: false, template });
  }
  if (targets.length === 0) return true;
  const { stamp, backup } = makeBackup(agentsHome);
  let good = true;
  let touched = false;
  out();
  out(`  ${c.lime('◆')} ${c.bold('Puerta de reparto en Claude Code')}`);
  for (const { file, label, create, template: wanted, remove } of targets) {
    let result;
    try {
      result = syncClaudeHooks(file, wanted, { dryRun, create, backup, remove });
    } catch (e) {
      out(`  ${sym.fail} ${c.red(`${label}: no pude poner los hooks en ${file} (${e.message})`)}`);
      good = false;
      continue;
    }
    if (result === 'current') out(`  ${sym.ok} ${label}: hooks de reparto al día`);
    else if (result === 'invalid') {
      out(`  ${sym.warn} ${label}: ${file} no es un JSON con la forma esperada: no lo toco`);
      out(`      ${sym.todo} Copia a mano la clave "hooks" de ~/.agents/templates/claude-settings.json.`);
    } else if (result === 'link') {
      out(`  ${sym.warn} ${label}: ${file} es un enlace, no un fichero normal: no lo toco`);
      out(`      ${sym.todo} Copia a mano la clave "hooks" de ~/.agents/templates/claude-settings.json.`);
    } else {
      touched = touched || result === 'added' || result === 'removed';
      out(`  ${sym.ok} ${label}: hooks de reparto ${dryRun ? 'se añadirían a' : 'en'} ${file}`);
    }
  }
  out(`      ${sym.info} ${c.grey('Recuerdan en cada mensaje y al aprobar un plan que un trabajo con 2 o más entregables pasa por la skill orca; en la configuración global, además, no dejan editar hasta que su veredicto esté en el chat y, si reparte, hasta que respondas al plan.')}`);
  if (gateMissing) out(`  ${sym.warn} ${reason}: la puerta obligatoria y el aviso de versión nueva no se instalan, solo los recordatorios.`);
  else if (notify) out(`      ${sym.info} ${c.grey('Al abrir una sesión, el hook SessionStart avisa si hay una versión nueva del kit (una consulta al día). Apagarlo: omk update --notify off.')}`);
  else out(`      ${sym.info} ${c.grey('El aviso de versión nueva está apagado (omk update --notify on para volver a ponerlo).')}`);
  out(`      ${sym.info} ${c.grey('Apagar solo la puerta obligatoria: omk gate off (u OMK_NO_GATE=1).')}`);
  out(`      ${sym.info} ${c.grey('Para que omk no los ponga: OMK_NO_HOOKS=1 (o --no-hooks) y bórralos de settings.json.')}`);
  if (touched && !dryRun) out(`      ${sym.info} ${c.grey(`Copia anterior: omk restore ${stamp}`)}`);
  return good;
}

module.exports = { KIT_MARK, GATE_MATCHER, claudeDir, gateCommand, sessionCommand, globalTemplate, mergeKitHooks, removeKitHooks, syncClaudeHooks, setSessionHook, applyHooks };
