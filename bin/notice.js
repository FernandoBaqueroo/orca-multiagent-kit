// omk update --check y --notify: el aviso de versión nueva. Consulta la última versión publicada (npm, o
// la release de GitHub si es el ejecutable autónomo) como mucho una vez al día, la guarda en
// <~/.agents>/state/update.json y solo dice algo si hay una más nueva que esta. Lo lanza el hook
// SessionStart de Claude Code (bin/hooks.js) y lo lee el plugin de Orca con --json. Nunca falla ni saca
// trazas: sin red, con un error o con el tiempo agotado sale con 0 y sin texto.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { latestVersion, newer } = require('./fetch');

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

const stateFile = (agentsHome) => path.join(agentsHome, 'state', 'update.json');

/** El estado guardado, o uno vacío si no existe o no se puede leer (un fichero ajeno o dañado no frena el aviso). */
function readState(agentsHome) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(stateFile(agentsHome), 'utf8'));
  } catch {
    // Sin fichero, ilegible o JSON roto: se parte de cero y se reescribe al guardar.
    return { notify: true, checkedAt: null, latest: null, installed: null };
  }
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const when = typeof obj.checkedAt === 'string' && Number.isFinite(Date.parse(obj.checkedAt)) ? obj.checkedAt : null;
  return {
    notify: obj.notify !== false,
    checkedAt: when,
    latest: typeof obj.latest === 'string' && PLAIN_VERSION.test(obj.latest) ? obj.latest : null,
    installed: typeof obj.installed === 'string' && PLAIN_VERSION.test(obj.installed) ? obj.installed : null,
  };
}

/** Guarda el estado de forma atómica (fichero temporal y renombrado). Si no se puede escribir, no pasa nada. */
function writeState(agentsHome, state) {
  const file = stateFile(agentsHome);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    // Carpeta sin permiso de escritura o disco lleno: el aviso es una ayuda, se vuelve a consultar otro día.
    fs.rmSync(tmp, { force: true });
    return false;
  }
}

/** Si la última consulta es de hace menos de un día (una fecha futura, por un reloj cambiado, no vale). */
function isFresh(checkedAt, now) {
  if (!checkedAt) return false;
  const age = now - Date.parse(checkedAt);
  return age >= 0 && age < DAY_MS;
}

const line = (latest, current) => `Orca Multiagent Kit ${latest} disponible (tienes ${current}): omk update`;

/**
 * omk update --check [--json]. Escribe en `out` y devuelve siempre 0. Con `--notify off` ni consulta ni
 * avisa. `fetchLatest` y `now` solo cambian en las pruebas.
 */
async function check({ kit, version, standalone, agentsHome, json, out, now = Date.now(), fetchLatest = latestVersion }) {
  const state = readState(agentsHome);
  let { latest, checkedAt } = state;
  if (state.notify && !isFresh(checkedAt, now)) {
    // La consulta cuenta como hecha aunque falle: sin red no se reintenta (ni se espera) en cada sesión.
    const found = await fetchLatest({ kit, standalone });
    if (found) latest = found;
    checkedAt = new Date(now).toISOString();
    writeState(agentsHome, { notify: true, checkedAt, latest, installed: version });
  }
  const known = latest !== null;
  const isNewer = known && newer(latest, version);
  if (json) {
    out(`${JSON.stringify({ ok: known, current: version, latest, newer: isNewer, checkedAt, notify: state.notify })}\n`);
  } else if (state.notify && isNewer) {
    out(`${line(latest, version)}\n`);
  }
  return 0;
}

/** omk update --notify on|off: guarda el ajuste en la misma caché y conserva lo demás. */
function setNotify({ value, agentsHome, version, out }) {
  const state = readState(agentsHome);
  const on = value === 'on';
  if (!writeState(agentsHome, { ...state, notify: on, installed: state.installed || version })) {
    process.stderr.write(`omk: no pude guardar el ajuste en ${stateFile(agentsHome)}\n`);
    return 1;
  }
  out(on ? 'Avisos de versión nueva activados (omk update --notify off para apagarlos).\n'
    : 'Avisos de versión nueva desactivados (omk update --notify on para volver a encenderlos).\n');
  return 0;
}

/** Los argumentos de «omk update» cuando traen --check o --notify. Devuelve el código de salida. */
async function main(args, { kit, version, standalone, agentsHome, out = (text) => process.stdout.write(text) }) {
  const at = args.indexOf('--notify');
  if (at !== -1) {
    const value = args[at + 1];
    if (value !== 'on' && value !== 'off') {
      process.stderr.write('omk: --notify pide on u off (omk update --notify off)\n');
      return 2;
    }
    const code = setNotify({ value, agentsHome, version, out });
    if (code !== 0 || !args.includes('--check')) return code;
  }
  return check({ kit, version, standalone, agentsHome, json: args.includes('--json'), out });
}

module.exports = { main, check, readState, stateFile, line };
