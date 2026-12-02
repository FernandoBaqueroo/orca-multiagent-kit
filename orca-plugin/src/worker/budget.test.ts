// La pestaña Consumo en el worker: órdenes fijas, validación y que nunca se pase --yes.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import * as main from '../worker.ts'

const RESULTS = {
  'workspace.readContext': { branch: 'main', displayName: 'app', terminals: [] },
  'workspace.list': {
    workspaces: [{ id: 'w1', kind: 'worktree', name: 'app', path: '/repo/app', branch: 'refs/heads/main', hostId: null }],
    truncated: false
  },
  'agents.list': { agents: [] },
  'terminal.create': { terminalId: 't9' },
  'terminal.read': { lines: [], truncated: false },
  'notifications.show': { delivered: true },
  'statusBar.update': { ok: true }
}

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

const start = async () => {
  worker = await mountWorker(main, { host: mockHost({ results: RESULTS, settings: {} }) })
  return worker
}

const invalid = (error: unknown) => (error as { code?: string }).code === 'invalid_params'
const commands = (w: TestWorker) => w.host.callsOf('terminal.create') as { workspaceId: string; title: string; command: string }[]

test('ver, recomendado y medir abren un terminal con su orden literal', async () => {
  const w = await start()
  await w.request('budget.show')
  await w.request('budget.recommended', {})
  await w.request('budget.recommended', { profiles: true })
  await w.request('budget.usage')
  assert.deepEqual(commands(w), [
    { workspaceId: 'w1', title: 'omk budget', command: 'omk budget --exit-marker' },
    { workspaceId: 'w1', title: 'omk budget recomendado', command: 'omk budget recomendado --exit-marker' },
    { workspaceId: 'w1', title: 'omk budget recomendado', command: 'omk budget recomendado --profiles --exit-marker' },
    { workspaceId: 'w1', title: 'omk usage', command: 'omk usage --exit-marker' }
  ])
  assert.deepEqual(w.refusals, [])
})

test('aplicar manda solo los valores pedidos, con enteros y alias validados', async () => {
  const w = await start()
  assert.deepEqual(
    await w.request('budget.apply', { budget: { profiles: true, model: 'sonnet', effort: 'high', maxWorkers: 2, maxShots: 10, threshold: 150000 } }),
    { message: 'Ejecutando `omk budget set --model sonnet --effort high --max-workers 2 --max-shots 10 --threshold 150000 --profiles` en un terminal nuevo del workspace activo.' }
  )
  await w.request('budget.apply', { budget: { profiles: false, maxShots: 5 } })
  assert.deepEqual(
    commands(w).map(({ command }) => command),
    [
      'omk budget set --model sonnet --effort high --max-workers 2 --max-shots 10 --threshold 150000 --profiles --exit-marker',
      'omk budget set --max-shots 5 --exit-marker'
    ]
  )
})

test('ninguna orden lleva --yes: la confirmación la contesta la persona', async () => {
  const w = await start()
  await w.request('budget.apply', { budget: { profiles: true, model: 'opus' } })
  await w.request('budget.recommended', { profiles: true })
  for (const { command } of commands(w)) assert.doesNotMatch(command, /--yes|\s-y(\s|$)/)
})

test('un valor fuera de lista, de tope o de forma se rechaza sin abrir terminal', async () => {
  const w = await start()
  const budgets: unknown[] = [
    undefined,
    null,
    'omk budget set --yes',
    {},
    { profiles: false },
    { profiles: false, model: 'opus[1m]' },
    { profiles: false, model: 'claude-opus-5' },
    { profiles: false, model: 'opus; rm -rf ~' },
    { profiles: false, effort: 'max' },
    { profiles: false, maxWorkers: 0 },
    { profiles: false, maxWorkers: 99 },
    { profiles: false, maxWorkers: '2; ls' },
    { profiles: false, maxShots: 1.5 },
    { profiles: false, threshold: 5 },
    { profiles: false, model: 'opus', yes: true },
    { profiles: 'true', model: 'opus' }
  ]
  for (const budget of budgets) {
    await assert.rejects(w.request('budget.apply', { budget } as never), invalid, JSON.stringify(budget))
  }
  for (const profiles of ['sí', 1, {}]) {
    await assert.rejects(w.request('budget.recommended', { profiles } as never), invalid, String(profiles))
  }
  assert.equal(commands(w).length, 0)
})

test('sin workspace activo la orden falla en claro y no abre nada', async () => {
  worker = await mountWorker(main, { host: mockHost({ results: { ...RESULTS, 'workspace.readContext': null }, settings: {} }) })
  await assert.rejects(
    worker.request('budget.show'),
    (error: unknown) => (error as { code?: string }).code === 'unavailable' && /No identifico el workspace activo/.test(String(error))
  )
  assert.equal(commands(worker).length, 0)
})
