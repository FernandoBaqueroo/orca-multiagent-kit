// Lo que el worker lee del disco para los chats de Orca, contra una carpeta temporal de verdad.
import { afterEach, assert, test } from 'orca/testing'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createNodeSystem, PLAN_FILE_MAX } from './system.ts'

let dir: string | null = null
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = null
})

const plan = async (root: string, run: string, content: string, mtimeSeconds: number) => {
  await mkdir(join(root, '.work', 'runs', run), { recursive: true })
  const file = join(root, '.work', 'runs', run, 'plan.json')
  await writeFile(file, content)
  await utimes(file, mtimeSeconds, mtimeSeconds)
  return file
}

test('lee los plan.json nuevos de .work/runs y nada más', async () => {
  dir = await mkdtemp(join(tmpdir(), 'omk-plans-'))
  const old = 1_000_000
  const fresh = 2_000_000
  await plan(dir, 'viejo', '{"v":"viejo"}', old)
  const nuevo = await plan(dir, 'nuevo', '{"v":"nuevo"}', fresh)
  await plan(dir, 'enorme', 'x'.repeat(PLAN_FILE_MAX + 1), fresh)
  await plan(dir, 'con espacio', '{}', fresh)
  const plans = await createNodeSystem().readPlans(dir, (old + 1) * 1000)
  assert.deepEqual(plans.map(({ path, content }) => ({ path, content })), [{ path: nuevo, content: '{"v":"nuevo"}' }])
})

test('un enlace simbólico en lugar del plan.json no se sigue', async () => {
  dir = await mkdtemp(join(tmpdir(), 'omk-plans-'))
  await writeFile(join(dir, 'secreto.txt'), 'no')
  await mkdir(join(dir, '.work', 'runs', 'r1'), { recursive: true })
  try {
    await symlink(join(dir, 'secreto.txt'), join(dir, '.work', 'runs', 'r1', 'plan.json'))
  } catch (error) {
    // Windows sin modo desarrollador no deja crear enlaces: no hay nada que probar.
    assert.equal((error as { code?: unknown }).code, 'EPERM')
    return
  }
  assert.deepEqual(await createNodeSystem().readPlans(dir, 0), [])
})

test('sin .work/runs no hay planes', async () => {
  dir = await mkdtemp(join(tmpdir(), 'omk-plans-'))
  assert.deepEqual(await createNodeSystem().readPlans(dir, 0), [])
  assert.deepEqual(await createNodeSystem().readPlans(join(dir, 'no-existe'), 0), [])
})

test('un id de run que no es de Orca no llega a la CLI', async () => {
  for (const id of ['run_x; rm -rf ~', '--help', 'run:otro', '']) {
    await assert.rejects(createNodeSystem().sendToRun(id, 'asunto', 'sí'), /no válido/)
  }
})

// Una carpeta del kit de mentira, en la que `AGENT_KIT_HOME` apunta mientras dura `run`.
const withKitHome = async (run: (home: string) => Promise<void>) => {
  dir = await mkdtemp(join(tmpdir(), 'omk-kit-'))
  const saved = process.env.AGENT_KIT_HOME
  process.env.AGENT_KIT_HOME = dir
  try {
    await run(dir)
  } finally {
    if (saved === undefined) delete process.env.AGENT_KIT_HOME
    else process.env.AGENT_KIT_HOME = saved
  }
}

test('lee la caché del aviso y la versión instalada de la carpeta del kit, y solo eso', async () => {
  await withKitHome(async (home) => {
    const system = createNodeSystem()
    assert.deepEqual(await system.readKitUpdate(), { state: null, installed: null })
    await mkdir(join(home, 'state'), { recursive: true })
    await writeFile(join(home, 'state', 'update.json'), '{"latest":"1.10.0"}')
    await writeFile(join(home, 'AGENT_KIT_VERSION'), '1.9.1\n')
    assert.deepEqual(await system.readKitUpdate(), { state: '{"latest":"1.10.0"}', installed: '1.9.1\n' })
    // Un fichero enorme o una carpeta en su lugar se rechazan (no se leen como si faltaran).
    await writeFile(join(home, 'state', 'update.json'), 'x'.repeat(5000))
    await assert.rejects(system.readKitUpdate(), /pasa de 4096 bytes/)
    await writeFile(join(home, 'state', 'update.json'), '{}')
    await rm(join(home, 'AGENT_KIT_VERSION'))
    await mkdir(join(home, 'AGENT_KIT_VERSION'))
    await assert.rejects(system.readKitUpdate(), /no es un fichero normal/)
  })
})

// Los enlaces simbólicos pueden no estar permitidos (Windows sin privilegios): entonces no hay qué probar.
const link = async (target: string, path: string) => {
  try {
    await symlink(target, path)
    return true
  } catch (error) {
    if ((error as { code?: string }).code === 'EPERM') return false
    throw error
  }
}

test('un enlace en update.json, AGENT_KIT_VERSION o el lanzador se rechaza: no se sigue ni se ejecuta', async () => {
  await withKitHome(async (home) => {
    const secret = join(home, 'secreto.txt')
    await writeFile(secret, '{"latest":"9.9.9"}')
    await mkdir(join(home, 'state'), { recursive: true })
    await mkdir(join(home, 'hooks'), { recursive: true })
    await writeFile(join(home, 'AGENT_KIT_VERSION'), '1.9.1')
    if (!(await link(secret, join(home, 'state', 'update.json')))) return
    await assert.rejects(createNodeSystem().readKitUpdate(), /no es un fichero normal/)
    await rm(join(home, 'state', 'update.json'))
    await rm(join(home, 'AGENT_KIT_VERSION'))
    await link(secret, join(home, 'AGENT_KIT_VERSION'))
    await assert.rejects(createNodeSystem().readKitUpdate(), /no es un fichero normal/)
    const ran = join(home, 'ran.txt')
    await writeFile(join(home, 'otro.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'x')`)
    await link(join(home, 'otro.cjs'), join(home, 'hooks', 'omk-notice.cjs'))
    await assert.rejects(createNodeSystem().refreshKitUpdate(), /no es un fichero normal/)
    await assert.rejects(readFile(ran), /ENOENT/)
  })
})

test('el lanzador del kit corre con la carpeta del usuario como cwd, por ruta absoluta y sin shell', async () => {
  await withKitHome(async (home) => {
    await mkdir(join(home, 'hooks'), { recursive: true })
    // Deja constancia de dónde y con qué intérprete se ejecutó.
    await writeFile(
      join(home, 'hooks', 'omk-notice.cjs'),
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.json'), JSON.stringify({ cwd: process.cwd(), exec: process.execPath, env: process.env }))"
    )
    // Variables que no deben llegar al lanzador (y un secreto cualquiera del entorno del worker).
    const hostile = { NODE_OPTIONS: '--no-warnings', NODE_PATH: '/x', NODE_UNIQUE_ID: '1', OMK_SECRETO: 'token' }
    const saved = Object.fromEntries(Object.keys(hostile).map((name) => [name, process.env[name]]))
    Object.assign(process.env, hostile)
    try {
      await createNodeSystem().refreshKitUpdate()
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
    const ran = JSON.parse(await readFile(join(home, 'hooks', 'ran.json'), 'utf8')) as { cwd: string; exec: string; env: Record<string, string> }
    assert.equal(await realpath(ran.cwd), await realpath(home))
    assert.equal(ran.exec, process.execPath)
    // B2: lista blanca. B4: AGENT_KIT_HOME llega.
    for (const name of Object.keys(hostile)) assert.equal(ran.env[name], undefined, name)
    assert.equal(ran.env.NODE_CHANNEL_FD, undefined)
    assert.equal(ran.env.AGENT_KIT_HOME, home)
    assert.equal(ran.env.ELECTRON_RUN_AS_NODE, '1')
  })
})

test('sin lanzador, o si el lanzador falla, refreshKitUpdate lanza', async () => {
  await withKitHome(async (home) => {
    await assert.rejects(createNodeSystem().refreshKitUpdate(), /anterior al aviso/)
    await mkdir(join(home, 'hooks'), { recursive: true })
    await writeFile(join(home, 'hooks', 'omk-notice.cjs'), 'process.exit(3)')
    await assert.rejects(createNodeSystem().refreshKitUpdate())
  })
})
