// Consumo: lo que la pestaña «Consumo» puede pedirle a `omk budget set`. Los valores son los de
// bin/budget.js (scripts/check.sh comprueba que las listas, los topes y lo recomendado coinciden).
// Lógica pura: sin Orca. A un terminal solo llegan literales de una lista cerrada y enteros dentro
// de un tope; nunca texto libre.

export const BUDGET_MODELS = ['opus', 'sonnet', 'haiku'] as const
export const BUDGET_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const
export const BUDGET_LIMITS = { maxWorkers: [1, 16], maxShots: [1, 100], threshold: [10000, 2000000] } as const
export const BUDGET_RECOMMENDED = { maxWorkers: 2, maxShots: 10, threshold: 150000 } as const

export type BudgetModel = (typeof BUDGET_MODELS)[number]
export type BudgetEffort = (typeof BUDGET_EFFORTS)[number]
export type BudgetNumber = keyof typeof BUDGET_LIMITS

/** Lo que se pide cambiar; lo que falta no se toca. `profiles` aplica también a los perfiles de Orca. */
export type BudgetSet = {
  model?: BudgetModel
  effort?: BudgetEffort
  maxWorkers?: number
  maxShots?: number
  threshold?: number
  profiles: boolean
}

/** Etiquetas del panel. Un modelo se llama por su alias: la versión la decide Claude Code. */
export const MODEL_LABELS: Record<BudgetModel, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }
export const EFFORT_LABELS: Record<BudgetEffort, string> = {
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Muy alto (xhigh)'
}

// Orca no admite una opción con valor vacío; este no puede ser un alias ni un nivel.
export const KEEP = '(sin cambiar)'

/** El borrador del panel: cada campo es «sin cambiar» (KEEP o texto vacío) o un valor. */
export type BudgetDraft = {
  model: string
  effort: string
  maxWorkers: string
  maxShots: string
  threshold: string
  profiles: boolean
}

export const EMPTY_BUDGET_DRAFT: BudgetDraft = {
  model: KEEP,
  effort: KEEP,
  maxWorkers: '',
  maxShots: '',
  threshold: '',
  profiles: false
}

export const NUMBER_FIELDS: readonly BudgetNumber[] = ['maxWorkers', 'maxShots', 'threshold']
const DIGITS = /^\d{1,9}$/
const KNOWN_KEYS: ReadonlySet<string> = new Set(['model', 'effort', 'maxWorkers', 'maxShots', 'threshold', 'profiles'])

export const isBudgetModel = (value: unknown): value is BudgetModel => BUDGET_MODELS.some((model) => model === value)
export const isBudgetEffort = (value: unknown): value is BudgetEffort =>
  BUDGET_EFFORTS.some((effort) => effort === value)

/** Un entero dentro del tope de `field`, o `null`. Acepta un número o sus dígitos. */
export function budgetNumber(field: BudgetNumber, value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && DIGITS.test(value) ? Number(value) : NaN
  const [min, max] = BUDGET_LIMITS[field]
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

/**
 * Lo que llega al worker, o `null` si no vale: un valor fuera de lista o de tope, una clave que no
 * sea de las seis, un `profiles` que no sea booleano, o una petición que no cambia nada.
 */
export function parseBudget(value: unknown): BudgetSet | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).some((key) => !KNOWN_KEYS.has(key))) return null
  const profiles = raw.profiles ?? false
  if (typeof profiles !== 'boolean') return null
  const request: BudgetSet = { profiles }
  if (raw.model !== undefined) {
    if (!isBudgetModel(raw.model)) return null
    request.model = raw.model
  }
  if (raw.effort !== undefined) {
    if (!isBudgetEffort(raw.effort)) return null
    request.effort = raw.effort
  }
  for (const field of NUMBER_FIELDS) {
    if (raw[field] === undefined) continue
    // Del panel llega un número: un texto con dígitos es otro formato y no se acepta aquí.
    const n = typeof raw[field] === 'number' ? budgetNumber(field, raw[field]) : null
    if (n === null) return null
    request[field] = n
  }
  const changes =
    request.model ?? request.effort ?? request.maxWorkers ?? request.maxShots ?? request.threshold
  return changes === undefined && !profiles ? null : request
}

/** La orden de `omk budget set`: solo con lo que cambia, con un literal o un entero por opción. */
export function budgetCommand(request: BudgetSet): string {
  const parts = ['omk budget set']
  if (request.model) parts.push(`--model ${request.model}`)
  if (request.effort) parts.push(`--effort ${request.effort}`)
  if (request.maxWorkers !== undefined) parts.push(`--max-workers ${request.maxWorkers}`)
  if (request.maxShots !== undefined) parts.push(`--max-shots ${request.maxShots}`)
  if (request.threshold !== undefined) parts.push(`--threshold ${request.threshold}`)
  if (request.profiles) parts.push('--profiles')
  return parts.join(' ')
}

/** `omk budget recomendado`, con los perfiles de Orca si se pide. */
export const recommendedCommand = (profiles: boolean): string =>
  profiles ? 'omk budget recomendado --profiles' : 'omk budget recomendado'

/** Un campo numérico del borrador: vacío = sin cambiar; si no, un valor válido o un error. */
export function draftNumber(
  field: BudgetNumber,
  text: string
): { ok: true; value: number | undefined } | { ok: false } {
  const clean = text.trim()
  if (clean === '') return { ok: true, value: undefined }
  const value = budgetNumber(field, clean)
  return value === null ? { ok: false } : { ok: true, value }
}

/**
 * El borrador como petición, o `null` si algún valor no vale o no cambia nada. Decide si «Aplicar»
 * está activo: al worker no llega nada que el worker rechazaría.
 */
export function budgetFromDraft(draft: BudgetDraft): BudgetSet | null {
  const candidate: Record<string, unknown> = { profiles: draft.profiles }
  if (draft.model !== KEEP) candidate.model = draft.model
  if (draft.effort !== KEEP) candidate.effort = draft.effort
  for (const field of NUMBER_FIELDS) {
    const parsed = draftNumber(field, draft[field])
    if (!parsed.ok) return null
    if (parsed.value !== undefined) candidate[field] = parsed.value
  }
  return parseBudget(candidate)
}

/** Lo guardado en el panel, o el borrador vacío si no tiene la forma de uno. */
export function normalizeBudgetDraft(stored: unknown): BudgetDraft {
  if (typeof stored !== 'object' || stored === null) return EMPTY_BUDGET_DRAFT
  const raw = stored as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' && value.length <= 12 ? value : '')
  return {
    model: isBudgetModel(raw.model) ? raw.model : KEEP,
    effort: isBudgetEffort(raw.effort) ? raw.effort : KEEP,
    maxWorkers: text(raw.maxWorkers),
    maxShots: text(raw.maxShots),
    threshold: text(raw.threshold),
    profiles: raw.profiles === true
  }
}
