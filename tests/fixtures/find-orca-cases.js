// Casos de búsqueda del CLI de Orca (bin/orca.js) con el proceso simulado: qué ruta se ejecuta en cada sistema
// y con qué opciones. Uso: node find-orca-cases.js <carpeta desechable>
'use strict';

const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// bin/orca.js se queda con spawnSync al cargarse: el doble se pone antes. Ningún caso lanza un proceso de verdad.
const calls = [];
let answer = () => ({ status: 0, stdout: '1.4.256\n' });
childProcess.spawnSync = (file, args, options) => { calls.push({ file, args, options }); return answer(file); };
const orca = require('../../bin/orca');

const root = path.resolve(process.argv[2]);
const dir = (...parts) => { const d = path.join(root, ...parts); fs.mkdirSync(d, { recursive: true }); return d; };
const put = (folder, name) => { const f = path.join(folder, name); fs.writeFileSync(f, '#!/bin/sh\n'); fs.chmodSync(f, 0o755); return f; };
const PATH = (...entries) => entries.join(path.delimiter);

const home = dir('home');
const proj = dir('proj');
const safe = dir('safe');
for (const name of ['orca', 'orca.exe']) for (const d of [proj, dir('proj', 'bin'), dir('proj', '..bin'), safe]) put(d, name);

/** findOrca con el proceso simulado: la ruta elegida (o null) y las llamadas hechas. */
function find(platform, env, { cwd = proj, reply } = {}) {
  calls.length = 0;
  answer = reply || (() => ({ status: 0, stdout: '1.4.256\n' }));
  const found = orca.findOrca({ env, platform, cwd, home });
  for (const { file, args, options } of calls) {
    assert(path.isAbsolute(file), `ruta no absoluta: ${file}`);
    assert.strictEqual(args[args.length - 1], '--version');
    assert.strictEqual(options.cwd, os.homedir());
    assert.strictEqual(options.killSignal, 'SIGKILL');
    assert(options.timeout > 0);
    assert(!options.shell);
  }
  return found && found.path;
}
// La app instalada en /Applications de la máquina no cuenta en estos casos.
const realStat = fs.statSync;
fs.statSync = (file, ...rest) => {
  if (String(file).startsWith('/Applications/')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return realStat(file, ...rest);
};
const hostile = ['.', '', 'bin', proj, path.join(proj, 'bin'), path.join(proj, '..bin')];

// Linux: solo el PATH.
assert.strictEqual(find('linux', { PATH: PATH(...hostile) }), null);
assert.strictEqual(calls.length, 0);
assert.strictEqual(find('linux', { PATH: PATH(...hostile, safe) }), path.join(safe, 'orca'));
// macOS: /Applications y ~/Applications antes que el PATH.
const [systemApp, userApp] = orca.knownOrcaPaths('darwin', {}, home);
assert.strictEqual(systemApp, path.join('/Applications/Orca.app', 'Contents', 'Resources', 'bin', 'orca'));
assert.strictEqual(find('darwin', { PATH: PATH(...hostile, safe) }), path.join(safe, 'orca'));
put(dir('home', 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin'), 'orca');
assert.strictEqual(find('darwin', { PATH: PATH(...hostile, safe) }), userApp);
assert.strictEqual(orca.candidates({ PATH: safe }, { cwd: proj, platform: 'darwin', home })[0], systemApp);
// Una instalación conocida que no contesta no impide probar la del PATH.
assert.strictEqual(find('darwin', { PATH: safe }, { reply: (f) => (f === userApp ? { status: 1, stdout: '' } : { status: 0, stdout: '1.4.256' }) }), path.join(safe, 'orca'));
// Windows: %LOCALAPPDATA% y orca.exe en el PATH (también si la variable llega como «Path»).
const LOCALAPPDATA = dir('local');
assert.strictEqual(find('win32', { LOCALAPPDATA, Path: PATH(...hostile) }), null);
assert.strictEqual(find('win32', { LOCALAPPDATA, Path: PATH(...hostile, safe) }), path.join(safe, 'orca.exe'));
const winApp = put(dir('local', 'Programs', 'orca', 'resources', 'bin'), 'orca.exe');
assert.strictEqual(find('win32', { LOCALAPPDATA, PATH: PATH(...hostile, safe) }), winApp);
// La carpeta de usuario como carpeta actual no descarta lo que cuelga de ella (~/.local/bin), pero sí la propia.
const local = dir('home', '.local', 'bin');
put(local, 'orca');
put(home, 'orca');
assert.strictEqual(find('linux', { PATH: PATH(home, local) }, { cwd: home }), path.join(local, 'orca'));
// omk update relanzado: la carpeta de partida tampoco cuenta.
assert.strictEqual(find('linux', { PATH: path.join(proj, 'bin'), OMK_UPDATE_CWD: proj }, { cwd: home }), null);
// node_modules/.bin de una carpeta superior (npx desde una subcarpeta).
put(dir('proj', 'node_modules', '.bin'), 'orca');
assert.strictEqual(find('linux', { PATH: path.join(proj, 'node_modules', '.bin') }, { cwd: dir('proj', 'sub') }), null);
// Una carpeta llamada como el ejecutable no es un ejecutable.
fs.mkdirSync(path.join(dir('odd'), 'orca'), { recursive: true });
assert.strictEqual(find('linux', { PATH: path.join(root, 'odd') }), null);

// OMK_ORCA: absoluta, relativa a la carpeta actual, un .js con Node, y si no vale no se busca otro.
assert.strictEqual(find('linux', { OMK_ORCA: path.join(safe, 'orca'), PATH: '' }), path.join(safe, 'orca'));
assert.strictEqual(find('linux', { OMK_ORCA: path.join('bin', 'orca'), PATH: '' }), path.join(proj, 'bin', 'orca'));
const js = put(safe, 'cli.js');
assert.strictEqual(find('linux', { OMK_ORCA: js, PATH: '' }), js);
assert.deepStrictEqual([calls[0].file, calls[0].args], [process.execPath, [js, '--version']]);
assert.strictEqual(find('darwin', { OMK_ORCA: path.join(root, 'no-existe'), PATH: safe }), null);
assert.strictEqual(calls.length, 0);
assert.strictEqual(find('linux', { OMK_ORCA: 'orca', PATH: PATH('.', safe) }), path.join(safe, 'orca'));

// Las demás órdenes (runOrca) salen con las mismas garantías.
calls.length = 0;
answer = () => ({ status: 0, stdout: '{"ok":true}' });
orca.runOrca({ file: path.join(safe, 'orca'), prefix: [] }, ['plugin', 'list']);
assert.deepStrictEqual(calls[0].args, ['plugin', 'list', '--json']);
assert.strictEqual(calls[0].options.cwd, os.homedir());
assert.strictEqual(calls[0].options.killSignal, 'SIGKILL');
assert.strictEqual(calls[0].options.timeout, 120000);
