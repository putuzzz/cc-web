import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import express, { type Express } from 'express'
import { providerGateway, registerProviderTests } from './providerGateway.ts'
import { createProviderStore } from './providers.ts'

const model = 'vendor/demo:model'
const apiKey = 'fixture-provider-secret'

async function listen(t: TestContext, app: Express) {
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return 'http://127.0.0.1:' + address.port
}

async function fixture(t: TestContext, stream?: (res: express.Response) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'desk-gateway-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const upstream = express()
  const hits: express.Request[] = []
  upstream.use(express.json(), (req, res) => {
    hits.push(req)
    switch (req.path.split('/')[1]) {
      case 'redirect':
        return res.redirect(307, '/unexpected')
      case 'denied':
        return res.status(401).send(apiKey)
      case 'invalid':
        return res.send('<html>login</html>')
    }
    if (req.method === 'GET' && req.path.endsWith('/models'))
      return res.json({
        data: [
          { id: model },
          { id: model },
          { id: '-bad' },
          { id: apiKey },
          { info: apiKey },
          { id: 'vendor/second', secret: apiKey },
        ],
      })
    if (req.body?.stream) {
      res.type('text/event-stream')
      if (stream) return stream(res)
      return res.send('data: hello\n\n')
    }
    res.json({ type: 'message', content: [] })
  })
  const address = await listen(t, upstream)
  const provider = {
    name: 'Fixture',
    preset: 'custom',
    baseUrl: address + '/prefix/v1',
    models: [{ id: model }],
    auth: 'bearer' as const,
    apiKey,
  }
  return { hits, address, provider, store: createProviderStore(dir) }
}

function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

test('provider gateway pins models, isolates credentials and forwards Messages and count_tokens', async (t) => {
  const { store, provider, hits } = await fixture(t)
  for (const auth of ['bearer', 'apiKey', 'none'] as const) {
    const p = await store.prepare({ ...provider, auth, apiKey: auth === 'none' ? undefined : apiKey })
    const { env, activate, close } = await providerGateway(p, model)
    activate()
    t.after(close)
    const base = env.ANTHROPIC_BASE_URL
    const headers = {
      'x-api-key': env.ANTHROPIC_API_KEY,
      authorization: 'Bearer local',
      cookie: 'private',
      'x-project': 'private',
      'anthropic-beta': 'test',
    }
    assert.ok(!JSON.stringify(env).includes(apiKey))
    for (const [path, stream] of [
      ['/v1/messages', true],
      ['/v1/messages', false],
      ['/v1/messages/count_tokens', false],
    ] as const) {
      const res = await post(base + path + '?beta=true', { model: 'sonnet', stream, messages: [] }, headers)
      assert.equal(res.status, 200)
      const body = await res.text()
      if (stream) assert.equal(body, 'data: hello\n\n')
      const [sent] = hits.splice(0)
      assert.equal(sent.path, '/prefix' + path)
      assert.deepEqual(sent.body, { model, stream, messages: [] })
      assert.equal(sent.headers.authorization, auth === 'bearer' ? 'Bearer ' + apiKey : undefined)
      assert.equal(sent.headers['x-api-key'], auth === 'apiKey' ? apiKey : undefined)
      assert.equal(sent.headers['anthropic-beta'], 'test')
      assert.equal(sent.headers['accept-encoding'] === 'identity', stream)
      assert.equal(sent.headers.cookie, undefined)
      assert.equal(sent.headers['x-project'], undefined)
    }
  }
})

test(
  'the gateway delivers the first SSE event while the upstream response is still open',
  { timeout: 5000 },
  async (t) => {
    const first = 'data: first\n\n'
    const last = 'data: last\n\n'
    let finish: (() => void) | undefined
    const { store, provider } = await fixture(t, (res) => {
      finish = () => res.end(last)
      res.write(first)
    })
    const { env, activate, close } = await providerGateway(await store.prepare(provider), model)
    activate()
    t.after(close)
    const reply = await post(
      env.ANTHROPIC_BASE_URL + '/v1/messages',
      { model, stream: true },
      {
        'x-api-key': env.ANTHROPIC_API_KEY,
      },
    )
    assert.equal(reply.status, 200)
    const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader()
    let received = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value
      // Release the second event only when the full first event has arrived.
      if (received === first) {
        assert.ok(finish)
        finish()
      }
    }
    assert.equal(received, first + last)
  },
)

test('independent local sessions reject other tokens, close separately and never follow redirects', async (t) => {
  const { provider, address, store, hits } = await fixture(t)
  const p = await store.prepare(provider)
  const a = await providerGateway(p, model)
  const b = await providerGateway({ ...p, baseUrl: address + '/redirect' }, model)
  t.after(b.close)
  const send = (base: string, key: string, path = '/v1/messages') =>
    post(base + path, { model }, { 'x-api-key': key })
  try {
    // Even the valid local token cannot reach the upstream during preparation.
    assert.equal((await send(a.env.ANTHROPIC_BASE_URL, a.env.ANTHROPIC_API_KEY)).status, 403)
    a.activate()
    b.activate()
    assert.equal((await send(a.env.ANTHROPIC_BASE_URL, b.env.ANTHROPIC_API_KEY)).status, 403)
    assert.equal((await send(a.env.ANTHROPIC_BASE_URL, a.env.ANTHROPIC_API_KEY, '/other')).status, 404)
    assert.equal(hits.length, 0)
  } finally {
    a.close()
  }
  await assert.rejects(send(a.env.ANTHROPIC_BASE_URL, a.env.ANTHROPIC_API_KEY))
  const res = await send(b.env.ANTHROPIC_BASE_URL, b.env.ANTHROPIC_API_KEY)
  assert.equal(res.status, 502)
  assert.deepEqual(
    hits.map((h) => h.url),
    ['/redirect/v1/messages'],
  )
})

test('explicit connection probe sends only the fixed sample and suppresses upstream errors', async (t) => {
  const { provider, address, store, hits } = await fixture(t)
  const app = express()
  app.use(express.json())
  registerProviderTests(app, store)
  const url = (await listen(t, app)) + '/api/providers/test'
  assert.equal((await post(url, { provider, model: 'unlisted' })).status, 422)
  assert.equal(hits.length, 0)
  const ok = await post(url, { provider, model, project: 'private', tools: ['private'], prompt: 'private' })
  assert.equal((await ok.json()).ok, true)
  assert.deepEqual(hits[0].body, { model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply OK.' }] })
  for (const target of ['invalid', 'denied', 'redirect']) {
    const response = await post(url, { provider: { ...provider, baseUrl: address + '/' + target }, model })
    const result = await response.json()
    assert.ok(result.error && !result.error.includes(apiKey))
  }
  assert.equal(hits.length, 4)
})

test('fetching candidate IDs uses the selected endpoint without exposing credentials or requiring a model', async (t) => {
  const { provider, store, hits } = await fixture(t)
  const app = express()
  app.use(express.json())
  registerProviderTests(app, store)
  const reply = await post((await listen(t, app)) + '/api/providers/models', {
    provider: { ...provider, models: [] },
  })
  assert.deepEqual(await reply.json(), { models: [model, 'vendor/second'] })
  assert.equal(hits[0].method, 'GET')
  assert.equal(hits[0].path, '/prefix/v1/models')
  assert.equal(hits[0].headers.authorization, 'Bearer ' + apiKey)
})
