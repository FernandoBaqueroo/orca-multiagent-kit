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
    // Un fichero enorme o una carpeta en su lugar no se leen.
    await writeFile(join(home, 'state', 'update.json'), 'x'.repeat(5000))
    await rm(join(home, 'AGENT_KIT_VERSION'))
    await mkdir(join(home, 'AGENT_KIT_VERSION'))
    assert.deepEqual(await system.readKitUpdate(), { state: null, installed: null })
  })
})

test('el lanzador del kit corre con la carpeta del usuario como cwd, por ruta absoluta y sin shell', async () => {
  await withKitHome(async (home) => {
    await mkdir(join(home, 'hooks'), { recursive: true })
    // Deja constancia de dónde y con qué intérprete se ejecutó.
    await writeFile(
      join(home, 'hooks', 'omk-notice.cjs'),
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.json'), JSON.stringify({ cwd: process.cwd(), exec: process.execPath, node: process.env.NODE_OPTIONS ?? null }))"
    )
    const saved = process.env.NODE_OPTIONS
    process.env.NODE_OPTIONS = '--no-warnings'
    try {
      await createNodeSystem().refreshKitUpdate()
    } finally {
      if (saved === undefined) delete process.env.NODE_OPTIONS
      else process.env.NODE_OPTIONS = saved
    }
    const ran = JSON.parse(await readFile(join(home, 'hooks', 'ran.json'), 'utf8')) as { cwd: string; exec: string; node: string | null }
    assert.equal(await realpath(ran.cwd), await realpath(home))
    assert.equal(ran.exec, process.execPath)
    assert.equal(ran.node, null)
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
