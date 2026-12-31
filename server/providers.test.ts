import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import express, { type ErrorRequestHandler } from 'express'
import type { Provider, ProviderDraft } from '../shared/providers'
import { createProviderStore } from './providers.ts'

const key = 'sk-desk-fixture'
const draft: ProviderDraft = {
  name: '测试服务商',
  preset: 'custom',
  baseUrl: 'https://example.invalid/anthropic/',
  auth: 'bearer',
  apiKey: key,
  models: [{ id: ' vendor/model:v1 ', name: ' 示例 ' }, { id: 'long[1m]' }],
}

async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'desk-providers-'))
  const dir = join(folder, 'test')
  const store = createProviderStore(dir)
  const app = express()
  app.use(express.json())
  store.register(app)
  app.use(((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message })) satisfies ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    server.close()
    await rm(folder, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port + '/api/providers'
  async function request(body?: unknown, remove?: string) {
    const url = base + (remove ? '/' + remove : '')
    const response = await fetch(url, {
      method: remove ? 'DELETE' : body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    assert.ok(!text.includes(key) && !text.includes('"apiKey":'), 'credential exposed in response')
    const { providers, error } = JSON.parse(text) as { providers: Provider[]; error?: string }
    return { status: response.status, providers, error }
  }
  return { store, dir, file: join(dir, 'providers.json'), request }
}

test('only server-side resolution returns the secret, including after a restart', async (t) => {
  const { store, dir, file, request } = await fixture(t)
  assert.deepEqual((await request()).providers, [])
  assert.equal((await store.prepare(draft)).apiKey, key)
  await assert.rejects(stat(dir), { code: 'ENOENT' })
  const {
    providers: [p],
  } = await request(draft)
  assert.ok(p.hasKey && p.id && p.revision)
  assert.equal(p.baseUrl, 'https://example.invalid/anthropic')
  assert.deepEqual(p.models, [{ id: 'vendor/model:v1', name: '示例' }, { id: 'long[1m]' }])
  if (process.platform !== 'win32') {
    assert.equal((await stat(dir)).mode & 0o777, 0o700)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
  assert.deepEqual(await readdir(dir), ['providers.json'])
  assert.equal((await createProviderStore(dir).resolve(p.id, p.revision)).apiKey, key)
  const edit = { ...draft, id: p.id, revision: p.revision, apiKey: '', models: [] }
  assert.equal((await store.prepare(edit)).apiKey, key)
  assert.deepEqual((await request()).providers, [p])
  const {
    providers: [changed],
  } = await request(edit)
  assert.notEqual(changed.revision, p.revision)
  assert.equal((await store.resolve(changed.id)).apiKey, key)
  assert.deepEqual(changed.models, [])
  await assert.rejects(store.resolve(p.id, p.revision), { status: 409 })
  assert.equal((await request(edit)).status, 409)
  assert.equal((await request({ revision: p.revision }, p.id)).status, 409)
  assert.deepEqual((await request({ revision: changed.revision }, p.id)).providers, [])
  await assert.rejects(store.resolve(p.id), { status: 404 })
  assert.equal((await readFile(file, 'utf8')).includes(key), false)
})

test('changing endpoints cannot reuse a stored key and unauthenticated access is local only', async (t) => {
  const { request, store } = await fixture(t)
  const {
    providers: [p],
  } = await request(draft)
  const edit = { ...draft, id: p.id, revision: p.revision, apiKey: undefined, baseUrl: 'https://other.invalid' }
  await assert.rejects(store.prepare(edit), /重新填写/)
  assert.equal((await request(edit)).status, 422)
  assert.equal((await request({ ...edit, auth: 'none' })).status, 422)
  const updated = await request({ ...edit, auth: 'apiKey', apiKey: key + '2' })
  assert.equal((await store.resolve(p.id)).apiKey, key + '2')
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const prepared = await store.prepare({
      ...draft,
      name: '本机服务',
      auth: 'none',
      apiKey: '',
      baseUrl: 'http://' + host + ':11434',
    })
    assert.equal(prepared.hasKey, false)
  }
  const local = await request({
    ...edit,
    revision: updated.providers[0].revision,
    baseUrl: 'http://localhost:11434',
    auth: 'none',
  })
  assert.equal(local.providers[0].hasKey, false)
  assert.equal((await store.resolve(p.id)).apiKey, undefined)
})

test('invalid endpoints, unsafe model IDs and duplicate labels do not persist credentials', async (t) => {
  const { request, store } = await fixture(t)
  for (const baseUrl of [
    'http://example.invalid',
    'http://localhost.example.invalid',
    'file:///tmp/foo',
    'https://@example.invalid',
    'https://user:pw@example.invalid',
    'https://example.invalid/v1/messages/',
    'https://example.invalid?api_key=' + key,
    'https://example.invalid/fragment#',
    'https://example.invalid/' + key,
  ])
    await assert.rejects(store.prepare({ ...draft, baseUrl }), { status: 422 })
  for (const id of ['', 'default', '-x', 'a b', 'a\nfoo', 'x'.repeat(513), key]) {
    await assert.rejects(store.prepare({ ...draft, models: [{ id }] }), { status: 422 })
  }
  for (const patch of [
    { name: key },
    { apiKey: '' },
    { auth: 'wrong' },
    { apiKey: 'abc\nxyz' },
    { extra: key },
    { models: [{ id: 'a' }, { id: ' a ' }] },
    { models: [{ id: 'abc', name: 'MODEL' }, { id: 'model' }] },
  ])
    assert.equal((await request({ ...draft, ...patch })).status, 422)
  assert.deepEqual((await request()).providers, [])
})

test('concurrent saves retain distinct providers with identical model IDs and reject stale writes', async (t) => {
  const { request } = await fixture(t)
  await Promise.all([request(draft), request({ ...draft, name: '另一个服务商' })])
  const { providers } = await request()
  assert.equal(providers.length, 2)
  assert.deepEqual(providers[0].models, providers[1].models)
  assert.equal((await request(draft)).status, 422)
  const { id, revision, name } = providers[0]
  const edit = { ...draft, id, revision, name }
  const saves = await Promise.all([request(edit), request(edit)])
  assert.deepEqual(saves.map((r) => r.status).sort(), [200, 409])
  assert.equal((await request()).providers.length, 2)
})

test('corrupt configuration and symlinks fail closed, without leaking or overwriting the file', async (t) => {
  const { dir, file, request } = await fixture(t)
  await request(draft)
  await writeFile(file, '{"apiKey":"' + key + '"')
  assert.equal((await request()).status, 500)
  assert.equal((await request(draft)).status, 500)
  assert.equal(await readFile(file, 'utf8'), '{"apiKey":"' + key + '"')
  if (process.platform !== 'win32') {
    await rm(file)
    const target = join(dir, 'target.json')
    await writeFile(target, '[]')
    await symlink(target, file)
    assert.equal((await request(draft)).status, 500)
    assert.equal(await readFile(target, 'utf8'), '[]')
  }
})
