// Pestaña Consumo, lado del worker: cuatro órdenes `omk` fijas (ver, aplicar, recomendado, medir).
// Cada una abre un terminal en el workspace activo y se sigue como las demás acciones; la
// confirmación [s/N] de `omk budget` la contesta el panel (`kit.answer`). Nunca se pasa `--yes`.
// A la orden solo llegan literales de una lista cerrada y enteros dentro de un tope (src/budget.ts).
import { budgetCommand, parseBudget, recommendedCommand } from '../budget.ts'
import type { KitContext } from './context.ts'

export type BudgetDeps = {
  /** Abre un terminal con `command` y lo sigue (`runOmk` de src/worker.ts). */
  run: (title: string, command: string) => Promise<string>
  /** Convierte el resultado o el error de una acción en la respuesta al panel. */
  fromPanel: (label: string, run: () => Promise<string>) => Promise<{ message: string }>
  invalidParams: (message: string) => Error
}

export function registerBudget(ctx: KitContext, { run, fromPanel, invalidParams }: BudgetDeps): void {
  ctx.panels.handle('budget.show', () => fromPanel('budget.show', () => run('omk budget', 'omk budget')))

  ctx.panels.handle('budget.apply', async (input) => {
    const budget = parseBudget(input?.budget)
    if (!budget) throw invalidParams('consumo no válido: revisa los valores y que cambie algo')
    return fromPanel('budget.apply', () => run('omk budget set', budgetCommand(budget)))
  })

  ctx.panels.handle('budget.recommended', async (input) => {
    const profiles: unknown = input?.profiles ?? false
    if (typeof profiles !== 'boolean') throw invalidParams('«perfiles» tiene que ser sí o no')
    return fromPanel('budget.recommended', () => run('omk budget recomendado', recommendedCommand(profiles)))
  })

  // Mide con `omk usage` (solo lectura, solo cifras, todo en esta máquina).
  ctx.panels.handle('budget.usage', () => fromPanel('budget.usage', () => run('omk usage', 'omk usage')))
}
