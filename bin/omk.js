#!/usr/bin/env node
// omk — CLI de Orca Multiagent Kit. Sin dependencias: envuelve install.sh con comandos cortos y prepara Orca.
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KIT = path.resolve(__dirname, '..');
const VERSION = fs.readFileSync(path.join(KIT, 'VERSION'), 'utf8').trim();
const AGENTS_HOME = process.env.AGENT_KIT_HOME || path.join(os.homedir(), '.agents');
// Ejecutable autónomo (Node SEA, bin/sea.js)
const STANDALONE = require('./orca').isSea;
// Con esta opción, omk escribe al salir «[omk:fin] <comando> salida=<código>». La pasa el plugin de
// Orca, que lanza omk en un terminal y lee su salida: así sabe que ha terminado y cómo.
const EXIT_MARKER = '--exit-marker';

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const lime = (s) => (color ? `\x1b[38;5;154m${s}\x1b[0m` : s);
const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
const bold = (s) => (color ? `\x1b[1m${s}\x1b[0m` : s);

const HELP = `
${lime(bold('omk'))} ${dim('v' + VERSION)} — Orca Multiagent Kit

${bold('Uso')}
  omk <comando> [opciones]
  omk <comando> --help                  La ayuda de un comando (también -h); no hace nada más

${bold('Comandos')}
  ${lime('setup')}    [--yes] [--dry-run]          Lo instala todo: reglas y skills, omk en el PATH, plugin de Orca y su panel
           [--no-plugin] [--no-path] [--no-hooks]
  ${lime('install')}  [--agents a,b] [--dry-run]   Solo la fuente única en ~/.agents (y el plugin de Orca, si ya lo tienes);
           [--no-project]                     si sube de versión dentro de un proyecto del kit, lo pone al día como update
  ${lime('init')}     [ruta]                       Prepara un proyecto (por defecto, la carpeta actual)
  ${lime('verify')}                                Comprueba enlaces, imports y copias divergentes
  ${lime('plugin')}   install|status|uninstall     El plugin de Orca del kit (install pide tu aprobación)
  ${lime('team')}     [set …]                      Enseña o cambia el equipo de roles y la autonomía de ORCHESTRATION.md
  ${lime('budget')}   [set …|recomendado]          Enseña o cambia el consumo: modelo, esfuerzo, workers, capturas y umbral de conversación
  ${lime('gate')}     on|off|status                La puerta de reparto obligatoria de Claude Code (hooks/orca-gate.cjs)
  ${lime('run')}      <subcomando>                 El motor de los runs de la skill orca: estado, rondas, worktrees, merge y limpieza (omk run help)
  ${lime('usage')}    [--since 7d] [--top N] [--json]  Mide el consumo de tus sesiones de Claude Code (solo cifras, solo en local)
  ${lime('adopt')}    <carpeta-skill>              Comparte una skill externa con todos los agentes
  ${lime('backups')}                               Lista las copias de seguridad
  ${lime('restore')}  <fecha>                      Deshace una instalación (fecha de "omk backups")
  ${lime('update')}   [--yes] [--offline]          Lo actualiza todo: el kit, ~/.agents, todos tus proyectos registrados y el plugin de Orca
           [--here|--project <ruta>] [--no-project] [--no-plugin] [--no-hooks] [--dry-run] [--force]
           [--check [--json]] [--notify on|off]  Solo el aviso de versión nueva (una consulta al día), sin actualizar
  ${lime('projects')} [list|add|remove|scan]       Los proyectos del kit que omk update pone al día (omk projects --help)
  ${lime('where')}                                 Muestra dónde está cada cosa
  ${lime('version')}                               Muestra la versión
  ${lime('help')}                                  Esta ayuda

${bold('Consumo')}  setup, install y update solo proponen los valores recomendados (modelo sin «[1m]», 2 workers, 10 capturas, umbral);
         --yes aprueba el plugin, no el consumo. Para aplicarlos sin preguntar: omk budget recomendado --yes

${bold('Agentes')}  claude · antigravity · codex · copilot · cursor · devin (opcional)

${bold('Ejemplos')}
  npx orca-multiagent-kit setup ${dim('instalar todo de una vez; pregunta antes de aprobar el plugin')}
  omk update                    ${dim('actualizar todo de una vez: kit, ~/.agents, todos tus proyectos registrados y el plugin')}
  omk update --dry-run          ${dim('enseña qué cambiaría en cada proyecto, sin escribir nada')}
  omk projects scan ~/Dev       ${dim('busca proyectos del kit y los registra (pide tu «sí»)')}
  omk projects add --branch main ${dim('registra la carpeta actual con su rama preferida')}
  omk install --dry-run
  omk init ~/Dev/mi-app
  omk team set --provider claude --provider codex --role casandra=codex
  omk budget recomendado        ${dim('proponer los valores que gastan menos (pide tu «sí» y hace copia)')}
  omk update --offline          ${dim('sin descargar nada: reaplica esta versión al kit, al proyecto y al plugin')}
  omk adopt ~/.gemini/config/plugins/user-workflows/skills/impeccable
`;

// «omk <comando> --help» (o -h, en cualquier posición) enseña la ayuda del comando y sale con 0 sin hacer
// nada más: ni escribe, ni descarga, ni lanza install.sh. Los comandos con módulo propio traen la suya.
const HELP_FLAGS = new Set(['--help', '-h']);
const ALIASES = { i: 'install', doctor: 'verify', '-v': 'version', '--version': 'version', '-h': 'help', '--help': 'help' };
const INSTALL_OPTIONS = `  --agents a,b      Solo esos agentes (claude, antigravity, codex, copilot, cursor, devin)
  --dry-run         Enseña lo que haría, sin escribir nada`;
const COMMAND_HELP = {
  setup: `Uso: omk setup [opciones]

Lo instala todo: reglas y skills en ~/.agents, omk en el PATH, los hooks de reparto de Claude Code
y el plugin de Orca con su panel (pregunta antes de aprobarlo).
  --yes, -y         Aprueba el plugin sin preguntar (no los valores de consumo)
  --no-plugin       Sin el plugin de Orca
  --no-path         Sin dejar omk en el PATH
  --no-hooks        Sin los hooks de reparto de Claude Code
${INSTALL_OPTIONS}`,
  install: `Uso: omk install [opciones]   (alias: omk i)

Solo la fuente única en ~/.agents, los hooks de reparto y, si ya lo tienes, el plugin de Orca. Si sube
de versión dentro de un proyecto del kit, lo pone al día como omk update.
  --yes, -y         Aprueba el plugin sin preguntar (no los valores de consumo)
  --no-project      No pone al día el proyecto de la carpeta actual
  --no-plugin       Sin el plugin de Orca
  --no-hooks        Sin los hooks de reparto de Claude Code
${INSTALL_OPTIONS}`,
  init: `Uso: omk init [ruta] [--dry-run] [--no-hooks]

Prepara un proyecto (por defecto, la carpeta actual): AGENTS.md, CLAUDE.md, STACK.md, ORCHESTRATION.md
y los hooks de reparto en .claude/settings.json.
  --dry-run         Enseña lo que haría, sin escribir nada
  --no-hooks        Sin los hooks de reparto de Claude Code`,
  verify: `Uso: omk verify   (alias: omk doctor)

Comprueba enlaces, imports y copias divergentes, y avisa de los valores de consumo que se salen de lo
recomendado y de que falte la oficina de bots de Orca (un aviso no cambia el código de salida). No escribe nada.`,
  plugin: `Uso: omk plugin [install|status|uninstall] [--yes] [--dry-run]

El plugin de Orca del kit. Sin subcomando, status.
  install           Lo instala o lo pone en la versión de este kit (pide tu aprobación)
  status            Enseña si está instalado y su versión
  uninstall         Lo desinstala
  --yes, -y         Aprueba sin preguntar
  --dry-run         Enseña lo que haría, sin instalar nada`,
  gate: `Uso: omk gate [on|off|status]

La puerta de reparto obligatoria de Claude Code (hooks/orca-gate.cjs). Sin subcomando, status (sale
con 1 si no está instalada o está apagada).
  on                La enciende
  off               La apaga: Claude Code edita sin esperar al veredicto de la skill orca
  status            Enseña si el hook está instalado y si la puerta está encendida`,
  adopt: `Uso: omk adopt <carpeta-skill>

Comparte una skill externa con todos los agentes: una sola copia en ~/.agents/skills, enlazada desde cada uno.`,
  backups: `Uso: omk backups

Lista las copias de seguridad de ~/.agents/backups (la más antigua es el estado previo a la primera
instalación). Se deshacen con omk restore <fecha>.`,
  restore: `Uso: omk restore <fecha>

Deshace una instalación desde su copia de seguridad (la fecha, AAAAMMDD-HHMMSS, sale en omk backups).`,
  update: `Uso: omk update [opciones]

Lo actualiza todo: el kit (npm, o el ejecutable, que se descarga a sí mismo), ~/.agents (una vez), todos
los proyectos registrados (omk projects) y la carpeta actual si es del kit, los hooks de reparto y el
plugin de Orca. Un proyecto solo se toca si alguna versión entre su sello y esta exige cambios
(project-changes.json); no hace commits ni push en ellos. Pide tu «sí» salvo que solo toque la carpeta actual.
  --offline         Sin descargar nada: reaplica esta versión
  --force           Descarga la última versión aunque ya la tengas
  --yes, -y         Aprueba el plugin y la actualización de varios proyectos sin preguntar (no los valores de consumo)
  --here            Solo el proyecto de la carpeta actual (como antes de omk projects)
  --project <ruta>  Solo el proyecto de esa ruta
  --no-project      No toca ningún proyecto
  --no-plugin       Sin el plugin de Orca
  --no-hooks        Sin los hooks de reparto de Claude Code
${INSTALL_OPTIONS}

Aviso de versión (no actualiza nada, sale siempre con 0):
  --check           Dice «Orca Multiagent Kit X disponible (tienes Y): omk update» solo si hay una versión
                    más nueva; consulta como mucho una vez al día (caché en ~/.agents/state/update.json).
                    Sin red o con un error, no dice nada. Con --json: {ok, current, latest, newer, checkedAt, notify}
  --notify on|off   Enciende o apaga el aviso. Con off, --check ni consulta ni avisa y se quita el hook
                    SessionStart del kit (el que lo lanza al abrir una sesión de Claude Code); omk update
                    no lo vuelve a poner. Con on se restaura`,
  where: `Uso: omk where

Muestra dónde está cada cosa: el kit, ~/.agents, el núcleo, las reglas, las skills y las copias.`,
  version: `Uso: omk version   (alias: omk -v, omk --version)

Muestra la versión del kit.`,
  help: HELP,
};
const MODULE_HELP = { team: './team', budget: './budget', run: './run', usage: './usage', projects: './projects' };

/** La ayuda de un comando (o de su alias), o undefined si el comando no existe. */
function commandHelp(name) {
  const command = ALIASES[name] || name;
  return MODULE_HELP[command] ? require(MODULE_HELP[command]).HELP : COMMAND_HELP[command];
}

function die(msg, code = 1) {
  process.stderr.write(`omk: ${msg}\n`);
  process.exit(code);
}

// En Windows, el `bash` del PATH puede ser el lanzador de WSL (System32\bash.exe): tiene otro $HOME y no
// entiende rutas C:\, así que instalaría en Linux y no en el Windows del usuario. Solo vale un bash MSYS/Cygwin.
function isWindowsBash(bash) {
  const r = spawnSync(bash, ['-c', 'uname -s'], { encoding: 'utf8' });
  return r.status === 0 && /^(MINGW|MSYS|CYGWIN)/.test((r.stdout || '').trim());
}

function findBash() {
  if (process.platform !== 'win32') return 'bash';
  if (process.env.OMK_BASH) return process.env.OMK_BASH;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
  for (const root of roots.filter(Boolean)) {
    const c = path.join(root, 'Git', 'bin', 'bash.exe');
    if (fs.existsSync(c)) return c;
  }
  if (isWindowsBash('bash')) return 'bash';
  die('Windows necesita Git Bash. Instala Git for Windows, define OMK_BASH con la ruta de su bash.exe, o ejecuta omk dentro de WSL (instala en el $HOME de WSL).');
}

/** Ejecuta install.sh dibujando su salida; resuelve con su código de salida. */
function installer(args, renderOptions = {}) {
  const child = spawn(findBash(), [path.join(KIT, 'install.sh'), ...args], {
    stdio: ['inherit', 'pipe', 'pipe'],
    env: { ...process.env, OMK_CLI: '1', OMK_EVENTS: '1' },
  });
  child.on('error', (e) => die(e.message));
  // Ctrl+C: deja la terminal limpia (sin el spinner a medias)
  const onInterrupt = () => { process.stdout.write('\r\x1b[2K'); child.kill('SIGINT'); process.exit(130); };
  process.on('SIGINT', onInterrupt);
  return require('./ui').render(child, renderOptions).finally(() => process.off('SIGINT', onInterrupt));
}

function runInstaller(args) {
  installer(args).then((code) => process.exit(code));
}

// Un fallo inesperado de setup/plugin se cuenta y sale con error; nunca se queda a medias en silencio.
function finish(promise) {
  const { pauseIfAsked } = require('./setup');
  promise
    .catch((e) => { process.stderr.write(`omk: ${e.message}\n`); return 1; })
    .then(pauseIfAsked)
    .then((code) => process.exit(code));
}

/**
 * omk gate: la puerta de reparto obligatoria de Claude Code. `hook` es el propio hook (lee la entrada de
 * Claude Code por stdin); lo usa el ejecutable autónomo cuando no hay node en el PATH.
 */
function gate([sub = 'status']) {
  const gateModule = require(path.join(KIT, 'hooks', 'orca-gate.cjs'));
  const off = path.join(gateModule.stateDir(), 'off');
  if (sub === 'hook') {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const output = gateModule.run(Buffer.concat(chunks).toString('utf8'));
      if (output) process.stdout.write(output);
    });
    return 0;
  }
  if (sub === 'off') {
    fs.mkdirSync(path.dirname(off), { recursive: true });
    fs.writeFileSync(off, '');
    console.log(`${lime('✓')} Puerta de reparto apagada: Claude Code edita sin esperar al veredicto de la skill orca. Volver a encenderla: omk gate on`);
    return 0;
  }
  if (sub === 'on') {
    fs.rmSync(off, { force: true });
    console.log(`${lime('✓')} Puerta de reparto encendida.`);
    return 0;
  }
  if (sub !== 'status') die(`subcomando desconocido: ${sub} (on, off, status)`, 2);
  const { claudeDir, KIT_MARK } = require('./hooks');
  const settings = path.join(claudeDir(), 'settings.json');
  let installed = false;
  try {
    const hooks = (JSON.parse(fs.readFileSync(settings, 'utf8')).hooks || {}).PreToolUse || [];
    installed = hooks.some((entry) => (entry.hooks || []).some((hook) => String(hook.command || '').includes(KIT_MARK)));
  } catch (e) {
    if (e.code !== 'ENOENT') console.log(`${dim('·')} No pude leer ${settings}: ${e.message}`);
  }
  const disabled = process.env.OMK_NO_GATE === '1' || fs.existsSync(off);
  console.log(`${bold('hook')}      ${installed ? 'instalado en ' + settings : 'no instalado: omk update (o omk setup)'}`);
  console.log(`${bold('estado')}    ${disabled ? 'apagada (omk gate on para encenderla)' : 'encendida'}`);
  console.log(`${bold('script')}    ${path.join(AGENTS_HOME, 'hooks', 'orca-gate.cjs')}${fs.existsSync(path.join(AGENTS_HOME, 'hooks', 'orca-gate.cjs')) ? '' : ' (falta: omk install)'}`);
  return installed && !disabled ? 0 : 1;
}

function listBackups() {
  const dir = path.join(AGENTS_HOME, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((d) => /^\d{8}-\d{6}$/.test(d)).sort();
}

const argv = process.argv.slice(2);
const [cmd = 'help', ...rest] = argv.filter((a) => a !== EXIT_MARKER);

if (argv.includes(EXIT_MARKER)) {
  // En «exit» ya no corre nada asíncrono: la línea se escribe de forma síncrona o se pierde.
  process.on('exit', (code) => {
    const line = `\n[omk:fin] ${cmd.replace(/[^\w-]/g, '')} salida=${code}\n`;
    try {
      fs.writeSync(process.stdout.fd, line);
    } catch {
      // Una tubería que no admite escritura síncrona (EAGAIN): se deja en la cola normal de stdout.
      process.stdout.write(line);
    }
  });
}

// Con --help o -h no se ejecuta el comando: solo su ayuda. Un comando que no existe sigue fallando abajo.
const help = rest.some((a) => HELP_FLAGS.has(a)) ? commandHelp(cmd) : undefined;
if (help !== undefined) console.log(help);
else switch (cmd) {
  case 'setup': {
    const { isTransientCopy, installGlobal, REPO } = require('./fetch');
    // Con npx el kit corre desde una caché que npm borra cuando quiere, y el plugin de Orca necesita
    // omk en el PATH y una carpeta del kit que siga ahí: se instala de forma permanente y sigue desde ella.
    if (!STANDALONE && isTransientCopy(KIT) && !rest.includes('--dry-run')) {
      console.log(`${lime('›')} Dejo omk instalado (npm install -g ${REPO}@${VERSION}): el plugin de Orca lo usa desde el PATH.`);
      let entry;
      try {
        entry = installGlobal(VERSION);
      } catch (e) {
        die(e.message);
      }
      const r = spawnSync(process.execPath, [entry, 'setup', ...rest], { stdio: 'inherit' });
      process.exit(r.status === null ? 1 : r.status);
    }
    finish(require('./setup').setup({ kit: KIT, args: rest, installer, standalone: STANDALONE, agentsHome: AGENTS_HOME }));
    break;
  }

  case 'plugin':
    finish(require('./setup').plugin({ kit: KIT, args: rest }));
    break;

  case 'team':
    // exitCode y no exit(): deja terminar de escribir la salida cuando va a una tubería.
    process.exitCode = require('./team').main(rest);
    break;

  case 'budget':
    // exitCode y no exit(): deja terminar de escribir la salida cuando va a una tubería.
    require('./budget').main(rest, { agentsHome: AGENTS_HOME }).then((code) => { process.exitCode = code; }, (e) => {
      process.stderr.write(`omk: ${e.message}\n`);
      process.exitCode = 1;
    });
    break;

  case 'install':
  case 'i': {
    // ~/.agents, los hooks de reparto de Claude Code y, si el plugin de Orca ya está instalado, su
    // versión de este kit: quien actualiza desde un omk anterior (que al acabar solo llama a
    // «omk install») también se lleva el plugin.
    const { parseOptions, refreshPlugin } = require('./setup');
    const { applyHooks } = require('./hooks');
    // --no-project solo cuenta aquí (install.sh no la conoce): evita la puesta al día del proyecto de abajo.
    const noProject = rest.includes('--no-project');
    const opts = parseOptions(rest.filter((a) => a !== '--no-project'));
    // Subida de versión dentro de un proyecto del kit: es lo que llama el «omk update» de una versión
    // anterior al terminar. Se hace entero, como «omk update --offline», para que también se ponga al
    // día el proyecto y no haga falta actualizar dos veces.
    const upgrade = require('./update');
    let installed = '';
    try {
      installed = fs.readFileSync(path.join(AGENTS_HOME, 'AGENT_KIT_VERSION'), 'utf8').trim();
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (installed && upgrade.newer(VERSION, installed) && !noProject && upgrade.kitProject(process.cwd())) {
      console.log(`${lime('›')} ~/.agents tiene la v${installed} y este omk es la v${VERSION}: actualizo también este proyecto (como omk update)`);
      finish(upgrade.update({
        kit: KIT, version: VERSION, args: ['--offline', '--here', ...rest], installer, standalone: STANDALONE, agentsHome: AGENTS_HOME,
      }));
      break;
    }
    finish(installer(opts.rest).then(async (code) => {
      if (code !== 0) return code;
      const omkBinary = STANDALONE ? require('./setup').installedOmk() : null;
      const hooked = applyHooks({ kit: KIT, agentsHome: AGENTS_HOME, dryRun: opts.dryRun, skip: opts.noHooks, omkBinary });
      const budgeted = await require('./budget').propose({ agentsHome: AGENTS_HOME, yes: opts.yes, dryRun: opts.dryRun });
      if (opts.noPlugin) return hooked && budgeted ? 0 : 1;
      return (await refreshPlugin({ kit: KIT, yes: opts.yes, dryRun: opts.dryRun, quiet: true })) && hooked && budgeted ? 0 : 1;
    }));
    break;
  }

  case 'init': {
    const target = path.resolve(rest[0] || process.cwd());
    if (!fs.existsSync(target)) die(`no existe la carpeta ${target}`);
    // Un enlace en lo que el instalador escribe llevaría fuera del proyecto (también los junction de Windows, que bash no ve).
    const linked = require('./projects').linkProblem(target);
    if (linked) die(`parado: enlace (${linked}). No escribo en ${target}`);
    // Un .claude/settings.json que ya existía no lo pisa el instalador: se le añaden los hooks de reparto.
    finish(installer(['--project-only', target, ...rest.slice(1).filter((a) => a !== '--no-hooks')]).then((code) => {
      if (code !== 0) return code;
      const { applyHooks } = require('./hooks');
      const dryRun = rest.includes('--dry-run');
      // Lo que se inicializa queda registrado: omk update lo pondrá al día con los demás proyectos.
      if (!dryRun) require('./projects').register(AGENTS_HOME, target, VERSION);
      return applyHooks({ kit: KIT, agentsHome: AGENTS_HOME, project: target, global: false, dryRun, skip: rest.includes('--no-hooks') }) ? 0 : 1;
    }));
    break;
  }

  case 'verify':
  case 'doctor': {
    // Además de install.sh --verify, avisos de consumo («[1m]», workers, capturas, umbral). Un aviso
    // no es un fallo: el código de salida es el de install.sh.
    const { verifyWarnings } = require('./budget');
    const warnings = verifyWarnings({ agentsHome: AGENTS_HOME, orchFile: path.join(process.cwd(), 'ORCHESTRATION.md') });
    // La oficina de bots solo avisa si Orca responde y falta el shogun; si no se puede comprobar, verify calla.
    try {
      const office = require('./office').checkOffice();
      if (office.state === 'absent') warnings.push(require('./office').describeOffice(office).text);
    } catch { /* la comprobación es opcional: nunca rompe verify */ }
    installer(['--verify', ...rest], { warnings }).then((code) => process.exit(code));
    break;
  }

  case 'adopt':
    if (!rest[0]) die('falta la carpeta de la skill: omk adopt <carpeta>');
    runInstaller(['--adopt', path.resolve(rest[0])]);
    break;

  case 'backups': {
    const b = listBackups();
    if (!b.length) { console.log('No hay copias de seguridad en ' + path.join(AGENTS_HOME, 'backups')); break; }
    for (const d of b) console.log(d.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, `$&  ${dim('$3/$2/$1 $4:$5:$6')}`));
    console.log(dim(`\nDeshacer: omk restore ${b[0]}  (la más antigua es el estado previo a la primera instalación)`));
    break;
  }

  case 'restore':
    if (!rest[0]) die('falta la fecha: omk restore <fecha>  (consulta "omk backups")');
    runInstaller(['--restore', rest[0]]);
    break;

  case 'update':
    // --check y --notify no actualizan nada: solo el aviso de versión (bin/notice.js), siempre con salida 0.
    if (rest.includes('--check') || rest.includes('--notify')) {
      require('./notice').main(rest, { kit: KIT, version: VERSION, standalone: STANDALONE, agentsHome: AGENTS_HOME })
        .then((code) => { process.exitCode = code; }, () => { process.exitCode = 0; });
      break;
    }
    finish(require('./update').update({
      kit: KIT, version: VERSION, args: rest, installer, standalone: STANDALONE, agentsHome: AGENTS_HOME,
    }));
    break;

  case 'projects':
    // exitCode y no exit(): deja terminar de escribir la salida cuando va a una tubería.
    require('./projects').main(rest, { agentsHome: AGENTS_HOME, version: VERSION }).then((code) => { process.exitCode = code; }, (e) => {
      process.stderr.write(`omk: ${e.message}\n`);
      process.exitCode = 1;
    });
    break;

  case 'gate':
    process.exitCode = gate(rest);
    break;

  case 'run': {
    const code = require('./run').main(rest);
    if (code && typeof code.then === 'function') code.then((c) => { process.exitCode = c; });
    else process.exitCode = code;
    break;
  }

  case 'usage':
    // Un error inesperado no cuenta su mensaje: puede llevar rutas de los registros.
    require('./usage').main(rest).then((code) => { process.exitCode = code; }, (e) => die(`usage: error inesperado (${e.code || e.name})`));
    break;

  case 'where':
    console.log(`${bold('kit')}         ${KIT}`);
    console.log(`${bold('fuente')}      ${AGENTS_HOME}`);
    console.log(`${bold('núcleo')}      ${path.join(AGENTS_HOME, 'AGENTS.md')}`);
    console.log(`${bold('reglas')}      ${path.join(AGENTS_HOME, 'rules')}`);
    console.log(`${bold('skills')}      ${path.join(AGENTS_HOME, 'skills')}`);
    console.log(`${bold('backups')}     ${path.join(AGENTS_HOME, 'backups')}`);
    break;

  case 'version':
  case '-v':
  case '--version':
    console.log(VERSION);
    break;

  case 'help':
  case '-h':
  case '--help':
    console.log(HELP);
    break;

  default:
    die(`comando desconocido: ${cmd}\n${HELP}`, 2);
}
