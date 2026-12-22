// Precarga de pruebas (node -r): oculta la app Orca instalada en la máquina (/Applications/Orca.app), para
// que las pruebas que buscan Orca sin OMK_ORCA nunca hablen con la de verdad.
'use strict';

const fs = require('node:fs');

const HIDDEN = '/Applications/Orca.app/';
const hidden = (file) => String(file).startsWith(HIDDEN);
const { existsSync, statSync } = fs;

fs.existsSync = (file) => !hidden(file) && existsSync(file);
fs.statSync = (file, ...rest) => {
  if (hidden(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
  return statSync(file, ...rest);
};
