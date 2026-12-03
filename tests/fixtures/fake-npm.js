// Doble de npm para tests/test_notice.sh. «npm view orca-multiagent-kit version» contesta la versión de
// FAKE_NPM_VERSION, o falla (como sin red) con FAKE_NPM_FAIL=1, o no contesta en FAKE_NPM_HANG_MS milisegundos;
// cada llamada se apunta en FAKE_NPM_LOG.
'use strict';

const fs = require('node:fs');

if (process.env.FAKE_NPM_LOG) fs.appendFileSync(process.env.FAKE_NPM_LOG, `${process.argv.slice(2).join(' ')}\n`);
if (process.env.FAKE_NPM_FAIL === '1') {
  process.stderr.write('npm error code ENOTFOUND\nnpm error network request failed\n');
  process.exit(1);
}
setTimeout(() => process.stdout.write(`${process.env.FAKE_NPM_VERSION || ''}\n`), Number(process.env.FAKE_NPM_HANG_MS || 0));
