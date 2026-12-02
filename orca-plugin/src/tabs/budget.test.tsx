// La pestaña Consumo tal como la dibuja Orca, con el worker sustituido por respuestas fijas.
import { afterEach, assert, mockHost, mount, stored, test, type TestPanel } from 'orca/testing'
import type { ActionView, AgentsView } from '../protocol.ts'
import * as panel from '../panel.tsx'

const NO_AGENTS: AgentsView = { text: 'MAW', tone: 'neutral', tooltip: 'ninguno', groups: [] }

let view: TestPanel | undefined
afterEach(async () => {
  await view?.unmount()
  view = undefined
})

type Call = { name: string; input: unknown }

const open = async (
  action: ActionView | null = null,
  persisted?: unknown,
  extra: Record<string, (input: never) => unknown> = {}
) => {
  const calls: Call[] = []
  const answer = (name: string) => (input: unknown) => {
    calls.push({ name, input })
    return { message: `hecho: ${name}` }
  }
  const host = mockHost({
    settings: {},
    requests: {
      'agents.summary': () => NO_AGENTS,
      'kit.action': () => ({ action }),
      'kit.answer': answer('kit.answer'),
      'notices.list': () => ({ items: [] }),
      'worktrees.list': () => ({ groups: [] }),
      'history.list': () => ({ items: [] }),
      'budget.show': answer('budget.show'),
      'budget.apply': answer('budget.apply'),
      'budget.recommended': answer('budget.recommended'),
      'budget.usage': answer('budget.usage'),
      ...extra
    }
  })
  view = await mount(panel, { host, ...(persisted === undefined ? {} : { persisted: { plugin: { budget: persisted } } }) })
  await view.select({ label: 'Secciones' }, 'budget')
  return { view, calls }
}

const clean = (v: TestPanel) => {
  assert.deepEqual(v.errors, [])
  assert.deepEqual(v.warnings, [])
  assert.deepEqual(v.refusals, [])
}
const text = (v: TestPanel) => JSON.stringify(v.tree())

test('la pestaña Consumo tiene los cinco valores, la casilla de perfiles y los cuatro botones', async () => {
  const { view } = await open()
  const t = text(view)
  for (const label of [
    'Modelo por defecto',
    'Esfuerzo',
    'Workers a la vez',
    'Capturas por revisión',
    'Aviso de conversación larga (tokens)',
    'Corregir también los perfiles de Orca'
  ]) {
    assert.ok(t.includes(label), label)
  }
  for (const button of ['Aplicar', 'Recomendado', 'Ver el actual', 'Medir consumo']) assert.ok(view.find({ text: button }), button)
  // Nunca se ofrece un modelo de 1M, y se dice por qué.
  assert.doesNotMatch(t, /opus\[1m\]|sonnet\[1m\]/i)
  assert.match(t, /sin «\[1m\]»/i)
  clean(view)
})

test('con el borrador vacío «Aplicar» no hace nada; el resto de botones piden su orden', async () => {
  const { view, calls } = await open()
  assert.equal(view.find({ text: 'Aplicar' })?.props.disabled, true)
  await view.press({ text: 'Ver el actual' })
  await view.press({ text: 'Recomendado' })
  await view.press({ text: 'Medir consumo' })
  assert.deepEqual(calls, [
    { name: 'budget.show', input: undefined },
    { name: 'budget.recommended', input: { profiles: false } },
    { name: 'budget.usage', input: undefined }
  ])
  clean(view)
})

test('«Aplicar» manda solo lo que se rellena y los perfiles si se marcan', async () => {
  const { view, calls } = await open()
  await view.select({ label: 'Modelo por defecto' }, 'sonnet')
  await view.type({ label: 'Workers a la vez' }, '2')
  await view.press({ text: 'Aplicar' })
  assert.deepEqual(calls, [{ name: 'budget.apply', input: { budget: { profiles: false, model: 'sonnet', maxWorkers: 2 } } }])

  await view.select({ label: 'Esfuerzo' }, 'high')
  await view.type({ label: 'Capturas por revisión' }, '10')
  await view.type({ label: 'Aviso de conversación larga (tokens)' }, '150000')
  await view.toggle({ label: 'Corregir también los perfiles de Orca' })
  await view.press({ text: 'Aplicar' })
  assert.deepEqual(calls[1], {
    name: 'budget.apply',
    input: { budget: { profiles: true, model: 'sonnet', effort: 'high', maxWorkers: 2, maxShots: 10, threshold: 150000 } }
  })
  await view.press({ text: 'Recomendado' })
  assert.deepEqual(calls[2], { name: 'budget.recommended', input: { profiles: true } })
  clean(view)
})

test('un número fuera de rango se marca y «Aplicar» no manda nada', async () => {
  const { view, calls } = await open()
  await view.select({ label: 'Modelo por defecto' }, 'opus')
  await view.type({ label: 'Workers a la vez' }, '99')
  assert.match(text(view), /Revisa los números/)
  assert.equal(view.find({ text: 'Aplicar' })?.props.disabled, true)
  assert.deepEqual(calls, [])
  await view.type({ label: 'Workers a la vez' }, '3', { replace: true })
  assert.doesNotMatch(text(view), /Revisa los números/)
  await view.press({ text: 'Aplicar' })
  assert.equal(calls.length, 1)
  clean(view)
})

test('el borrador guardado se recupera', async () => {
  const { view } = await open(null, { model: 'haiku', effort: 'low', maxWorkers: '2', maxShots: '', threshold: '', profiles: true })
  assert.equal(view.find({ label: 'Modelo por defecto' })?.props.value, 'haiku')
  assert.equal(view.find({ label: 'Esfuerzo' })?.props.value, 'low')
  assert.equal(view.find({ label: 'Workers a la vez' })?.props.value, '2')
  assert.equal(view.find({ label: 'Corregir también los perfiles de Orca' })?.props.checked, true)
  clean(view)
})

test('un borrador de otra versión se limpia al migrarlo: nunca queda un modelo de 1M', async () => {
  const { view } = await open(null, stored({ model: 'opus[1m]', effort: 'ultra', maxWorkers: 99, profiles: 'sí' }, 0))
  assert.equal(view.find({ label: 'Modelo por defecto' })?.props.value, '(sin cambiar)')
  assert.equal(view.find({ label: 'Esfuerzo' })?.props.value, '(sin cambiar)')
  assert.equal(view.find({ label: 'Workers a la vez' })?.props.value, '')
  assert.equal(view.find({ label: 'Corregir también los perfiles de Orca' })?.props.checked, false)
  clean(view)
})

test('la pregunta de «omk budget» se contesta en la tarjeta de la acción, no con --yes', async () => {
  const asking: ActionView = {
    id: 'a1',
    kind: 'omk',
    title: 'omk budget set',
    state: 'asking',
    detail: 'omk pregunta antes de seguir.',
    startedAt: 1,
    endedAt: null,
    lines: ['  ◆ Cambios propuestos', '      + modelo  Claude Code  opus[1m] → sonnet', '  › ¿Aplico estos cambios? Haré una copia antes. [s/N] '],
    canAnswer: true,
    setup: null
  }
  const { view, calls } = await open(asking)
  assert.match(text(view), /¿Aplico estos cambios\?/)
  await view.press({ text: 'Aprobar' })
  assert.deepEqual(calls, [{ name: 'kit.answer', input: { id: 'a1', approve: true } }])
  clean(view)
})

test('Enter en un campo numérico aplica lo rellenado, no con el borrador vacío', async () => {
  const { view, calls } = await open()
  await view.type({ label: 'Workers a la vez' }, '', { submit: true })
  assert.deepEqual(calls, [])
  await view.type({ label: 'Workers a la vez' }, '2', { submit: true })
  assert.deepEqual(calls, [{ name: 'budget.apply', input: { budget: { profiles: false, maxWorkers: 2 } } }])
  clean(view)
})

test('con una petición en curso solo el botón pulsado dice «Lanzando…»', async () => {
  const slow = () => new Promise<{ message: string }>((resolve) => setTimeout(() => resolve({ message: 'listo' }), 400))
  const { view } = await open(null, undefined, { 'budget.show': slow })
  const pressing = view.press({ text: 'Ver el actual' })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const tree = JSON.stringify(view.tree())
  assert.equal(tree.split('Lanzando…').length - 1, 1)
  assert.doesNotMatch(tree, /"Ver el actual"/)
  assert.match(tree, /Medir consumo/)
  assert.equal(view.find({ text: 'Medir consumo' })?.props.disabled, true)
  await pressing
  assert.equal(view.find({ text: 'Lanzando…' }), null)
  assert.ok(view.find({ text: 'Ver el actual' }))
  clean(view)
})

test('la pestaña abierta se guarda; una guardada que ya no existe vuelve a Avisos', async () => {
  const first = await open()
  assert.equal(first.view.find({ label: 'Secciones' })?.props.value, 'budget')
  assert.equal(first.view.persisted.plugin.section, 'budget')
  await first.view.unmount()
  const host = mockHost({
    settings: {},
    requests: {
      'agents.summary': () => NO_AGENTS,
      'kit.action': () => ({ action: null }),
      'notices.list': () => ({ items: [] }),
      'worktrees.list': () => ({ groups: [] }),
      'history.list': () => ({ items: [] })
    }
  })
  view = await mount(panel, { host, persisted: { plugin: { section: 'borrada' } } })
  assert.equal(view.find({ label: 'Secciones' })?.props.value, 'notices')
  clean(view)
})
