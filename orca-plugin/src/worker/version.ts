// Aviso de versión nueva del kit, lado del worker. Al arrancar y como mucho una vez al día lanza
// `omk update --check --json` en un terminal en segundo plano del workspace activo, lee su salida con
// `terminal.read` (es la única vía que tiene un plugin: no hay API para ejecutar un comando y leer su
// resultado) y cierra el terminal. Si hay una versión más nueva y el aviso no está apagado, la tarjeta
// sale en Avisos (src/worker/notices.ts). Un fallo (sin workspace, sin `omk`, sin red, un `omk`
// anterior) no enseña nada: se apunta en el log y se reintenta; nunca se pregunta ni se actualiza.
// Lo guardado (`update.v1`) hace que reiniciar el worker no repita la consulta ni resucite lo descartado.
import type { JsonValue } from 'orca/worker'
import { EXIT_MARKER_FLAG, exitCodeOf, isMissingCommand, lacksExitMarker } from '../kit.ts'
import type { UpdateInfo } from '../protocol.ts'
import type { KitContext } from './context.ts'

export const UPDATE_KEY = 'update.v1'
// `--dry-run` es un seguro: un `omk` anterior al aviso no conoce `--check` y lo ignoraría, pero con
// `--dry-run` su `omk update` solo simula. El `omk` nuevo atiende `--check` antes y no lo mira.
export const CHECK_COMMAND = 'omk update --check --json --dry-run'
export const MUTE_COMMAND = 'omk update --notify off'

/** Esperas de la comprobación; los tests las acortan. */
export const versionTiming = {
  /** Tras arrancar el worker, para no competir con el arranque de Orca ni con el primer workspace. */
  startMs: 20_000,
  pollMs: 500,
  /** Lo que se espera a que `omk` termine (una consulta a npm sin red puede tardar). */
  maxMs: 60_000,
  dayMs: 24 * 60 * 60 * 1000,
  /** Si no se pudo comprobar (sin workspace, terminal que falla): cuándo se vuelve a intentar. */
  retryMs: 15 * 60 * 1000
}

const READ_LINES = 200
// El JSON ocupa una línea, pero un terminal estrecho puede partirla: se juntan hasta tantas.
const JSON_LINES_MAX = 4
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/

type State = { checkedAt: number; info: UpdateInfo | null; dismissed: string | null }
const EMPTY: State = { checkedAt: 0, info: null, dismissed: null }

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))
const version = (value: unknown): value is string => typeof value === 'string' && PLAIN_VERSION.test(value)

function parseInfo(value: unknown): UpdateInfo | null {
  if (typeof value !== 'object' || value === null) return null
  const { current, latest } = value as Record<string, unknown>
  return version(current) && version(latest) ? { current, latest } : null
}

function parseState(value: unknown): State {
  if (typeof value !== 'object' || value === null) return EMPTY
  const { checkedAt, info, dismissed } = value as Record<string, unknown>
  return {
    checkedAt: typeof checkedAt === 'number' && Number.isFinite(checkedAt) ? checkedAt : 0,
    info: parseInfo(info),
    dismissed: version(dismissed) ? dismissed : null
  }
}

/**
 * Lo que la salida de `omk update --check --json` pide avisar: la versión instalada y la nueva, o
 * `null` si no hay nada que avisar (sin red o error, ya al día, avisos apagados, salida que no es el JSON).
 * La salida es texto de un terminal: solo se admite el contrato exacto (U2: `{ok,current,latest,newer,checkedAt,notify}`).
 */
export function parseCheck(lines: readonly string[]): UpdateInfo | null {
  let start = -1
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^\s*\{\s*"ok"/.test(lines[i] ?? '')) {
      start = i
      break
    }
  }
  if (start === -1) return null
  let text = ''
  let parsed: unknown
  for (let i = start; i < Math.min(lines.length, start + JSON_LINES_MAX); i += 1) {
    text += (lines[i] ?? '').trim()
    try {
      parsed = JSON.parse(text)
      break
    } catch {
      // Línea partida por el ancho del terminal: se sigue con la siguiente.
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const { ok, newer, notify } = parsed as Record<string, unknown>
  if (ok !== true || newer !== true || notify === false) return null
  return parseInfo(parsed)
}

type Checked = { done: true; info: UpdateInfo | null } | { done: false }

export type VersionDeps = {
  /** Abre un terminal con `command` y lo sigue como acción (`runOmk` de src/worker.ts). */
  run: (title: string, command: string) => Promise<string>
  /** El workspace activo; lanza si no hay. */
  workspaceId: () => Promise<string>
  /** Convierte el resultado o el error de una acción en la respuesta al panel. */
  fromPanel: (label: string, run: () => Promise<string>) => Promise<{ message: string }>
  sleep: (ms: number) => Promise<void>
}

export function registerVersionCheck(ctx: KitContext, { run, workspaceId, fromPanel, sleep }: VersionDeps): void {
  let state = EMPTY

  const save = () => {
    void ctx.storage.set(UPDATE_KEY, state as unknown as JsonValue).catch((error: unknown) => {
      ctx.log(`versión: no pude guardar «${UPDATE_KEY}»: ${describeError(error)}`)
    })
  }

  // La tarjeta sale si hay versión nueva y no es la que se descartó.
  const publish = () => {
    const { info, dismissed } = state
    ctx.emit('update', { info: info !== null && info.latest !== dismissed ? info : null, at: state.checkedAt || Date.now() })
  }

  const closeTerminal = async (terminalId: string) => {
    try {
      await ctx.host.call('terminal.close', { terminalId })
    } catch (error) {
      ctx.log(`versión: no pude cerrar el terminal de la comprobación: ${describeError(error)}`)
    }
  }

  // Lanza la comprobación y espera su salida. `done: false` si no se pudo hacer (se reintenta pronto).
  const check = async (): Promise<Checked> => {
    let terminalId: string | undefined
    try {
      const workspace = await workspaceId()
      ;({ terminalId } = await ctx.host.call('terminal.create', {
        workspaceId: workspace,
        title: 'omk update --check',
        command: `${CHECK_COMMAND} ${EXIT_MARKER_FLAG}`
      }))
      const deadline = Date.now() + versionTiming.maxMs
      while (Date.now() <= deadline) {
        await sleep(versionTiming.pollMs)
        const { lines } = await ctx.host.call('terminal.read', { terminalId, maxLines: READ_LINES })
        if (exitCodeOf(lines) !== null) return { done: true, info: parseCheck(lines) }
        if (isMissingCommand(lines) || lacksExitMarker(lines)) {
          ctx.log('versión: omk no está instalado o es anterior al aviso de versión: no se comprueba hasta mañana')
          return { done: true, info: null }
        }
      }
      ctx.log('versión: omk update --check no terminó a tiempo; se reintenta')
      return { done: false }
    } catch (error) {
      ctx.log(`versión: comprobación no hecha, se reintenta: ${describeError(error)}`)
      return { done: false }
    } finally {
      if (terminalId !== undefined) await closeTerminal(terminalId)
    }
  }

  // Una comprobación; devuelve cuánto esperar hasta la siguiente.
  const tick = async (): Promise<number> => {
    const result = await check()
    if (!result.done) return versionTiming.retryMs
    state = { ...state, checkedAt: Date.now(), info: result.info }
    save()
    publish()
    return versionTiming.dayMs
  }

  const loop = async () => {
    await sleep(versionTiming.startMs)
    try {
      state = parseState(await ctx.storage.get(UPDATE_KEY))
    } catch (error) {
      ctx.log(`versión: no pude leer «${UPDATE_KEY}»: ${describeError(error)}`)
    }
    publish()
    // Una consulta de hace menos de un día vale; una fecha futura (reloj cambiado) no.
    const age = Date.now() - state.checkedAt
    let wait = state.checkedAt > 0 && age >= 0 && age < versionTiming.dayMs ? versionTiming.dayMs - age : 0
    for (;;) {
      if (wait > 0) await sleep(wait)
      wait = await tick()
    }
  }
  void loop().catch((error: unknown) => ctx.log(`versión: dejé de comprobar: ${describeError(error)}`))

  ctx.on('updateDismissed', ({ latest }) => {
    state = { ...state, dismissed: latest }
    save()
  })

  // «No avisar más»: `omk update --notify off` como cualquier acción del kit, y la tarjeta se va.
  ctx.panels.handle('update.mute', () =>
    fromPanel('update.mute', async () => {
      const message = await run('omk update --notify off', MUTE_COMMAND)
      if (state.info !== null) state = { ...state, dismissed: state.info.latest }
      save()
      publish()
      return message
    })
  )
}
