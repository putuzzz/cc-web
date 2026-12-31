import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import express, { type ErrorRequestHandler } from 'express'
import type { NativeModels } from '../shared/nativeModel'
import type { Provider } from '../shared/providers'

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'native-model-api-')))
  const config = join(home, 'config'),
    dir = join(home, 'private store')
  const a = join(home, 'a'),
    b = join(home, 'b')
  const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = config
  await Promise.all(
    [config, join(a, '.claude'), join(b, '.claude')].map((path) => mkdir(path, { recursive: true })),
  )
  const { registerNativeModel } = await import('./nativeModel.ts')
  const { createProviderStore } = await import('./providers.ts')
  const app = express()
  app.use(express.json())
  const store = createProviderStore(dir)
  store.register(app)
  registerNativeModel(
    app,
    async (id) => (id === 'a' ? a : b),
    async (_cwd, _scope, action) => action(),
    store,
    dir,
  )
  app.use(((err, _req, res, _next) =>
    res.status(err.status || 500).json({ error: err.message })) satisfies ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port + '/api/'
  async function call<T = NativeModels>(path: string, body?: object, status = 200): Promise<T> {
    const res = await fetch(
      base + path,
      body
        ? {
            method: path === 'providers' ? 'POST' : 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : undefined,
    )
    const raw = await res.text()
    assert.ok(
      !/fixture-secret|apiKeyHelper|ANTHROPIC_|"apiKey":|claude-credential/.test(raw),
      'credential exposed',
    )
    assert.equal(res.status, status)
    return JSON.parse(raw)
  }
  const get = (id = 'a') => call('claude/model?project=' + id)
  const patch = (body: object, status = 200) =>
    call('claude/model', { project: 'a', scope: 'project', ...body }, status)
  const provider = async (key: string, previous?: Provider, baseUrl = 'https://first.invalid/v1') =>
    (
      await call<{ providers: Provider[] }>('providers', {
        id: previous?.id,
        revision: previous?.revision,
        name: 'Test',
        preset: 'custom',
        auth: 'apiKey',
        baseUrl,
        apiKey: 'fixture-secret-' + key,
        models: [{ id: 'test-model' }],
      })
    ).providers[0]
  return {
    get,
    patch,
    provider,
    a,
    dir,
    config,
    home,
    global: join(config, 'settings.json'),
    shared: join(a, '.claude/settings.json'),
    local: join(a, '.claude/settings.local.json'),
  }
}

test('model revisions are bound to scope and project, with shared and local overrides isolated', async (t) => {
  const f = await fixture(t)
  const initial = await f.get()
  const global = { scope: 'global', revision: initial.global.revision, model: 'global-model' }
  const saved = await f.patch(global)
  assert.deepEqual(saved.effective, { model: 'global-model', scope: 'global' })
  await f.patch(global, 409)
  const shared = '{"env":{"ANTHROPIC_MODEL":"shared-model"}}'
  await writeFile(f.shared, shared)
  const local = { revision: saved.project.revision, model: 'local-model' }
  await f.patch({ ...local, project: 'b' }, 409)
  const overridden = await f.patch(local)
  assert.deepEqual(overridden.effective, { model: 'local-model', scope: 'project' })
  assert.deepEqual((await f.get('b')).effective, saved.effective)
  const reset = await f.patch({ revision: overridden.project.revision, model: null })
  assert.deepEqual(reset.effective, { model: 'shared-model', scope: 'project' })
  assert.equal(await readFile(f.shared, 'utf8'), shared)
})

test('model endpoint rejects invalid fields and stale providers, and the helper binds keys to the destination', async (t) => {
  const f = await fixture(t)
  const first = await f.provider('one')
  const select = {
    revision: (await f.get()).project.revision,
    model: 'test-model',
    providerId: first.id,
    providerRevision: first.revision,
  }
  for (const bad of [
    { scope: 'local' },
    { env: {} },
    { apiKey: 'fixture-secret' },
    { model: null },
    { model: 'default' },
    { model: '--flag' },
    { model: 'not available' },
    { model: 'unlisted' },
    { providerRevision: undefined },
  ]) {
    await f.patch({ ...select, ...bad }, 422)
  }
  const applied = await f.patch(select)
  assert.equal(applied.effective.providerId, first.id)
  const raw = await readFile(f.local, 'utf8')
  assert.doesNotMatch(raw, /fixture-secret/)
  const keyBinding = JSON.parse(raw).apiKeyHelper.match(/[0-9a-f]{64}$/)?.[0]
  assert.ok(keyBinding)
  const check = (key?: string) => {
    const result = spawnSync(process.execPath, [join(f.dir, 'claude-credential.cjs'), keyBinding], {
      cwd: f.a,
      env: { HOME: f.home, CLAUDE_CONFIG_DIR: f.config },
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(result.status, key ? 0 : 1)
    assert.ok(result.stdout === (key ? 'fixture-secret-' + key : ''), 'unexpected credential output')
    assert.doesNotMatch(result.stderr, /fixture-secret/)
  }
  check('one')
  const second = await f.provider('two', first)
  await f.patch({ ...select, revision: applied.project.revision }, 409)
  check('two')
  const settings = JSON.parse(raw)
  settings.env.ANTHROPIC_BASE_URL = 'https://other.invalid'
  await writeFile(f.local, JSON.stringify(settings))
  check()
  await writeFile(f.local, raw)
  await f.provider('three', second, 'https://new.invalid')
  check()
  assert.equal((await f.get()).project.changed, true)
})

test('a malformed settings file blocks edits to that layer and leaves the other usable', async (t) => {
  const f = await fixture(t)
  const before = await f.get()
  await writeFile(f.global, '   ')
  const badGlobal = await f.get()
  assert.ok(badGlobal.global.error)
  await f.patch({ scope: 'global', model: 'new', revision: before.global.revision }, 422)
  const local = await f.patch({ revision: badGlobal.project.revision, model: 'local' })
  assert.equal(local.effective.model, 'local')
  assert.equal(await readFile(f.global, 'utf8'), '   ')
  await rm(f.global)
  const broken = '{"env":{"ANTHROPIC_API_KEY":"fixture-secret"'
  await writeFile(f.local, broken)
  const badProject = await f.get()
  assert.ok(badProject.project.error)
  await f.patch({ model: null, revision: local.project.revision }, 422)
  const global = await f.patch({ scope: 'global', revision: badProject.global.revision, model: 'valid' })
  assert.equal(global.global.model, 'valid')
  assert.equal(await readFile(f.local, 'utf8'), broken)
})

test('a workspace containing the global settings still has a separate local model', async (t) => {
  const f = await fixture(t)
  process.env.CLAUDE_CONFIG_DIR = join(f.a, '.claude')
  const original = JSON.stringify({ model: 'global-model', env: { ANTHROPIC_API_KEY: 'fixture-secret' } })
  await writeFile(f.shared, original)
  const initial = await f.get()
  assert.equal(initial.effective.scope, 'global')
  const applied = await f.patch({ revision: initial.project.revision, model: 'local-model' })
  assert.equal(applied.effective.model, 'local-model')
  assert.equal(applied.effective.scope, 'project')
  assert.equal(await readFile(f.shared, 'utf8'), original)
  const cleared = await f.patch({ revision: applied.project.revision, model: null })
  assert.deepEqual(cleared.effective, initial.effective)
  await assert.rejects(readFile(f.local), { code: 'ENOENT' })
})

test('an unrelated project credential must not inherit a new provider URL', async (t) => {
  const f = await fixture(t)
  const provider = await f.provider('one')
  const global = {
    scope: 'global',
    revision: (await f.get()).global.revision,
    model: 'test-model',
    providerId: provider.id,
    providerRevision: provider.revision,
  }
  const original = JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'fixture-secret' } })
  await writeFile(f.local, original)
  await f.patch(global, 422)
  assert.equal(await readFile(f.local, 'utf8'), original)
  await assert.rejects(readFile(f.global), { code: 'ENOENT' })
  await rm(f.local)
  const active = await f.patch(global)
  await f.patch({ revision: active.project.revision, model: 'unrelated-model' }, 422)
  assert.deepEqual((await f.get()).effective, active.effective)
})
