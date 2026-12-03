// Escenarios de `orca plugin check` y de `orca plugin shot . --scenario <nombre>`: el panel con una
// acción en curso, una que pregunta, una que falló, la pestaña Consumo con su borrador y la
// pregunta de `omk budget set`, y la tarjeta de versión nueva en Avisos, sin lanzar nada de verdad.
import { defineCheck } from 'orca/testing'
import type { ActionView, NoticeItem } from './protocol.ts'

const action = (patch: Partial<ActionView>): { action: ActionView } => ({
  action: {
    id: 'a1',
    kind: 'omk',
    title: 'omk update',
    state: 'running',
    detail: null,
    startedAt: Date.now() - 40_000,
    endedAt: null,
    lines: [
      '  ◆ ORCA MULTIAGENT KIT  v1.7.0',
      '    Claude Code · Codex',
      '',
      '  ✓ Fuente única en ~/.agents     núcleo · 31 reglas · 6 skills · extensión de spec-kit',
      '      + actualizada de v1.6.0 a v1.7.0',
      '  ✓ Claude Code',
      '  ✓ Proyecto app',
      '      + AGENTS.md actualizado (tu contenido se conserva)',
      '      = ORCHESTRATION.md ya existía: se conserva'
    ],
    canAnswer: false,
    setup: null,
    ...patch
  }
})

// Datos sintéticos: la tarjeta de «Hay una versión nueva del kit» que saca `omk update --check --json`.
const versionNueva: NoticeItem = {
  id: 'update',
  kind: 'update',
  title: 'Hay una versión nueva del kit: 1.10.0 (tienes 1.9.1)',
  agent: null,
  workspace: null,
  unit: null,
  since: Date.now() - 5 * 60_000,
  context: [],
  canReply: false,
  via: null,
  plan: null,
  update: { current: '1.9.1', latest: '1.10.0' }
}

export default defineCheck({
  'sin-accion': {},
  'version-nueva': { requests: { 'notices.list': { items: [versionNueva] } } },
  'agente-pantalla-arranque': {
    requests: {
      'kit.action': action({
        kind: 'agent',
        title: 'Inicializar proyecto · claude',
        state: 'asking',
        detail: 'El agente espera en su terminal a que confirmes que confías en esta carpeta. Contesta aquí o en su terminal.',
        setup: { kind: 'trust', ask: 'que confirmes que confías en esta carpeta', button: 'Confiar en la carpeta' },
        lines: [' Do you trust the files in this folder?', '', ' C:\Users\dev\app', '', ' ❯ 1. Yes, proceed', '   2. No, exit']
      })
    }
  },
  'accion-en-curso': { requests: { 'kit.action': action({}) } },
  'accion-pregunta': {
    requests: {
      'kit.action': action({
        state: 'asking',
        detail: 'omk pregunta antes de seguir: lee en la salida lo que pide y contesta aquí o en su terminal.',
        canAnswer: true,
        lines: [
          '  ◆ Plugin de Orca',
          '',
          '  Orca pide tu aprobación para Orca Multiagent Kit 0.7.0',
          '      · Runs its own code in a separate Node.js process.',
          '      · terminal:send: Type and run commands in your terminals, local and SSH',
          '      · terminal:read: Read the output of your terminals',
          '  › ¿Apruebas este acceso? [s/N]'
        ]
      })
    }
  },
  // El borrador de la pestaña Consumo guardado y la pregunta de `omk budget set` encima. El panel abre
  // siempre en Avisos: para ver Consumo, `orca plugin shot . --act` con
  // {"select":{"label":"Secciones"},"value":"budget"} (ver docs/PLUGIN-ORCA.md).
  'consumo-pregunta': {
    persisted: {
      plugin: { budget: { model: 'sonnet', effort: 'high', maxWorkers: '2', maxShots: '10', threshold: '150000', profiles: true } }
    },
    requests: {
      'kit.action': action({
        title: 'omk budget set',
        state: 'asking',
        detail: 'omk pregunta antes de seguir: lee en la salida lo que pide y contesta aquí o en su terminal.',
        canAnswer: true,
        lines: [
          '  ! 1 perfil de Orca lleva «[1m]» en el modelo (configuración de Orca, no del kit):',
          '      + modelo                   perfil de Orca 1a2b3c4d  opus[1m] → sonnet',
          '',
          '  ◆ Cambios propuestos',
          '      + modelo                   Claude Code  opus[1m] → sonnet',
          '      + esfuerzo                 Claude Code  medium → high',
          '      + workers a la vez         ORCHESTRATION.md  3 → 2',
          '      + capturas por revisión    ORCHESTRATION.md  sin definir → 10',
          '      + umbral de conversación   ~/.agents/budget.json  sin definir → 150000',
          '  › ¿Aplico estos cambios? Haré una copia antes. [s/N] '
        ]
      })
    }
  },
  'accion-fallo': {
    requests: {
      'kit.action': action({
        title: 'omk verify',
        state: 'failed',
        detail: 'Terminó con errores (código 1): míralos en la salida.',
        endedAt: Date.now() - 5000,
        lines: [
          '  ◆ VERIFICACIÓN',
          '    Claude Code',
          '',
          '  ✓ núcleo en ~/.agents/AGENTS.md (v1.7.0)',
          '  ✗ Claude Code: skills copiadas en vez de enlazadas (acabarán divergiendo; ejecuta omk install): orca',
          '',
          '  ✗ 1 fallo  repáralos con omk install'
        ]
      })
    }
  }
})
