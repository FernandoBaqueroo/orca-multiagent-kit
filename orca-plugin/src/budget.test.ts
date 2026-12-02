// La validación y las órdenes de la pestaña Consumo (src/budget.ts): lógica pura.
import { assert, test } from 'orca/testing'
import {
  BUDGET_EFFORTS,
  BUDGET_MODELS,
  EMPTY_BUDGET_DRAFT,
  KEEP,
  budgetCommand,
  budgetFromDraft,
  budgetNumber,
  normalizeBudgetDraft,
  parseBudget,
  recommendedCommand
} from './budget.ts'

test('los alias de modelo y los niveles de esfuerzo son los de omk budget y ninguno es 1M', () => {
  assert.deepEqual([...BUDGET_MODELS], ['opus', 'sonnet', 'haiku'])
  assert.deepEqual([...BUDGET_EFFORTS], ['low', 'medium', 'high', 'xhigh'])
  for (const model of BUDGET_MODELS) assert.doesNotMatch(model, /1m/i)
})

test('un número vale solo entero y dentro del tope de su campo', () => {
  assert.equal(budgetNumber('maxWorkers', '2'), 2)
  assert.equal(budgetNumber('maxWorkers', 16), 16)
  assert.equal(budgetNumber('maxShots', '100'), 100)
  assert.equal(budgetNumber('threshold', '150000'), 150000)
  for (const bad of ['0', '17', '-1', '1.5', '1e3', ' 2', '2 ', '2; ls', '', '0x10', '9999999999', NaN, 1.5, null, undefined, {}]) {
    assert.equal(budgetNumber('maxWorkers', bad), null, String(bad))
  }
  assert.equal(budgetNumber('maxShots', 101), null)
  assert.equal(budgetNumber('threshold', 9999), null)
  assert.equal(budgetNumber('threshold', 2000001), null)
})

test('parseBudget acepta lo válido y deja fuera lo que falta', () => {
  assert.deepEqual(parseBudget({ model: 'sonnet', maxWorkers: 2 }), { profiles: false, model: 'sonnet', maxWorkers: 2 })
  assert.deepEqual(parseBudget({ profiles: true }), { profiles: true })
  assert.deepEqual(parseBudget({ effort: 'xhigh', maxShots: 10, threshold: 150000, profiles: true }), {
    profiles: true,
    effort: 'xhigh',
    maxShots: 10,
    threshold: 150000
  })
})

test('parseBudget rechaza todo lo demás', () => {
  const bad: unknown[] = [
    null,
    undefined,
    'omk budget set',
    [],
    {},
    { profiles: false },
    { model: 'opus[1m]' },
    { model: 'Opus' },
    { model: 'claude-opus-5' },
    { model: 'sonnet; rm -rf ~' },
    { effort: 'max' },
    { effort: '' },
    { maxWorkers: 0 },
    { maxWorkers: 17 },
    { maxWorkers: '2' },
    { maxWorkers: 2.5 },
    { maxShots: -1 },
    { threshold: 9999 },
    { threshold: 2_000_001 },
    { model: 'opus', yes: true },
    { model: 'opus', file: '/etc/passwd' },
    { model: 'opus', profiles: 'sí' }
  ]
  for (const value of bad) assert.equal(parseBudget(value), null, JSON.stringify(value))
})

test('la orden lleva solo lo que se cambia, en un orden fijo y sin --yes', () => {
  assert.equal(budgetCommand({ profiles: false, maxWorkers: 2 }), 'omk budget set --max-workers 2')
  assert.equal(
    budgetCommand({ profiles: true, threshold: 150000, maxShots: 10, maxWorkers: 2, effort: 'high', model: 'haiku' }),
    'omk budget set --model haiku --effort high --max-workers 2 --max-shots 10 --threshold 150000 --profiles'
  )
  assert.equal(budgetCommand({ profiles: true }), 'omk budget set --profiles')
  assert.doesNotMatch(budgetCommand({ profiles: true, model: 'opus' }), /--yes|-y\b/)
  assert.equal(recommendedCommand(false), 'omk budget recomendado')
  assert.equal(recommendedCommand(true), 'omk budget recomendado --profiles')
})

test('el borrador vacío no cambia nada; uno con valores sí; uno con un valor malo, no', () => {
  assert.equal(budgetFromDraft(EMPTY_BUDGET_DRAFT), null)
  assert.deepEqual(budgetFromDraft({ ...EMPTY_BUDGET_DRAFT, model: 'sonnet', maxShots: ' 10 ' }), {
    profiles: false,
    model: 'sonnet',
    maxShots: 10
  })
  assert.deepEqual(budgetFromDraft({ ...EMPTY_BUDGET_DRAFT, profiles: true }), { profiles: true })
  for (const maxWorkers of ['0', '99', 'dos', '2 3', '1.5']) {
    assert.equal(budgetFromDraft({ ...EMPTY_BUDGET_DRAFT, model: 'opus', maxWorkers }), null, maxWorkers)
  }
})

test('un borrador guardado dañado vuelve al vacío y lo bueno se conserva', () => {
  assert.deepEqual(normalizeBudgetDraft(null), EMPTY_BUDGET_DRAFT)
  assert.deepEqual(normalizeBudgetDraft('x'), EMPTY_BUDGET_DRAFT)
  assert.deepEqual(
    normalizeBudgetDraft({ model: 'opus[1m]', effort: 'ultra', maxWorkers: 7, maxShots: 'x'.repeat(40), threshold: '150000', profiles: 1 }),
    { model: KEEP, effort: KEEP, maxWorkers: '', maxShots: '', threshold: '150000', profiles: false }
  )
  assert.deepEqual(normalizeBudgetDraft({ model: 'haiku', effort: 'low', maxWorkers: '2', maxShots: '10', threshold: '', profiles: true }), {
    model: 'haiku',
    effort: 'low',
    maxWorkers: '2',
    maxShots: '10',
    threshold: '',
    profiles: true
  })
})
