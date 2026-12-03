// Doble del registry de npm para tests/test_notice.sh: un servidor HTTP en 127.0.0.1 que contesta
// «GET /orca-multiagent-kit/latest» como el registry (el documento de la versión, con su campo `version`).
// Uso: node fake-registry.js <control.json> <fichero-del-puerto> <registro-de-peticiones>
// El fichero de control, que se relee en cada petición, dice qué contestar: {"status":200,"version":"1.2.3",
// "hangMs":0}; con {"quit":true} el servidor termina. Cada petición se apunta en el registro.
'use strict';

const fs = require('node:fs');
const http = require('node:http');

const [control, portFile, log] = process.argv.slice(2);
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(control, 'utf8'));
  } catch {
    // El test lo está reescribiendo en este instante: se contesta con lo último razonable.
    return { status: 500 };
  }
};

const server = http.createServer((req, res) => {
  fs.appendFileSync(log, `${req.method} ${req.url}\n`);
  const { status = 200, version = '', hangMs = 0 } = read();
  setTimeout(() => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(status === 200 ? JSON.stringify({ name: 'orca-multiagent-kit', version }) : '{"error":"no"}');
  }, hangMs);
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(portFile, String(server.address().port)));
// Termina cuando el test lo pide (o, por si éste muere sin pedirlo, a los 15 minutos).
setInterval(() => { if (read().quit) process.exit(0); }, 300);
setTimeout(() => process.exit(0), 15 * 60 * 1000).unref();
