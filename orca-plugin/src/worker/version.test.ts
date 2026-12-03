// El aviso de versión nuevo del worker: lee la caché del kit y pone al día con el lanzador autónomo, sin
// abrir terminales ni lanzar `omk`; la tarjeta de Avisos y lo que la quita (descartar, «No avisar más»).
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { NoticeItem } from '../protocol.ts'
import * as main from '../worker.ts'
import type { KitSystem, KitUpdateFiles } from './system.ts'
import { MUTE_COMMAND, UPDATE_KEY, newer, notifyOf, parseKit, versionTiming } from './version.ts'

const state = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ notify: true, checkedAt: '2026-12-03T08:00:00.000Z', latest: '1.10.0', installed: '1.9.1', ...patch })
const files = (patch: Record<string, unknown> = {}, installed: string | null = '1.9.1\n'): KitUpdateFiles => ({ state: state(patch), installed })

const SAVED = { ...versionTiming }
let worker: TestWorker | undefined
let previous: KitSystem
beforeEach(() => {
  previous = main.hostSystem.current
  Object.assign(versionTiming, { startMs: 0, readMs: 5, retryMs: 20 })
})
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  main.hostSystem.current = previous
  Object.assign(versionTiming, SAVED)
})

// Lo que ve el worker de `~/.agents`: `current` se puede cambiar entre vueltas; `refresh` cuenta los lanzamientos.
type Disk = { current: KitUpdateFiles | (() => KitUpdateFiles); refresh?: () => void }
const fakeDisk = (disk: Disk) => {
  const refreshes: number[] = []
  main.hostSystem.current = {
    ...previous,
    readKitUpdate: async () => (typeof disk.current === 'function' ? disk.current() : disk.current),
    refreshKitUpdate: async () => {
      refreshes.push(Date.now())
      disk.refresh?.()
    }
  }
  return refreshes
}

const start = async (storage?: Record<string, JsonValue>) => {
  worker = await mountWorker(main, {
    host: mockHost({
      storage,
      results: {
        // Sin workspace enfocado: el aviso no lo necesita.
        'workspace.readContext': null,
        'workspace.list': { workspaces: [], truncated: false },
        'agents.list': { agents: [] },
        'terminal.create': { terminalId: 'tm' },
        'terminal.read': { lines: [], truncated: false },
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
const stored = (w: TestWorker) => w.host.data().storage[UPDATE_KEY] as { dismissed: string | null } | undefined

test('newer: compara x.y.z y no se fía de lo que no es una versión', () => {
  assert.equal(newer('1.10.0', '1.9.1'), true)
  assert.equal(newer('1.9.1', '1.9.1'), false)
  assert.equal(newer('1.9.0', '1.9.1'), false)
  assert.equal(newer('2.0.0', '1.99.99'), true)
  assert.equal(newer('1.10.0-beta', '1.9.1'), false)
  assert.equal(newer('1.10', '1.9.1'), false)
  assert.equal(newer('01.10.0', '1.9.1'), false)
  // Tope de dígitos: un número kilométrico no es una versión del kit.
  assert.equal(newer(`${'9'.repeat(7)}.0.0`, '1.9.1'), false)
  assert.equal(newer('1.10.0', `1.${'9'.repeat(400)}.1`), false)
})

test('parseKit: solo el contrato exacto de la caché y una versión instalada válida', () => {
  assert.deepEqual(parseKit(files()), { latest: '1.10.0', installed: '1.9.1', notify: true })
  assert.deepEqual(parseKit(files({ notify: false })), { latest: '1.10.0', installed: '1.9.1', notify: false })
  assert.equal(parseKit(files({ latest: null })), null)
  assert.equal(parseKit(files({ latest: '1.10.0; rm -rf ~' })), null)
  assert.equal(parseKit(files({ latest: `${'9'.repeat(7)}.0.0` })), null)
  assert.equal(parseKit(files({}, null)), null)
  assert.equal(parseKit(files({ latest: '01.10.0' })), null)
  assert.equal(parseKit(files({}, 'v1.9.1')), null)
  assert.equal(parseKit({ state: null, installed: '1.9.1' }), null)
  assert.equal(parseKit({ state: '{ roto', installed: '1.9.1' }), null)
  assert.equal(parseKit({ state: '[]', installed: '1.9.1' }), null)
  assert.equal(parseKit({ state: `{"latest":"1.10.0","pad":"${'x'.repeat(5000)}"}`, installed: '1.9.1' }), null)
})

test('con versión nueva sale la tarjeta, sin abrir terminales ni pedir workspace', async () => {
  const refreshes = fakeDisk({ current: files() })
  const w = await start()
  await settle()
  const item = await card(w)
  assert.equal(item?.title, 'Hay una versión nueva del kit: 1.10.0 (tienes 1.9.1)')
  assert.deepEqual(item?.update, { current: '1.9.1', latest: '1.10.0' })
  assert.equal(item?.canReply, false)
  assert.equal(refreshes.length, 1)
  // S2: nada se ejecuta desde el workspace ni por el PATH (el núcleo ya miró el workspace al arrancar, no el aviso).
  for (const method of ['terminal.create', 'terminal.read', 'terminal.close', 'terminal.sendText']) {
    assert.equal(w.host.callsOf(method).length, 0, method)
  }
  assert.equal(w.host.callsOf('notifications.show').length, 0)
  assert.deepEqual(w.refusals, [])
})

test('sin versión nueva, con el kit al día o por delante, o sin caché legible, no sale nada', async () => {
  for (const disk of [
    files({ latest: '1.9.1' }),
    files({ latest: '1.9.0' }),
    { state: null, installed: '1.9.1' },
    { state: '{ roto', installed: '1.9.1' },
    files({}, null)
  ]) {
    fakeDisk({ current: disk })
    const w = await start()
    await settle()
    assert.equal(await card(w), undefined)
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
    worker = undefined
  }
})

test('notifyOf: solo notify:false apaga el aviso', () => {
  assert.equal(notifyOf(null), true)
  assert.equal(notifyOf(state()), true)
  assert.equal(notifyOf(state({ notify: false })), false)
  assert.equal(notifyOf('{ roto'), true)
  assert.equal(notifyOf('[]'), true)
})

test('B3: con el aviso apagado no sale nada y no se lanza nada, falte o no la versión instalada', async () => {
  for (const disk of [files({ notify: false }), files({ notify: false }, null), files({ notify: false, latest: 'x' }, 'v1')]) {
    const refreshes = fakeDisk({ current: disk })
    const w = await start()
    await settle(60)
    assert.equal(await card(w), undefined)
    assert.equal(refreshes.length, 0)
    assert.equal(w.host.callsOf('terminal.create').length, 0)
    await w.deactivate()
    worker = undefined
  }
})

test('B3: si no se puede leer la caché (enlace, más de 4 KiB, error) no se lanza nada', async () => {
  const refreshes: number[] = []
  main.hostSystem.current = {
    ...previous,
    readKitUpdate: async () => {
      throw Object.assign(new Error('update.json pasa de 4096 bytes'), { code: 'unavailable' })
    },
    refreshKitUpdate: async () => void refreshes.push(Date.now())
  }
  const w = await start()
  await settle(60)
  assert.equal(await card(w), undefined)
  assert.equal(refreshes.length, 0)
  assert.ok(w.logs.some((line) => line.includes('no pude leer la caché del aviso')))
})

test('sin versión instalada pero con el aviso encendido sí pone la caché al día (no hay tarjeta)', async () => {
  const refreshes = fakeDisk({ current: files({}, null) })
  const w = await start()
  await settle(60)
  assert.equal(refreshes.length, 1)
  assert.equal(await card(w), undefined)
})

test('pone al día la caché una vez al día aunque lea cada poco, y relee tras el lanzador', async () => {
  let latest = '1.9.1'
  const refreshes = fakeDisk({ current: () => files({ latest }), refresh: () => (latest = '1.10.0') })
  const w = await start()
  await settle(80)
  assert.equal(refreshes.length, 1)
  assert.equal((await card(w))?.update?.latest, '1.10.0')
})

test('F2: si el kit se actualizó por otra vía, la tarjeta se va al releer la versión instalada', async () => {
  let installed = '1.9.1\n'
  fakeDisk({ current: () => files({}, installed) })
  const w = await start()
  await settle()
  assert.ok(await card(w))
  installed = '1.10.0\n'
  await settle(60)
  assert.equal(await card(w), undefined)
  assert.ok(w.posts.filter(({ event }) => event === 'notices.changed').length >= 2)
})

test('si el lanzador falla, no hay tarjeta de más y los reintentos van espaciándose (backoff)', async () => {
  const attempts: number[] = []
  main.hostSystem.current = {
    ...previous,
    readKitUpdate: async () => ({ state: null, installed: '1.9.1' }),
    refreshKitUpdate: async () => {
      attempts.push(Date.now())
      throw Object.assign(new Error('no existe el lanzador'), { code: 'unavailable' })
    }
  }
  Object.assign(versionTiming, { retryMs: 20, readMs: 5 })
  const w = await start()
  await settle(260)
  assert.equal(await card(w), undefined)
  // Sin backoff serían ~50 intentos; con él (20, 40, 80, 160…) caben pocos y cada hueco es mayor.
  assert.ok(attempts.length >= 3 && attempts.length <= 6, `intentos: ${attempts.length}`)
  const gaps = attempts.slice(1).map((at, i) => at - (attempts[i] ?? at))
  assert.ok((gaps[1] ?? 0) > (gaps[0] ?? 0), `huecos: ${gaps.join(',')}`)
  assert.ok(w.logs.some((line) => line.includes('no pude poner al día la caché del aviso (intento 1)')))
})

test('un fallo al leer el disco se apunta en el log y no deja tarjeta', async () => {
  main.hostSystem.current = {
    ...previous,
    readKitUpdate: async () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    },
    refreshKitUpdate: async () => undefined
  }
  const w = await start()
  await settle()
  assert.equal(await card(w), undefined)
  assert.ok(w.logs.some((line) => line.includes('no pude leer la caché del aviso')))
})

test('descartarla la oculta hasta una versión más nueva que la descartada, también tras reiniciar', async () => {
  let latest = '1.10.0'
  fakeDisk({ current: () => files({ latest }) })
  const w = await start()
  await settle()
  const result = await w.request('notices.dismiss', { id: 'update' })
  assert.match(result.message, /Descartado: Hay una versión nueva del kit: 1\.10\.0/)
  assert.equal(await card(w), undefined)
  assert.deepEqual(stored(w), { dismissed: '1.10.0' })
  // Sigue oculta en las lecturas siguientes y tras reiniciar el worker.
  await settle(30)
  assert.equal(await card(w), undefined)
  await w.deactivate()
  worker = undefined
  const again = await start({ [UPDATE_KEY]: { dismissed: '1.10.0' } })
  await settle()
  assert.equal(await card(again), undefined)
  // Una versión más nueva que la descartada vuelve a avisar.
  latest = '1.10.1'
  await settle(30)
  assert.equal((await card(again))?.update?.latest, '1.10.1')
})

test('«mayor que», no «distinto de»: una versión menor que la descartada sigue oculta', async () => {
  fakeDisk({ current: files({ latest: '1.9.5' }) })
  const w = await start({ [UPDATE_KEY]: { dismissed: '1.10.0' } })
  await settle()
  assert.equal(await card(w), undefined)
})

test('un estado guardado dañado se ignora', async () => {
  fakeDisk({ current: files() })
  const w = await start({ [UPDATE_KEY]: { dismissed: { a: 1 } } })
  await settle()
  assert.equal((await card(w))?.update?.latest, '1.10.0')
})

test('«No avisar más» lanza omk update --notify off como acción y quita la tarjeta', async () => {
  fakeDisk({ current: files() })
  // Estando enfocado un workspace, la acción abre su terminal como las demás.
  worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'app', terminals: [] },
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'refs/heads/main', hostId: null }],
          truncated: false
        },
        'agents.list': { agents: [] },
        'terminal.create': { terminalId: 'tm' },
        'terminal.read': { lines: [], truncated: false },
        'notifications.show': { delivered: true },
        'statusBar.update': { ok: true }
      }
    })
  })
  const w = worker
  await settle()
  const result = await w.request('update.mute')
  assert.match(result.message, /omk update --notify off/)
  assert.deepEqual(w.host.callsOf('terminal.create'), [{ workspaceId: 'w1', title: 'omk update --notify off', command: `${MUTE_COMMAND} --exit-marker` }])
  assert.equal(await card(w), undefined)
  assert.deepEqual(stored(w), { dismissed: '1.10.0' })
})

test('si «No avisar más» no se puede lanzar, el error llega al panel y la tarjeta se queda', async () => {
  fakeDisk({ current: files() })
  const w = await start()
  await settle()
  w.host.respond('workspace.readContext', () => {
    throw hostError('unavailable', 'sin workspace')
  })
  await assert.rejects(w.request('update.mute'), /sin workspace|No identifico/)
  assert.ok(await card(w))
  assert.equal(stored(w), undefined)
})

test('la tarjeta no se puede responder: no escribe en ningún terminal', async () => {
  fakeDisk({ current: files() })
  const w = await start()
  await settle()
  await assert.rejects(w.request('notices.reply', { id: 'update', text: 'sí' }), /no se le puede escribir/)
  assert.equal(w.host.callsOf('terminal.sendText').length, 0)
})
