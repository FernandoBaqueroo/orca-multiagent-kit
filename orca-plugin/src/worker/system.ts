// Lo que el worker hace fuera de la API de Orca, para que funcione también con agentes que corren
// como chat de Orca (sin terminal: la API no puede escribirles ni avisa de sus herramientas):
// - leer los `plan.json` de la skill orca del disco, y
// - mandar la respuesta de la persona al buzón del run con `orca orchestration send`, que Orca
//   entrega en el chat del coordinador.
// - leer la caché del aviso de versión (`~/.agents/state/update.json`) y, para ponerla al día,
//   ejecutar el lanzador autónomo del kit (`~/.agents/hooks/omk-notice.cjs`).
// Nunca pasa por una shell: `execFile` con los argumentos tal cual. Los tests lo sustituyen.

/** Un `plan.json` de `<workspace>/.work/runs/<run>/`. */
export type PlanFile = { path: string; mtimeMs: number; content: string }

/** Lo que el aviso de versión lee de `~/.agents`: el texto de cada fichero, o `null` si no existe. */
export type KitUpdateFiles = { state: string | null; installed: string | null }

export type KitSystem = {
  /** Los `plan.json` de un workspace, cambiados después de `since` (ms desde epoch). */
  readPlans(workspacePath: string, since: number): Promise<PlanFile[]>
  /** Manda `body` al buzón del run de Orca `orcaRun`: le llega al coordinador en su chat. */
  sendToRun(orcaRun: string, subject: string, body: string): Promise<void>
  /** `state/update.json` y `AGENT_KIT_VERSION` de la carpeta del kit del usuario (solo lectura). */
  readKitUpdate(): Promise<KitUpdateFiles>
  /**
   * Pone al día la caché del aviso: ejecuta `hooks/omk-notice.cjs` de la carpeta del kit del usuario con
   * el intérprete de este worker por su ruta absoluta y la carpeta del kit como cwd. Nada se
   * resuelve por el PATH ni desde un workspace. Lanza si no se pudo.
   */
  refreshKitUpdate(): Promise<void>
}

export const PLAN_FILE_MAX = 64 * 1024
// Un id de run de Orca (`run_4fbb2d2e147c`) y una carpeta de run del kit (`20261112-plugin-avisos`).
export const ORCA_RUN = /^run_[a-z0-9]{4,40}$/
const KIT_RUN = /^(?!\.+$)[\w.-]{1,80}$/
const RUNS_MAX = 50
const SEND_TIMEOUT_MS = 20_000
const KIT_FILE_MAX = 4096
const REFRESH_TIMEOUT_MS = 15_000
// Lo único del entorno que pasa al lanzador del kit: la carpeta del usuario y lo que Node pide en Windows.
const CHILD_ENV = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']

// Lo que falta es lo normal (no hay run, ni plan, ni esa ruta en esta plataforma); otro error sube.
const isMissing = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** La CLI de Orca que viene con la app que ejecuta este worker. */
async function orcaCli(): Promise<string> {
  const path = await import('node:path')
  const fs = await import('node:fs/promises')
  const app = path.dirname(process.execPath)
  const candidates =
    process.platform === 'win32'
      ? [path.join(app, 'resources', 'bin', 'orca.exe')]
      : [path.join(app, 'resources', 'bin', 'orca'), path.join(app, '..', 'Resources', 'bin', 'orca')]
  for (const file of candidates) {
    try {
      await fs.access(file)
      return file
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }
  throw Object.assign(new Error('no encuentro la CLI de Orca junto a la app'), { code: 'unavailable' })
}

/**
 * El entorno de la CLI. Orca arranca el worker con un entorno mínimo (sin `APPDATA` ni `HOME`), y
 * sin ellos la CLI no encuentra el runtime. Se completan desde la carpeta del usuario.
 */
async function cliEnv(): Promise<Record<string, string | undefined>> {
  const os = await import('node:os')
  const path = await import('node:path')
  const home = os.homedir()
  const env: Record<string, string | undefined> = { ...process.env, HOME: process.env.HOME ?? home }
  delete env.ELECTRON_RUN_AS_NODE
  if (process.platform === 'win32') {
    env.USERPROFILE ??= home
    env.APPDATA ??= path.join(home, 'AppData', 'Roaming')
    env.LOCALAPPDATA ??= path.join(home, 'AppData', 'Local')
  }
  return env
}

/** La carpeta del kit del usuario, como la resuelve `omk` (`AGENT_KIT_HOME` o `~/.agents`). */
async function agentsHome(): Promise<string> {
  const [os, path] = await Promise.all([import('node:os'), import('node:path')])
  return process.env.AGENT_KIT_HOME || path.join(os.homedir(), '.agents')
}

const refused = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

// Un fichero pequeño de la carpeta del kit; `null` si no existe. Un enlace, algo que no es un fichero normal
// o uno de más de 4 KiB se rechaza (lanza): el kit nunca escribe eso.
async function readKitFile(file: string): Promise<string | null> {
  const fs = await import('node:fs/promises')
  try {
    // `lstat`: un enlace simbólico no se sigue.
    const stat = await fs.lstat(file)
    if (!stat.isFile()) throw refused(`${file} no es un fichero normal (¿un enlace?)`)
    if (stat.size > KIT_FILE_MAX) throw refused(`${file} pasa de ${KIT_FILE_MAX} bytes`)
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

export function createNodeSystem(): KitSystem {
  return {
    async readKitUpdate() {
      const path = await import('node:path')
      const home = await agentsHome()
      const [state, installed] = await Promise.all([
        readKitFile(path.join(home, 'state', 'update.json')),
        readKitFile(path.join(home, 'AGENT_KIT_VERSION'))
      ])
      return { state, installed }
    },

    async refreshKitUpdate() {
      const [cp, path, fs, env, home] = await Promise.all([
        import('node:child_process'),
        import('node:path'),
        import('node:fs/promises'),
        cliEnv(),
        agentsHome()
      ])
      const hook = path.join(home, 'hooks', 'omk-notice.cjs')
      const stat = await fs.lstat(hook).catch(() => null)
      if (stat === null) throw refused('no existe ~/.agents/hooks/omk-notice.cjs: el kit instalado es anterior al aviso')
      if (!stat.isFile()) throw refused('~/.agents/hooks/omk-notice.cjs no es un fichero normal (¿un enlace?): no se ejecuta')
      // El worker corre con el Node de Orca (Electron en modo Node): se le pide lo mismo al hijo.
      // Entorno de lista blanca: nada de NODE_OPTIONS, NODE_PATH, NODE_CHANNEL_FD, NODE_UNIQUE_ID ni lo demás.
      const childEnv: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', AGENT_KIT_HOME: home }
      for (const name of CHILD_ENV) {
        const value = env[name]
        if (value !== undefined) childEnv[name] = value
      }
      await new Promise<void>((resolve, reject) => {
        cp.execFile(
          process.execPath,
          [hook],
          { cwd: home, timeout: REFRESH_TIMEOUT_MS, windowsHide: true, env: childEnv, maxBuffer: 64 * 1024 },
          (error) => (error ? reject(error) : resolve())
        )
      })
    },

    async readPlans(workspacePath, since) {
      const fs = await import('node:fs/promises')
      const path = await import('node:path')
      const runsDir = path.join(workspacePath, '.work', 'runs')
      let runs: string[]
      try {
        runs = await fs.readdir(runsDir)
      } catch (error) {
        // Sin `.work/runs/` no hay planes: es lo normal fuera de un run del kit.
        if (isMissing(error)) return []
        throw error
      }
      const plans: PlanFile[] = []
      for (const run of runs.filter((name) => KIT_RUN.test(name)).slice(-RUNS_MAX)) {
        const file = path.join(runsDir, run, 'plan.json')
        try {
          // `lstat`: un enlace simbólico no cuenta, solo un fichero de verdad dentro del run.
          const stat = await fs.lstat(file)
          if (!stat.isFile() || stat.size > PLAN_FILE_MAX || stat.mtimeMs <= since) continue
          plans.push({ path: file, mtimeMs: stat.mtimeMs, content: await fs.readFile(file, 'utf8') })
        } catch (error) {
          // Ese run no tiene plan.json (o desapareció mientras se leía).
          if (!isMissing(error)) throw error
        }
      }
      return plans
    },

    async sendToRun(orcaRun, subject, body) {
      if (!ORCA_RUN.test(orcaRun)) throw Object.assign(new Error('id de run de Orca no válido'), { code: 'invalid_params' })
      const [cp, cli, env] = await Promise.all([import('node:child_process'), orcaCli(), cliEnv()])
      const handle = `run:${orcaRun}`
      // `--from` el propio run: el plugin no es un terminal de Orca y la CLI pide un remitente.
      const args = ['orchestration', 'send', '--from', handle, '--to', handle, '--subject', subject, '--body', body, '--json']
      const stdout = await new Promise<string>((resolve, reject) => {
        cp.execFile(cli, args, { timeout: SEND_TIMEOUT_MS, windowsHide: true, env, maxBuffer: 1024 * 1024 }, (error, out) =>
          error && !out ? reject(error) : resolve(out)
        )
      })
      let reply: { ok?: boolean; error?: { code?: string; message?: string } }
      try {
        reply = JSON.parse(stdout) as typeof reply
      } catch {
        throw Object.assign(new Error('la CLI de Orca no respondió en JSON'), { code: 'unavailable' })
      }
      if (reply.ok !== true) {
        const message = `${reply.error?.code ?? 'error'}: ${String(reply.error?.message ?? '').split('\n')[0]}`
        throw Object.assign(new Error(`Orca no entregó el mensaje (${message})`), { code: 'unavailable' })
      }
    }
  }
}
