#!/usr/bin/env node
// Doble de `orca bot list --json` para tests/test_office.sh. FAKE_BOT_MODE elige qué contesta; deja en
// FAKE_BOT_LOG los argumentos con los que se le llamó. Nunca habla con la app real.
'use strict';

const fs = require('node:fs');

if (process.env.FAKE_BOT_LOG) fs.appendFileSync(process.env.FAKE_BOT_LOG, `${process.argv.slice(2).join(' ')}\n`);
const say = (code, text) => { process.stdout.write(text); process.exit(code); };
const bots = (list) => JSON.stringify({ ok: true, result: { bots: list } });
const bot = (name, specialty = 'Clan X.') => ({ id: name, name, agent: 'claude', specialty });

switch (process.env.FAKE_BOT_MODE) {
  case 'present': say(0, bots([bot('Coquinax', 'Soy el shogun: el orquestador del equipo.'), bot('gunshi', 'Clan Dirección, estratega del shogun.'), bot('oni-qa')])); break;
  case 'present-by-name': say(0, bots([bot('shogun'), bot('mirai-pm')])); break;
  case 'absent': say(0, bots([bot('gunshi', 'Clan Dirección, estratega del shogun.'), bot('oni-qa')])); break;
  case 'empty': say(0, bots([])); break;
  case 'no-bots': say(1, JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: 'Unknown command: bot list' } })); break;
  case 'closed': say(1, JSON.stringify({ ok: false, error: { code: 'runtime_unavailable', message: 'Orca is not running\x1b[31m' } })); break;
  case 'garbage': say(0, 'esto no es json \x1b[2J'); break;
  case 'wrong-shape': say(0, JSON.stringify({ ok: true, result: { bots: 'nope' } })); break;
  case 'hang': setTimeout(() => say(0, bots([bot('shogun')])), 60000); break;
  default: say(2, 'modo desconocido');
}
