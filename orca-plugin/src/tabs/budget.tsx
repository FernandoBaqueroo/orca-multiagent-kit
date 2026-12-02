// Pestaña Consumo: lo que más tokens gasta (modelo, esfuerzo, workers a la vez, capturas por
// revisión y aviso de conversación larga). El panel no lee ficheros: «Ver el actual», «Aplicar»,
// «Recomendado» y «Medir consumo» abren un terminal con `omk budget`, `omk budget set`,
// `omk budget recomendado` y `omk usage`, y se siguen en la tarjeta de la acción en curso. La
// pregunta [s/N] de `omk budget` se contesta ahí; el panel nunca pasa `--yes`.
// El borrador se guarda en el almacenamiento del plugin, como el de Equipo.
import { atom, Button, Callout, Card, Checkbox, Code, Input, plugin, read, Row, Select, set, Stack, Text } from 'orca'
import {
  BUDGET_EFFORTS,
  BUDGET_LIMITS,
  BUDGET_MODELS,
  BUDGET_RECOMMENDED,
  EFFORT_LABELS,
  EMPTY_BUDGET_DRAFT,
  KEEP,
  MODEL_LABELS,
  NUMBER_FIELDS,
  budgetFromDraft,
  draftNumber,
  isBudgetEffort,
  isBudgetModel,
  normalizeBudgetDraft,
  type BudgetDraft,
  type BudgetNumber
} from '../budget.ts'
import { ask, busy } from '../panel-state.ts'

const draft = atom<BudgetDraft>('budget', EMPTY_BUDGET_DRAFT, {
  persist: 'plugin',
  version: 1,
  migrate: (stored) => normalizeBudgetDraft(stored)
})

const MODEL_OPTIONS = [
  { value: KEEP, label: 'Sin cambiar' },
  ...BUDGET_MODELS.map((value) => ({ value, label: MODEL_LABELS[value] }))
]
const EFFORT_OPTIONS = [
  { value: KEEP, label: 'Sin cambiar' },
  ...BUDGET_EFFORTS.map((value) => ({ value, label: EFFORT_LABELS[value] }))
]

const FIELDS: Record<BudgetNumber, { label: string; where: string }> = {
  maxWorkers: { label: 'Workers a la vez', where: 'ORCHESTRATION.md del proyecto' },
  maxShots: { label: 'Capturas por revisión', where: 'ORCHESTRATION.md del proyecto: solo las pantallas que cambian' },
  threshold: { label: 'Aviso de conversación larga (tokens)', where: '~/.agents/budget.json: tokens de historial' }
}

const edit = (patch: Partial<BudgetDraft>) => set(draft, { ...read(draft), ...patch })

const range = (field: BudgetNumber) => {
  const [min, max] = BUDGET_LIMITS[field]
  return `${min}–${max}`
}

// Cada botón es su propia petición: así solo el pulsado dice «Lanzando…».
const APPLY = 'budget.apply'
const RECOMMEND = 'budget.recommended'
const SHOW = 'budget.show'
const MEASURE = 'budget.usage'

// Todo se sigue en la tarjeta de la acción en curso: su respuesta no se enseña aquí.
const TRACKED = { tracked: true }
// Enter en un campo numérico también llega aquí: sin nada que cambiar, o con otra petición en curso, no hace nada.
const apply = async () => {
  const budget = budgetFromDraft(read(draft))
  if (!budget || read(busy) !== null) return false
  return ask(APPLY, () => plugin.request('budget.apply', { budget }), TRACKED)
}
const recommended = () =>
  ask(RECOMMEND, () => plugin.request('budget.recommended', { profiles: read(draft).profiles }), TRACKED)
const show = () => ask(SHOW, () => plugin.request('budget.show'), TRACKED)
const measure = () => ask(MEASURE, () => plugin.request('budget.usage'), TRACKED)

function NumberField({ field }: { field: BudgetNumber }) {
  const text = read(draft)[field]
  const { label, where } = FIELDS[field]
  return (
    <Stack gap="xs">
      <Input
        label={label}
        value={text}
        maxLength={9}
        placeholder={`sin cambiar · recomendado ${BUDGET_RECOMMENDED[field]}`}
        invalid={!draftNumber(field, text).ok}
        onChange={(value) => edit({ [field]: value })}
        onSubmit={() => apply()}
      />
      <Text size="xs" muted>
        {where} ({range(field)}).
      </Text>
    </Stack>
  )
}

export function Budget() {
  const values = read(draft)
  const current = read(busy)
  const working = current !== null
  const ready = budgetFromDraft(values) !== null
  const invalid = NUMBER_FIELDS.some((field) => !draftNumber(field, values[field]).ok)
  return (
    <Stack gap="md">
      <Card
        title="Consumo"
        description="Lo que más tokens gasta. «Aplicar» solo cambia lo que rellenes: omk te enseña el cambio, te pide un «sí» (contéstalo en la tarjeta de arriba) y hace una copia antes de escribir."
      >
        <Stack gap="md">
          <Select
            label="Modelo por defecto"
            value={values.model}
            options={MODEL_OPTIONS}
            onChange={(value) => edit({ model: isBudgetModel(value) ? value : KEEP })}
          />
          <Text size="xs" muted>
            Siempre sin «[1m]»: con contexto de 1M cada mensaje relee mucho más historial. Va a{' '}
            <Code>~/.claude/settings.json</Code>.
          </Text>
          <Select
            label="Esfuerzo"
            value={values.effort}
            options={EFFORT_OPTIONS}
            onChange={(value) => edit({ effort: isBudgetEffort(value) ? value : KEEP })}
          />
          {NUMBER_FIELDS.map((field) => (
            <NumberField key={field} field={field} />
          ))}
          <Checkbox
            label="Corregir también los perfiles de Orca"
            description="Son configuración de Orca, no del kit: solo se tocan si lo marcas (y con tu «sí»). Quita su «[1m]» y les aplica el modelo y el esfuerzo que elijas."
            checked={values.profiles}
            onChange={(on) => edit({ profiles: on })}
          />
          {invalid ? (
            <Callout tone="warning" icon="warning" title="Revisa los números">
              <Text size="sm">Solo dígitos y dentro del rango que se indica bajo cada campo.</Text>
            </Callout>
          ) : null}
        </Stack>
      </Card>
      <Row gap="xs" wrap>
        <Button icon="check" disabled={working || !ready} onPress={apply}>
          {current === APPLY ? 'Lanzando…' : 'Aplicar'}
        </Button>
        <Button
          variant="outline"
          icon="star"
          disabled={working}
          tooltip={`omk budget recomendado: modelo sin «[1m]», ${BUDGET_RECOMMENDED.maxWorkers} workers, ${BUDGET_RECOMMENDED.maxShots} capturas y ${BUDGET_RECOMMENDED.threshold} tokens`}
          onPress={recommended}
        >
          {current === RECOMMEND ? 'Lanzando…' : 'Recomendado'}
        </Button>
        <Button variant="outline" icon="file-text" disabled={working} onPress={show}>
          {current === SHOW ? 'Lanzando…' : 'Ver el actual'}
        </Button>
        <Button
          variant="outline"
          icon="gauge"
          disabled={working}
          tooltip="omk usage: lee tus sesiones en esta máquina y cuenta tokens; nada sale de ella"
          onPress={measure}
        >
          {current === MEASURE ? 'Lanzando…' : 'Medir consumo'}
        </Button>
      </Row>
      <Text muted size="xs">
        Desde un terminal: <Code>omk budget</Code>, <Code>omk budget set --model sonnet --max-workers 2</Code>,{' '}
        <Code>omk budget recomendado</Code> y <Code>omk usage</Code>.
      </Text>
    </Stack>
  )
}
