// Aviso de versión nueva del kit, lado del worker. No lanza `omk` ni abre terminales: ningún ejecutable
// se resuelve desde un workspace ni por el PATH (en Windows, `omk.cmd` buscaría `node.cmd` en el
// proyecto y ejecutaría su código). Lee la caché que deja el aviso del kit (`~/.agents/state/update.json`,
// con la versión instalada en `~/.agents/AGENT_KIT_VERSION`) y, para ponerla al día, ejecuta una vez al día
// el lanzador autónomo `~/.agents/hooks/omk-notice.cjs` con rutas absolutas y la carpeta del usuario como
// cwd (src/worker/system.ts). Si hay una versión más nueva que la instalada y el aviso no está apagado
// (`notify`), la tarjeta sale en Avisos (src/worker/notices.ts). Sin kit, sin lanzador, sin red o con el
// aviso apagado no sale nada, y con el aviso apagado no se lanza nada.
// Lo guardado (`update.v1`) es solo la versión descartada: reiniciar el worker no la resucita.
import type { JsonValue } from 'orca/worker'
import type { UpdateInfo } from '../protocol.ts'
import type { KitContext } from './context.ts'

export const UPDATE_KEY = 'update.v1'
export const MUTE_COMMAND = 'omk update --notify off'

/** Esperas del aviso; los tests las acortan. */
export const versionTiming = {
  /** Tras arrancar el worker, para no competir con el arranque de Orca. */
  startMs: 20_000,
  /** Cada cuánto se vuelve a leer la caché y la versión instalada (solo lectura, sin red). */
  readMs: 60 * 60 * 1000,
  dayMs: 24 * 60 * 60 * 1000,
  /** Primer reintento del lanzador si falla; se duplica en cada fallo hasta un día. */
  retryMs: 15 * 60 * 1000
}

// X.Y.Z sin ceros a la izquierda y hasta seis dígitos por número: otra cosa no es una versión del kit y no se compara.
const PLAIN_VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const STATE_MAX = 4096

type Stored = { dismissed: string | null }
type Known = { latest: string; installed: string; notify: boolean }

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))
const version = (value: unknown): value is string => typeof value === 'string' && PLAIN_VERSION.test(value)

/** Si la versión `a` es posterior a `b` (x.y.z); si alguna no lo es, no. */
export function newer(a: string, b: string): boolean {
  if (!version(a) || !version(b)) return false
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

function parseStored(value: unknown): Stored {
  const dismissed = typeof value === 'object' && value !== null ? (value as Record<string, unknown>).dismissed : null
  return { dismissed: version(dismissed) ? dismissed : null }
}

/**
 * Lo que dicen los dos ficheros del kit: la última versión conocida, la instalada y si el aviso está
 * encendido. `null` si no hay con qué comparar (sin caché, JSON roto, sin versión instalada). Son textos
 * de disco: solo se admite el contrato exacto del lanzador (bin/notice.js, hooks/omk-notice.cjs).
 */
/**
 * Si el aviso está encendido según el texto de la caché. Sin caché (aún no hay) o con un JSON que no es
 * un objeto, encendido, como lo lee el lanzador; solo `notify: false` lo apaga.
 */
export function notifyOf(state: string | null): boolean {
  if (state === null) return true
  try {
    const data: unknown = JSON.parse(state)
    return !(typeof data === 'object' && data !== null && (data as Record<string, unknown>).notify === false)
  } catch {
    // JSON roto: el lanzador lo trata como vacío (encendido) y lo reescribe.
    return true
  }
}

export function parseKit(files: { state: string | null; installed: string | null }): Known | null {
  const installed = (files.installed ?? '').trim()
  if (!version(installed) || files.state === null || files.state.length > STATE_MAX) return null
  let data: unknown
  try {
    data = JSON.parse(files.state)
  } catch {
    // JSON roto o a medio escribir: sin caché que leer; se lee otra vez en la siguiente vuelta.
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const { latest, notify } = data as Record<string, unknown>
  return version(latest) ? { latest, installed, notify: notify !== false } : null
}

export type VersionDeps = {
  /** Abre un terminal con `command` y lo sigue como acción (`runOmk` de src/worker.ts). */
  run: (title: string, command: string) => Promise<string>
  /** Convierte el resultado o el error de una acción en la respuesta al panel. */
  fromPanel: (label: string, run: () => Promise<string>) => Promise<{ message: string }>
  sleep: (ms: number) => Promise<void>
}

export function registerVersionCheck(ctx: KitContext, { run, fromPanel, sleep }: VersionDeps): void {
  let stored: Stored = { dismissed: null }
  // Lo último leído de disco; la versión instalada se relee en cada vuelta, antes de pintar.
  let known: Known | null = null
  // Desde cuándo se ve la versión que se avisa: no se reinicia en cada lectura.
  let seen: { latest: string; at: number } | null = null

  const save = () => {
    void ctx.storage.set(UPDATE_KEY, stored as unknown as JsonValue).catch((error: unknown) => {
      ctx.log(`versión: no pude guardar «${UPDATE_KEY}»: ${describeError(error)}`)
    })
  }

  // La tarjeta sale si hay una versión más nueva que la instalada, el aviso está encendido y es más nueva
  // que la que se descartó (no basta con que sea distinta).
  const publish = () => {
    let info: UpdateInfo | null = null
    if (known !== null && known.notify && newer(known.latest, known.installed)) {
      if (stored.dismissed === null || newer(known.latest, stored.dismissed)) info = { current: known.installed, latest: known.latest }
    }
    if (info !== null && seen?.latest !== info.latest) seen = { latest: info.latest, at: Date.now() }
    ctx.emit('update', { info, at: seen?.at ?? Date.now() })
  }

  // Lee la caché y la versión instalada. Devuelve si el aviso está encendido, o `null` si no se pudo leer
  // algo (enlace, fichero enorme, error de disco): sin saber si está apagado no se lanza nada.
  const read = async (): Promise<boolean | null> => {
    try {
      const files = await ctx.system.readKitUpdate()
      known = parseKit(files)
      return notifyOf(files.state)
    } catch (error) {
      ctx.log(`versión: no pude leer la caché del aviso: ${describeError(error)}`)
      known = null
      return null
    }
  }

  let failures = 0
  let nextRefresh = 0
  // Una vuelta: lee, y si el aviso está encendido y toca (una vez al día; con backoff si falla) pone al
  // día la caché con el lanzador del kit. Con el aviso apagado, o sin poder leer la caché para saberlo
  // (falta la versión instalada, fichero enorme o enlace), no lanza nada.
  const tick = async () => {
    const on = await read()
    if (on !== true || Date.now() < nextRefresh) return publish()
    try {
      await ctx.system.refreshKitUpdate()
      failures = 0
      nextRefresh = Date.now() + versionTiming.dayMs
      await read()
    } catch (error) {
      failures += 1
      nextRefresh = Date.now() + Math.min(versionTiming.dayMs, versionTiming.retryMs * 2 ** (failures - 1))
      ctx.log(`versión: no pude poner al día la caché del aviso (intento ${failures}): ${describeError(error)}`)
      await read()
    }
    publish()
  }

  const loop = async () => {
    await sleep(versionTiming.startMs)
    try {
      stored = parseStored(await ctx.storage.get(UPDATE_KEY))
    } catch (error) {
      ctx.log(`versión: no pude leer «${UPDATE_KEY}»: ${describeError(error)}`)
    }
    for (;;) {
      await tick()
      await sleep(versionTiming.readMs)
    }
  }
  void loop().catch((error: unknown) => ctx.log(`versión: dejé de comprobar: ${describeError(error)}`))

  ctx.on('updateDismissed', ({ latest }) => {
    stored = { dismissed: latest }
    save()
  })

  // «No avisar más»: `omk update --notify off` como cualquier acción del kit, y la tarjeta se va.
  ctx.panels.handle('update.mute', () =>
    fromPanel('update.mute', async () => {
      const message = await run('omk update --notify off', MUTE_COMMAND)
      if (known !== null) stored = { dismissed: known.latest }
      save()
      publish()
      return message
    })
  )
}
