// La oficina de bots de Orca: comprueba, en solo lectura, si el equipo de bots del kit (el shogun y los
// bots por clan) existe en esta máquina. Habla con Orca solo por `orca bot list --json`, con argumentos
// fijos, sin shell, con tiempo límite corto, y nunca crea nada: si falta, dice cómo montarla.
// Nunca lanza una excepción ni cambia el código de salida de setup, update ni verify.
'use strict';

const { spawnSync } = require('node:child_process');
const orcaCli = require('./orca');

// Los argumentos son fijos: nada del usuario llega a la orden.
const ARGS = ['bot', 'list', '--json'];
const TIMEOUT_MS = 5000;
const ORCHESTRATOR = 'shogun';
// Los 14 bots de la oficina (skill `oficina`, references/montaje.md): el shogun, el estratega y uno por clan.
// Los demás nombres del prompt son roles de workers, no bots. Solo sirve para contar; lo que decide si la
// oficina «existe» es el orquestador.
const TEAM = [
  'shogun', 'gunshi-estrategia', 'mirai', 'hikari', 'daiku', 'oni', 'kaze',
  'koe', 'akindo', 'hashi', 'zeni', 'okite', 'nakama', 'banto',
];
const HOW = 'Para montarla, pídele al shogun (o a tu agente en Orca) «crea la oficina de bots» o crea los bots a mano con la app de Orca; omk no crea nada.';
const UNKNOWN_COMMAND = /unknown command|unrecognized|invalid command|no such command|not a (valid )?command/i;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** ¿Es este bot el orquestador? Por nombre, o porque su descripción empieza diciendo que es el shogun. */
function isOrchestrator(bot) {
  const name = typeof bot.name === 'string' ? bot.name.trim().toLowerCase() : '';
  const text = typeof bot.specialty === 'string' ? bot.specialty.trim() : '';
  return name === ORCHESTRATOR || /^(soy (el|la) )?shogun\b/i.test(text);
}

/**
 * Qué puesto de la oficina ocupa un bot, o null. Cuenta por su nombre o, si se llama de otra forma, porque su
 * descripción empieza diciendo su clan (`Clan Oni (calidad)…`) o que es el estratega.
 */
function slotOf(bot) {
  if (isOrchestrator(bot)) return ORCHESTRATOR;
  const name = typeof bot.name === 'string' ? bot.name.trim().toLowerCase() : '';
  const text = typeof bot.specialty === 'string' ? bot.specialty.trim() : '';
  if (name === 'gunshi' || /^(clan dirección, )?estratega\b/i.test(text)) return 'gunshi-estrategia';
  if (TEAM.includes(name)) return name;
  const clan = text.match(/^clan (\p{L}+)/iu);
  return clan && TEAM.includes(clan[1].toLowerCase()) ? clan[1].toLowerCase() : null;
}

/** Cuántos de los 14 puestos de la oficina están cubiertos. */
function countTeam(bots) {
  const slots = new Set(bots.map(slotOf).filter(Boolean));
  return { present: slots.size, total: TEAM.length };
}

/** Ejecuta `orca bot list --json` con la primera candidata que exista. Devuelve el resultado de spawnSync o un estado. */
function runList(env, run, timeoutMs) {
  for (const file of orcaCli.candidates(env)) {
    if (!orcaCli.isFile(file)) continue;
    const r = orcaCli.launch(orcaCli.commandFor(file), ARGS, { run, timeout: timeoutMs, maxBuffer: 1024 * 1024, env });
    if (r.error && r.error.code === 'ENOENT') continue;
    return r;
  }
  return null;
}

/**
 * Estado de la oficina:
 *  - `present`: está el orquestador (y se cuenta el resto del equipo).
 *  - `absent`: Orca responde y no hay orquestador.
 *  - `no-orca`: no hay CLI de Orca.
 *  - `no-bots`: este Orca no tiene la función de bots (versión antigua).
 *  - `unreachable`: Orca no responde (cerrado, error) o se agotó el tiempo.
 *  - `unreadable`: contestó algo que no se entiende.
 * `run` es spawnSync; se inyecta en las pruebas.
 */
function checkOffice({ env = process.env, run = spawnSync, timeoutMs = TIMEOUT_MS } = {}) {
  let r;
  try { r = runList(env, run, timeoutMs); } catch { return { state: 'unreachable' }; }
  if (!r) return { state: 'no-orca' };
  if (r.error) return { state: 'unreachable', timeout: r.error.code === 'ETIMEDOUT' };

  let json = null;
  try { json = JSON.parse(r.stdout); } catch { json = null; }
  const message = typeof json?.error?.message === 'string' ? json.error.message : '';
  const text = `${message}\n${r.stderr || ''}${json ? '' : r.stdout || ''}`;
  const failed = r.status !== 0 || (json && json.ok === false);
  if (failed) {
    return UNKNOWN_COMMAND.test(text) ? { state: 'no-bots' } : { state: isObject(json) ? 'unreachable' : 'unreadable' };
  }
  const bots = json && json.ok === true && json.result && json.result.bots;
  if (!Array.isArray(bots) || !bots.every(isObject)) return { state: 'unreadable' };
  return bots.some(isOrchestrator) ? { state: 'present', ...countTeam(bots) } : { state: 'absent', bots: bots.length };
}

/** Una línea (más la de cómo montarla si falta) para enseñar al usuario. Solo texto fijo y cifras: nada de lo que diga Orca. */
function describeOffice(result) {
  switch (result.state) {
    case 'present': return { level: 'ok', text: `Oficina de bots: el shogun está y hay ${result.present} de ${result.total} bots de la oficina.` };
    case 'absent': return { level: 'warn', text: `Oficina de bots: falta el shogun (hay ${result.bots} bots, ninguno es el orquestador). ${HOW}` };
    case 'no-orca': return { level: 'info', text: 'Oficina de bots: no se comprueba (no encuentro el CLI de Orca).' };
    case 'no-bots': return { level: 'info', text: 'Oficina de bots: no se comprueba (este Orca no tiene la función de bots; actualízalo).' };
    case 'unreachable': return { level: 'info', text: `Oficina de bots: no se comprueba (Orca ${result.timeout ? 'no contestó a tiempo' : 'no responde'}).` };
    default: return { level: 'info', text: 'Oficina de bots: no se comprueba (no entiendo lo que contestó «orca bot list»).' };
  }
}

module.exports = { checkOffice, describeOffice, isOrchestrator, countTeam, TEAM, ARGS, TIMEOUT_MS };
