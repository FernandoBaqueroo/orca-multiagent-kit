// El aviso de versión nueva del worker: la comprobación diaria con `omk update --check --json` en un
// terminal en segundo plano, la tarjeta de Avisos y lo que la quita (descartar, «No avisar más»).
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { NoticeItem } from '../protocol.ts'
import * as main from '../worker.ts'
import { CHECK_COMMAND, MUTE_COMMAND, UPDATE_KEY, parseCheck, versionTiming } from './version.ts'

const DAY = 24 * 60 * 60 * 1000
const FIN = '[omk:fin] update salida=0'
const json = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ ok: true, current: '1.9.1', latest: '1.10.0', newer: true, checkedAt: '2026-12-03T08:00:00.000Z', notify: true, ...patch })
// Lo que pinta el terminal: la orden tecleada, el JSON y la línea de cierre.
const screen = (body: string | null, fin = FIN) => [`$ ${CHECK_COMMAND} --exit-marker`, ...(body === null ? [] : [body]), '', fin]

const SAVED = { ...versionTiming }
let worker: TestWorker | undefined
beforeEach(() => {
  Object.assign(versionTiming, { startMs: 0, pollMs: 1, maxMs: 200, retryMs: DAY })
})
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  Object.assign(versionTiming, SAVED)
})

type Options = { lines?: string[]; storage?: Record<string, JsonValue>; workspace?: boolean }
const start = async ({ lines = screen(json()), storage, workspace = true }: Options = {}) => {
  worker = await mountWorker(main, {
    host: mockHost({
      storage,
      results: {
        'workspace.readContext': workspace ? { workspaceId: 'w1', branch: 'main', displayName: 'app', terminals: [] } : null,
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'refs/heads/main', hostId: null }],
          truncated: false
        },
        'agents.list': { agents: [] },
        'terminal.create': { terminalId: 'tv' },
        'terminal.read': { lines, truncated: false },
        'terminal.close': { closed: true },
        'notifications.show': { delivered: true },
        'statusBar.update': { ok: true }
      }
    })
  })
  return worker
}

const settle = (ms = 40) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const list = async (w: TestWorker) => ((await w.request('notices.list')) as { items: NoticeItem[] }).items
const card = async (w: TestWorker) => (await list(w)).find(({ kind }) => kind === 'update')
const stored = (w: TestWorker) => w.host.data().storage[UPDATE_KEY] as { checkedAt: number; info: unknown; dismissed: string | null } | undefined

test('parseCheck: solo avisa con el contrato exacto, newer y el aviso encendido', () => {
  assert.deepEqual(parseCheck(screen(json())), { current: '1.9.1', latest: '1.10.0' })
  assert.equal(parseCheck(screen(json({ newer: false }))), null)
  assert.equal(parseCheck(screen(json({ ok: false, latest: null, newer: false }))), null)
  assert.equal(parseCheck(screen(json({ notify: false }))), null)
  assert.equal(parseCheck(screen(null)), null)
  assert.equal(parseCheck(['{"ok":true,"current":"1.9.1"']), null)
  // Texto de un terminal: una versión que no es X.Y.Z no pasa.
  assert.equal(parseCheck(screen(json({ latest: '1.10.0; rm -rf ~' }))), null)
  assert.equal(parseCheck(screen(json({ current: 3 }))), null)
})

test('parseCheck: junta la línea que un terminal estrecho parte y toma la última salida', () => {
  const text = json()
  const wrapped = [`$ ${CHECK_COMMAND}`, text.slice(0, 50), text.slice(50, 100), text.slice(100), FIN]
  assert.deepEqual(parseCheck(wrapped), { current: '1.9.1', latest: '1.10.0' })
  assert.deepEqual(parseCheck([json({ latest: '1.9.5' }), ...screen(json())]), { current: '1.9.1', latest: '1.10.0' })
})

test('con versión nueva, lanza la comprobación en un terminal, saca la tarjeta y cierra el terminal', async () => {
  const w = await start()
  await settle()
  const item = await card(w)
  assert.equal(item?.title, 'Hay una versión nueva del kit: 1.10.0 (tienes 1.9.1)')
  assert.deepEqual(item?.update, { current: '1.9.1', latest: '1.10.0' })
  assert.equal(item?.canReply, false)
  assert.deepEqual(w.host.callsOf('terminal.create'), [{ workspaceId: 'w1', title: 'omk update --check', command: `${CHECK_COMMAND} --exit-marker` }])
  assert.deepEqual(w.host.callsOf('terminal.close'), [{ terminalId: 'tv' }])
  assert.equal(stored(w)?.dismissed, null)
  assert.ok(w.posts.some(({ event }) => event === 'notices.changed'))
  // La tarjeta no dispara notificaciones de escritorio ni deja nada en el historial.
  assert.equal(w.host.callsOf('notifications.show').length, 0)
  assert.deepEqual(w.refusals, [])
})

test('sin versión nueva, con el aviso apagado, sin red o con un omk anterior no sale nada', async () => {
  for (const lines of [
    screen(json({ newer: false, latest: '1.9.1' })),
    screen(json({ notify: false })),
    screen(json({ ok: false, latest: null, newer: false })),
    screen(null),
    ['omk: Opcion desconocida: --exit-marker']
  ]) {
    const w = await start({ lines })
    await settle()
    assert.equal(await card(w), undefined)
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
    worker = undefined
  }
})

test('sin omk en el PATH no avisa ni pregunta, y no vuelve a probar hasta mañana', async () => {
  const w = await start({ lines: ['omk : The term \'omk\' is not recognized as the name of a cmdlet'] })
  await settle()
  assert.equal(await card(w), undefined)
  assert.equal(w.host.callsOf('terminal.create').length, 1)
  assert.ok(w.logs.some((line) => line.includes('omk no está instalado')))
  assert.ok((stored(w)?.checkedAt ?? 0) > 0)
})

test('sin workspace activo no abre terminal, lo apunta en el log y lo reintenta', async () => {
  Object.assign(versionTiming, { retryMs: 10 })
  const w = await start({ workspace: false })
  await settle(60)
  assert.equal(await card(w), undefined)
  assert.equal(w.host.callsOf('terminal.create').length, 0)
  assert.ok(w.logs.some((line) => line.startsWith('versión: comprobación no hecha')))
  assert.equal(stored(w), undefined)
  // Reintenta: cada intento vuelve a mirar el workspace.
  assert.ok(w.host.callsOf('workspace.readContext').length > 1)
})

test('un terminal que no termina a tiempo no deja tarjeta, se cierra y se reintenta', async () => {
  const w = await start({ lines: [`$ ${CHECK_COMMAND}`] })
  await settle(300)
  assert.equal(await card(w), undefined)
  assert.ok(w.logs.some((line) => line.includes('no terminó a tiempo')))
  assert.ok(w.host.callsOf('terminal.close').length >= 1)
  assert.equal(stored(w), undefined)
})

test('una comprobación de hace menos de un día no repite la consulta pero enseña la tarjeta guardada', async () => {
  const w = await start({
    storage: { [UPDATE_KEY]: { checkedAt: Date.now() - 3_600_000, info: { current: '1.9.1', latest: '1.10.0' }, dismissed: null } }
  })
  await settle()
  assert.equal((await card(w))?.update?.latest, '1.10.0')
  assert.equal(w.host.callsOf('terminal.create').length, 0)
})

test('una comprobación de hace más de un día, o con la fecha en el futuro, se repite', async () => {
  for (const checkedAt of [Date.now() - DAY - 1000, Date.now() + DAY]) {
    const w = await start({ storage: { [UPDATE_KEY]: { checkedAt, info: null, dismissed: null } } })
    await settle()
    assert.equal(w.host.callsOf('terminal.create').length, 1)
    assert.equal((await card(w))?.update?.latest, '1.10.0')
    await w.deactivate()
    worker = undefined
  }
})

test('un estado guardado dañado se ignora y se vuelve a consultar', async () => {
  const w = await start({ storage: { [UPDATE_KEY]: { checkedAt: 'ayer', info: { current: 'x', latest: 7 }, dismissed: { a: 1 } } } })
  await settle()
  assert.equal(w.host.callsOf('terminal.create').length, 1)
  assert.equal((await card(w))?.update?.latest, '1.10.0')
})

test('descartarla la oculta hasta la siguiente versión, también tras reiniciar', async () => {
  const w = await start()
  await settle()
  const result = await w.request('notices.dismiss', { id: 'update' })
  assert.match(result.message, /Descartado: Hay una versión nueva del kit: 1\.10\.0/)
  assert.equal(await card(w), undefined)
  assert.equal(stored(w)?.dismissed, '1.10.0')
  const saved = JSON.parse(JSON.stringify(stored(w))) as JsonValue
  await w.deactivate()
  worker = undefined
  // Reiniciado el mismo día con lo guardado: sigue oculta y no consulta.
  const again = await start({ storage: { [UPDATE_KEY]: saved } })
  await settle()
  assert.equal(await card(again), undefined)
  assert.equal(again.host.callsOf('terminal.create').length, 0)
  await again.deactivate()
  worker = undefined
  // Al día siguiente sale una versión más nueva que la descartada: vuelve.
  const next = await start({
    lines: screen(json({ latest: '1.11.0' })),
    storage: { [UPDATE_KEY]: { ...(saved as Record<string, JsonValue>), checkedAt: Date.now() - DAY - 1000 } }
  })
  await settle()
  assert.equal((await card(next))?.update?.latest, '1.11.0')
})

test('«No avisar más» lanza omk update --notify off como acción y quita la tarjeta', async () => {
  const w = await start()
  await settle()
  const result = await w.request('update.mute')
  assert.match(result.message, /omk update --notify off/)
  const creates = w.host.callsOf('terminal.create') as { title: string; command: string }[]
  assert.deepEqual(creates.at(-1), { workspaceId: 'w1', title: 'omk update --notify off', command: `${MUTE_COMMAND} --exit-marker` })
  assert.equal(await card(w), undefined)
  assert.equal(stored(w)?.dismissed, '1.10.0')
})

test('si «No avisar más» no se puede lanzar, el error llega al panel y la tarjeta se queda', async () => {
  const w = await start()
  await settle()
  w.host.respond('terminal.create', () => {
    throw hostError('unavailable', 'sin terminal')
  })
  await assert.rejects(w.request('update.mute'), /sin terminal/)
  assert.ok(await card(w))
  assert.equal(stored(w)?.dismissed, null)
})

test('el aviso es solo de lectura: nunca lanza omk update ni responde por la tarjeta', async () => {
  const w = await start()
  await settle()
  const commands = (w.host.callsOf('terminal.create') as { command: string }[]).map(({ command }) => command)
  assert.deepEqual(commands, [`${CHECK_COMMAND} --exit-marker`])
  await assert.rejects(w.request('notices.reply', { id: 'update', text: 'sí' }), /no se le puede escribir/)
})
