// Doble de omk update para las pruebas de varios proyectos (tests/test_update.sh): lanza update() de
// bin/update.js con una carpeta de kit propia (su project-changes.json y sus plantillas) y una versión
// elegida, pero con el install.sh de verdad. Así se prueban versiones que aún no existen.
//   node update-driver.js <kit> <versión> <agentsHome> [opciones de omk update…]
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { update } = require('../../bin/update');

const [kit, version, agentsHome, ...args] = process.argv.slice(2);
const installScript = path.resolve(__dirname, '..', '..', 'install.sh');
const installer = (installArgs) => new Promise((resolve) => {
  // UPDATE_DRIVER_FAIL_PROJECT=<código>: el instalador de proyecto (--project-only) falla con ese código, para probar un fallo a medias.
  if (process.env.UPDATE_DRIVER_FAIL_PROJECT && installArgs[0] === '--project-only') { resolve(Number(process.env.UPDATE_DRIVER_FAIL_PROJECT)); return; }
  const child = spawn(process.env.OMK_BASH || 'bash', [installScript, ...installArgs], { stdio: 'inherit', env: process.env });
  child.on('close', (code) => resolve(code === null ? 1 : code));
});

update({ kit, version, args, installer, standalone: false, agentsHome }).then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`update-driver: ${e.message}\n`);
  process.exitCode = 1;
});
