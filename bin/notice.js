// omk update --check y --notify: el aviso de versión nueva. La comprobación (consulta, caché de un día,
// cerrojo y líneas) está en hooks/omk-notice.cjs, que es también lo que ejecuta el hook SessionStart de
// Claude Code desde ~/.agents/hooks; aquí solo se leen los argumentos de «omk update», se elige de dónde
// sale la última versión (el ejecutable autónomo mira la release de GitHub) y se pone o quita el hook.
// Nunca falla ni saca trazas al comprobar: sin red o con un error sale con 0 y sin texto.
'use strict';

const path = require('node:path');
const { latestVersion } = require('./fetch');
const notice = require(path.join(__dirname, '..', 'hooks', 'omk-notice.cjs'));

/**
 * omk update --notify on|off: guarda el ajuste en la misma caché y pone (on) o quita (off) el hook
 * SessionStart del kit en la configuración global de Claude Code. Con off, ni `omk update` ni `omk
 * install` lo vuelven a poner.
 */
function setNotify({ value, standalone, agentsHome, version, out }) {
  const on = value === 'on';
  const state = notice.readState(agentsHome);
  if (!notice.writeState(agentsHome, { ...state, notify: on, installed: state.installed || version })) {
    process.stderr.write(`omk: no pude guardar el ajuste en ${notice.stateFile(agentsHome)}\n`);
    return 1;
  }
  let hook;
  try {
    const omkBinary = standalone ? require('./setup').installedOmk() : null;
    hook = require('./hooks').setSessionHook({ agentsHome, omkBinary, on });
  } catch (e) {
    process.stderr.write(`omk: el ajuste está guardado, pero no pude tocar los hooks de Claude Code (${e.message})\n`);
    return 1;
  }
  out(on ? 'Avisos de versión nueva activados (omk update --notify off para apagarlos).\n'
    : 'Avisos de versión nueva desactivados (omk update --notify on para volver a encenderlos).\n');
  const detail = {
    added: 'Hook SessionStart del kit puesto en la configuración global de Claude Code.',
    removed: 'Hook SessionStart del kit quitado de la configuración global de Claude Code (omk update no lo vuelve a poner).',
    invalid: 'El settings.json de Claude Code no tiene la forma esperada: no lo toco. Quita o copia a mano el hook SessionStart del kit.',
    link: 'El settings.json de Claude Code es un enlace: no lo toco. Quita o copia a mano el hook SessionStart del kit.',
    nolauncher: 'No encuentro el lanzador del aviso (~/.agents/hooks/omk-notice.cjs, o el omk instalado): no pongo el hook. Ejecuta omk install y repite omk update --notify on.',
    unsafe: 'No hay una ruta segura a node ni a omk para el hook SessionStart: no lo pongo.',
  }[hook];
  if (detail) out(`${detail}\n`);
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
    const code = setNotify({ value, standalone, agentsHome, version, out });
    if (code !== 0 || !args.includes('--check')) return code;
  }
  // Lo lanza el hook SessionStart con la marca del kit como argumento: entonces la línea es la del contexto del agente.
  return notice.check({
    version,
    agentsHome,
    json: args.includes('--json'),
    hook: args.includes(notice.MARK),
    out,
    fetchLatest: () => latestVersion({ kit, standalone }),
  });
}

module.exports = { main, setNotify };
