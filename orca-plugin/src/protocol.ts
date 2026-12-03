// Contrato entre el panel (src/panel.tsx y src/tabs/) y el worker (src/worker.ts y src/worker/),
// declarado una sola vez.
import type { BudgetSet } from './budget.ts'
import type { AgentGroup, AgentSummary, Autonomy, KitAction, TaskSource, Team } from './kit.ts'

/** Lo que el panel muestra de los agentes: el resumen de la barra y los activos, agrupados. */
export type AgentsView = AgentSummary & { groups: AgentGroup[] }

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

/**
 * Una fila del plan de rondas de la skill `orca` (SKILL.md §3), tal como la escribe en
 * `.work/runs/<run>/plan.json` (skills/orca/references/plan-card.md).
 */
export type PlanUnit = {
  round: number
  /** «U2», «U2r». */
  id: string
  title: string
  /** Rol de Olimpo: «Ariadna». */
  role: string | null
  /** Nivel de modelo: alto, medio o bajo. */
  level: string | null
  /** Quién la hace: un id de agente o «coordinador». */
  agent: string
  model: string | null
  /** inline, subagente, worker o manual. */
  resource: string
  files: string | null
  depends: string | null
}

/** El plan de rondas que espera la confirmación 1, para pintarlo como tarjeta. */
export type PlanCard = {
  run: string
  /** De dónde sale el trabajo: «spec-kit 003-recargas», «chat». */
  source: string | null
  autonomy: string | null
  /** «origin/main @ 1a2b3c4 (main local iba 3 commits por detrás)». */
  base: string | null
  integration: string | null
  /** «feat/003-recargas → main». */
  merge: string | null
  units: PlanUnit[]
  /** Líneas sueltas del plan: `modelos:`, `ficha:`, avisos. */
  notes: string[]
  /** El run de Orca del coordinador (`run_…`): por su buzón le llega la respuesta si corre como chat. */
  orcaRun: string | null
}

/** La versión nueva del kit que avisa `omk update --check --json`: la instalada y la última publicada. */
export type UpdateInfo = { current: string; latest: string }

/**
 * Algo que espera a la persona: un plan de rondas por confirmar, un agente bloqueado (pide permiso
 * o una respuesta), uno que espera instrucciones o una versión nueva del kit.
 */
export type NoticeKind = 'plan' | 'blocked' | 'waiting' | 'update'

export type NoticeItem = {
  /** Clave del aviso en el worker: el panel la devuelve para responder o descartarlo. */
  id: string
  kind: NoticeKind
  title: string
  /** Id del agente (claude, codex…), si se sabe. */
  agent: string | null
  workspace: string | null
  /** «U2 · Ariadna — Pagos», si es una unidad del kit. */
  unit: string | null
  since: number
  /** Las últimas líneas del terminal, limpias y acotadas: qué pregunta el agente. */
  context: string[]
  /** Si se le puede escribir desde el panel. */
  canReply: boolean
  /**
   * Por dónde va la respuesta: a su terminal, o al buzón del run de Orca, que la entrega en el chat
   * del coordinador. `null` si no hay camino (un chat que no es el coordinador de un run).
   */
  via: 'terminal' | 'run' | null
  plan: PlanCard | null
  /** Solo en un aviso `update`: qué versión hay y cuál se tiene. Ausente en los demás. */
  update?: UpdateInfo | null
}

export type WorktreeAgent = {
  /** Clave del agente en el worker (la de `AgentLine.id`). */
  id: string
  agent: string | null
  title: string
  state: string
  blocked: boolean
  /** El modelo con el que se lanzó o al que se cambió, si se sabe. */
  model: string | null
  /** Si el panel puede cambiarle el modelo (hoy, Claude Code con terminal). */
  canSetModel: boolean
}

export type WorktreeItem = {
  workspaceId: string
  name: string
  branch: string | null
  /** La unidad del kit que trabaja en él, si se sabe. */
  unit: string | null
  agents: WorktreeAgent[]
}

/** Los worktrees de un mismo run del kit o, sin run, los demás que ha creado la orquestación. */
export type WorktreeGroup = { run: string | null; title: string; worktrees: WorktreeItem[] }

/**
 * Cómo va la acción que el panel sigue: en curso, esperando a la persona, terminada bien,
 * terminada con fallo, o sin seguimiento (su terminal se cerró o tardó demasiado).
 */
export type ActionState = 'running' | 'asking' | 'done' | 'failed' | 'lost'

/**
 * La última acción lanzada desde el panel o la paleta, seguida en su terminal: un comando `omk`
 * (verificar, actualizar, equipo) o un agente (inicializar, repartir).
 */
export type ActionView = {
  /** Cambia con cada acción: el panel lo devuelve para responder o dejar de seguirla. */
  id: string
  kind: 'omk' | 'agent'
  /** «omk update», «Inicializar proyecto · claude». */
  title: string
  state: ActionState
  /** Una línea que explica el estado: el código de salida, qué falta o dónde seguir. */
  detail: string | null
  startedAt: number
  endedAt: number | null
  /** Las últimas líneas de su terminal, limpias y acotadas. */
  lines: string[]
  /** Si espera un sí o un no que el panel puede escribir en su terminal. */
  canAnswer: boolean
  /**
   * La pantalla de arranque del agente que espera a la persona (tema, confianza en la carpeta,
   * inicio de sesión), o null. Con `button`, el panel puede pulsar Intro en ella (`kit.continue`).
   */
  setup: { kind: 'theme' | 'trust' | 'login'; ask: string; button: string | null } | null
}

export type HistoryKind =
  | 'kit'
  | 'dispatch'
  | 'state'
  | 'outcome'
  | 'run'
  | 'plan'
  | 'orchestrate'
  | 'reply'
  | 'model'
  | 'autonomy'

export type HistoryEntry = {
  id: string
  at: number
  kind: HistoryKind
  tone: Tone
  title: string
  detail: string | null
  run: string | null
  unit: string | null
  agent: string | null
  workspace: string | null
}

type Message = { message: string }

declare module 'orca' {
  interface PluginRequests {
    /** Ejecuta una acción del kit en el workspace activo y responde qué ha hecho. */
    'kit.run': { input: { action: KitAction }; output: Message }
    /** La acción que se está siguiendo o la última que terminó; `null` si no hay ninguna. */
    'kit.action': { output: { action: ActionView | null } }
    /**
     * Contesta la pregunta de sí o no de la acción `id` escribiendo `s` o `n` e Intro en su
     * terminal. Solo vale mientras `canAnswer`.
     */
    'kit.answer': { input: { id: string; approve: boolean }; output: Message }
    /**
     * Pulsa Intro en la pantalla de arranque del agente de la acción `id` (lo que dice su `button`).
     * Solo vale mientras esa pantalla siga en su terminal.
     */
    'kit.continue': { input: { id: string }; output: Message }
    /** Deja de seguir la acción `id` y la quita del panel; su terminal sigue como esté. */
    'kit.dismiss': { input: { id: string }; output: Message }
    /** Los agentes activos, como los cuenta la barra de estado. */
    'agents.summary': { output: AgentsView }
    /** Muestra el workspace de un agente (`id` de una `AgentLine`). */
    'agents.open': { input: { id: string }; output: Message }
    /** Escribe el equipo en `ORCHESTRATION.md` del workspace activo con `omk team set`. */
    'team.apply': { input: { team: Team }; output: Message }
    /** Enseña en un terminal el equipo que tiene el proyecto (`omk team`). */
    'team.show': { output: Message }
    /** Escribe el nivel de autonomía en `ORCHESTRATION.md` §0 con `omk team set --autonomy`. */
    'team.autonomy': { input: { autonomy: Autonomy }; output: Message }
    /**
     * Lanza el coordinador con la skill `orca`, la entrada elegida y la tarea en el workspace
     * activo. `autonomy` cambia el nivel solo para ese run; sin él, manda `ORCHESTRATION.md`.
     */
    'team.orchestrate': {
      input: { agent: string; task: string; source: TaskSource; autonomy?: Autonomy | null }
      output: Message
    }
    /** Enseña en un terminal los valores de consumo (`omk budget`). */
    'budget.show': { output: Message }
    /**
     * Cambia solo los valores pedidos con `omk budget set`. `omk` enseña el cambio y pide un «sí»
     * en su terminal (que contesta el panel con `kit.answer`); nunca se pasa `--yes`.
     */
    'budget.apply': { input: { budget: BudgetSet }; output: Message }
    /** Propone los valores recomendados con `omk budget recomendado`; `profiles` corrige también los perfiles de Orca. */
    'budget.recommended': { input: { profiles?: boolean }; output: Message }
    /** Mide el consumo de las sesiones con `omk usage` (solo cifras, solo en esta máquina). */
    'budget.usage': { output: Message }
    /** Lo que espera a la persona, lo más urgente primero. */
    'notices.list': { output: { items: NoticeItem[] } }
    /**
     * Escribe `text` en el terminal del agente del aviso `id` y pulsa Intro, como si lo tecleara
     * la persona. Una sola línea; el worker la limpia y la acota.
     */
    'notices.reply': { input: { id: string; text: string }; output: Message }
    /**
     * Quita un aviso de la lista sin responderlo. El de la versión nueva no vuelve hasta que salga
     * una versión distinta de la descartada.
     */
    'notices.dismiss': { input: { id: string }; output: Message }
    /** «No avisar más» de la tarjeta de versión nueva: lanza `omk update --notify off` y la quita. */
    'update.mute': { output: Message }
    /** Los worktrees de la orquestación con sus agentes, agrupados por run. */
    'worktrees.list': { output: { groups: WorktreeGroup[] } }
    /** Muestra un worktree en Orca. */
    'worktrees.open': { input: { workspaceId: string }; output: Message }
    /** Cambia el modelo del agente `id` (de `WorktreeAgent.id`). */
    'worktrees.model': { input: { id: string; model: string }; output: Message }
    /** El historial de tareas y runs, lo más reciente primero. */
    'history.list': { output: { items: HistoryEntry[] } }
    /** Vacía el historial. */
    'history.clear': { output: Message }
  }
  interface PluginPanelEvents {
    /** Se envía a los paneles abiertos cuando cambia lo que cuentan los agentes. */
    'agents.changed': AgentsView
    /** La acción seguida cambió de estado o de salida, o se dejó de seguir (`null`). */
    'action.changed': { action: ActionView | null }
    'notices.changed': { items: NoticeItem[] }
    'worktrees.changed': { groups: WorktreeGroup[] }
    'history.changed': { items: HistoryEntry[] }
  }
}
