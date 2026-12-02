// Precarga de pruebas (node -r): corta procesos hijo y red. Cada intento deja una línea en
// NO_EFFECTS_LOG y lanza un error, así que un comando que no debía tener efectos no llega a tenerlos.
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');

const LOG = process.env.NO_EFFECTS_LOG;
if (!LOG) throw new Error('no-effects: falta NO_EFFECTS_LOG');

function blocked(what) {
  fs.appendFileSync(LOG, `${what}\n`);
  throw new Error(`no-effects: ${what} bloqueado`);
}

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = (...args) => blocked(`${name} ${String(args[0])}`);
}
net.Socket.prototype.connect = function connect() {
  return blocked('net.connect');
};
