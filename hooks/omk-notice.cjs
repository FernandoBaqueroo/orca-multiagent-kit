#!/usr/bin/env node
// Aviso de versión nueva del kit: el hook SessionStart de Claude Code (~/.claude/settings.json) y la base
// de `omk update --check` (bin/notice.js). Es autónomo y solo usa módulos de Node: se copia a
// ~/.agents/hooks con el resto de hooks (install.sh), así que funciona aunque el kit que lo instaló ya no
// esté (una caché de npx, un clon o un worktree borrado) y no ejecuta nada que haya en la carpeta del
// proyecto, donde corre el hook: la consulta es HTTPS directo al registry de npm, sin npm ni shell.
//
// Consulta la última versión como mucho una vez al día, la guarda en <~/.agents>/state/update.json y solo
// dice algo si hay una más nueva que la instalada. Nunca falla ni saca trazas: sin red, con un error o con
// el tiempo agotado sale con 0 y sin texto. Apagarlo: omk update --notify off.
// Variable de entorno opcional: OMK_REGISTRY_BASE cambia el registry que se consulta (solo HTTPS; HTTP solo
// contra localhost o 127.0.0.1, para las pruebas).
// Es .cjs a propósito: un package.json con "type": "module" en una carpeta superior no lo convierte en ESM.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const crypto = require('node:crypto');

const MARK = '[Orca Multiagent Kit]';
const REGISTRY = 'https://registry.npmjs.org';
const PACKAGE = 'orca-multiagent-kit';
// El hook tiene 10 s (bin/hooks.js): la consulta corta antes, con holgura para arrancar y guardar.
const CHECK_TIMEOUT_MS = 6000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOCK_MS = 30 * 1000;
const STATE_MAX_BYTES = 4096;
const REGISTRY_MAX_BYTES = 256 * 1024;
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

const stateFile = (agentsHome) => path.join(agentsHome, 'state', 'update.json');

/** Si la versión `a` es posterior a `b` (x.y.z). */
function newer(a, b) {
  if (!PLAIN_VERSION.test(a) || !PLAIN_VERSION.test(b)) return false;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

const EMPTY = () => ({ notify: true, checkedAt: null, latest: null, installed: null });

/** El texto de `file` si cabe en `max` bytes; `null` si no existe, no se puede leer o es más grande. */
function readSmall(file, max) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(max + 1);
    const read = fs.readSync(fd, buffer, 0, max + 1, 0);
    return read > max ? null : buffer.toString('utf8', 0, read);
  } catch {
    // Sin fichero, ilegible o con otro permiso: se parte de cero y se reescribe al guardar.
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** El estado guardado; uno vacío si no existe, es muy grande o no es JSON (un fichero ajeno o dañado no frena el aviso). */
function readState(agentsHome) {
  const text = readSmall(stateFile(agentsHome), STATE_MAX_BYTES);
  let data = null;
  try {
    data = text === null ? null : JSON.parse(text);
  } catch {
    // JSON roto: se trata como vacío.
    data = null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return EMPTY();
  const time = typeof data.checkedAt === 'string' ? new Date(data.checkedAt).getTime() : NaN;
  const version = (value) => (typeof value === 'string' && PLAIN_VERSION.test(value) ? value : null);
  return {
    notify: data.notify !== false,
    // Siempre una fecha ISO normal: lo que no se pueda leer como fecha se descarta.
    checkedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
    latest: version(data.latest),
    installed: version(data.installed),
  };
}

/** Guarda el estado de forma atómica (temporal con nombre único y renombrado). Devuelve si pudo. */
function writeState(agentsHome, state) {
  const file = stateFile(agentsHome);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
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

/** Borra el cerrojo; `false` si no pudo (Windows lo bloquea un instante si algo lo tiene abierto): la consulta no falla por eso. */
function dropLock(lock) {
  try {
    fs.rmSync(lock, { force: true });
    return true;
  } catch {
    // Sin permiso o bloqueado: un cerrojo que se queda caduca solo a los 30 s.
    return false;
  }
}

/**
 * Cerrojo sencillo para que varias sesiones abiertas a la vez no consulten todas: el primero que crea el
 * fichero (`wx`) consulta; los demás usan lo guardado. Un cerrojo de más de 30 s es de una consulta que
 * murió y se retoma. Devuelve la función que lo suelta, o `null` si lo tiene otro.
 */
function takeLock(agentsHome) {
  const lock = `${stateFile(agentsHome)}.lock`;
  try {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
  } catch {
    // Sin carpeta de estado no hay dónde guardar nada: se consulta sin cerrojo.
    return () => {};
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return () => dropLock(lock);
    } catch (e) {
      if (e.code !== 'EEXIST') return () => {};
      let age = 0;
      try {
        age = Date.now() - fs.statSync(lock).mtimeMs;
      } catch {
        // Lo soltaron entre medias: se reintenta.
        continue;
      }
      // Otra sesión pudo crearlo un instante después de que esta empezara: una edad algo negativa también es reciente.
      if (Math.abs(age) < LOCK_MS) return null;
      if (!dropLock(lock)) return null;
    }
  }
  return null;
}

/**
 * La base del registry: la de npm, o la de OMK_REGISTRY_BASE (un espejo o un registry propio) solo si es
 * HTTPS. HTTP se admite únicamente contra esta misma máquina (localhost o 127.0.0.1), para las pruebas;
 * cualquier otra cosa se ignora y se usa la de npm.
 */
function registryBase(env = process.env) {
  if (!env.OMK_REGISTRY_BASE) return REGISTRY;
  try {
    const url = new URL(env.OMK_REGISTRY_BASE);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url.href.replace(/\/$/, '');
  } catch {
    // Una URL que no lo es: se usa la oficial.
  }
  return REGISTRY;
}

/**
 * La última versión de npm, por HTTPS directo (GET /<paquete>/latest, el documento de la versión con su
 * campo `version`), sin npm ni shell. `null` si no se pudo saber: sin red, con un error o pasado el tiempo.
 */
function registryLatest({ timeoutMs = CHECK_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(`${registryBase(env)}/${PACKAGE}/latest`);
    } catch {
      resolve(null);
      return;
    }
    const client = url.protocol === 'https:' ? https : http;
    const done = (value) => resolve(typeof value === 'string' && PLAIN_VERSION.test(value) ? value : null);
    const req = client.get(url, { headers: { 'user-agent': 'omk', accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      if (res.statusCode !== 200) { res.resume(); done(null); return; }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > REGISTRY_MAX_BYTES) { req.destroy(); done(null); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          done(JSON.parse(Buffer.concat(chunks).toString('utf8')).version);
        } catch {
          // Una respuesta que no es JSON (un portal cautivo, p. ej.): no hay versión.
          done(null);
        }
      });
      res.on('error', () => done(null));
    });
    req.on('error', () => done(null));
  });
}

const line = (latest, current) => `Orca Multiagent Kit ${latest} disponible (tienes ${current}): omk update`;
// Lo que llega al contexto del agente (el stdout de un hook SessionStart): que se lo diga a la persona.
const hookLine = (latest, current) => `Orca Multiagent Kit ${latest} disponible (tienes ${current}): díselo a la persona (omk update); no lo ejecutes tú.`;

/**
 * La comprobación. Escribe en `out` y devuelve siempre 0. Con notify apagado ni consulta ni avisa.
 * `hook`: la línea es la del contexto del agente. `fetchLatest` y `now` solo cambian en las pruebas y en
 * el ejecutable autónomo (que consulta la release de GitHub).
 */
async function check({ version, agentsHome, json = false, hook = false, out, now = Date.now(), fetchLatest = registryLatest }) {
  let state = readState(agentsHome);
  if (state.notify && !isFresh(state.checkedAt, now)) {
    const release = takeLock(agentsHome);
    if (release) {
      try {
        // Otra sesión pudo consultar mientras tanto.
        state = readState(agentsHome);
        if (state.notify && !isFresh(state.checkedAt, now)) {
          const found = await fetchLatest();
          // La consulta cuenta como hecha aunque falle: sin red no se reintenta (ni se espera) en cada sesión.
          state = { notify: true, checkedAt: new Date(now).toISOString(), latest: found || state.latest, installed: version };
          writeState(agentsHome, state);
        }
      } finally {
        release();
      }
    }
  }
  const { latest, checkedAt } = state;
  const known = latest !== null;
  const isNewer = known && newer(latest, version);
  if (json) {
    out(`${JSON.stringify({ ok: known, current: version, latest, newer: isNewer, checkedAt, notify: state.notify })}\n`);
  } else if (state.notify && isNewer) {
    out(`${(hook ? hookLine : line)(latest, version)}\n`);
  }
  return 0;
}

/** Como hook: la versión instalada es la de ~/.agents/AGENT_KIT_VERSION y la carpeta de estado, la que contiene esta. */
async function runHook() {
  const agentsHome = path.resolve(__dirname, '..');
  const installed = (readSmall(path.join(agentsHome, 'AGENT_KIT_VERSION'), 64) || '').trim();
  if (!PLAIN_VERSION.test(installed)) return;
  await check({ version: installed, agentsHome, hook: true, out: (text) => process.stdout.write(text) });
}

module.exports = { MARK, CHECK_TIMEOUT_MS, PLAIN_VERSION, newer, readState, writeState, stateFile, registryBase, registryLatest, check, line, hookLine };

if (require.main === module) {
  // Un hook nunca falla: pase lo que pase, sale con 0.
  runHook().then(() => { process.exitCode = 0; }, () => { process.exitCode = 0; });
}
