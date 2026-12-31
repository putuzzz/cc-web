import { providerEnvironment } from './providerRoute.ts'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Writable } from 'node:stream'
import type { Express } from 'express'
import type { Provider } from '../shared/providers'
import type { createProviderStore } from './providers.ts'

type Connection = Provider & { apiKey?: string }
type Store = ReturnType<typeof createProviderStore>

// Use only the headers required by the Messages protocol. Local OAuth credentials,
// project-specific headers and cookies must never reach a different provider.
function headers(provider: Connection, beta?: string) {
  const h = new Headers({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01' })
  if (beta) h.set('anthropic-beta', beta)
  if (provider.auth === 'apiKey') h.set('x-api-key', provider.apiKey!)
  if (provider.auth === 'bearer') h.set('authorization', 'Bearer ' + provider.apiKey)
  return h
}

function url(provider: Connection, path: string) {
  return provider.baseUrl.replace(/\/v1$/, '') + '/v1/' + path
}

function explain(status: number) {
  if (status === 401 || status === 403) return '认证失败，请检查密钥、认证方式和模型权限。'
  if (status === 402) return '服务商账户余额不足或额度已用完。'
  if (status === 404) return '找不到接口或模型，请检查 API 地址和模型 ID。'
  if (status === 429) return '已达到请求频率或额度限制，请稍后重试。'
  if (status >= 300 && status < 400) return '接口发生重定向，请填写最终 API 地址。'
  if (status >= 500) return '服务商暂时不可用，请稍后重试。'
  return '请求被拒绝，请检查模型 ID 和 Anthropic Messages 兼容性。'
}

// Keep both probes bounded. Only the model IDs or a status may cross back to the browser.
async function readProbe(response: Response) {
  if (!response.body) return
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 4 * 1024 * 1024) return
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks).toString()) as {
      type?: string
      content?: unknown
      data?: { id?: unknown }[]
    }
  } catch {
    return
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Only triggered by an explicit click. Never send workspace, tools or chat contents.
export function registerProviderTests(app: Express, store: Store) {
  app.post(['/api/providers/test', '/api/providers/models'], async (req, res) => {
    const listing = req.path.endsWith('/models')
    const provider = await store.prepare(req.body?.provider)
    const model = req.body?.model
    if (!listing && (!model || !provider.models.some((m) => m.id === model))) {
      res.status(422).json({ error: '请先填写要测试的模型 ID。' })
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
    try {
      const reply = await fetch(url(provider, listing ? 'models' : 'messages'), {
        method: listing ? 'GET' : 'POST',
        headers: headers(provider),
        redirect: 'manual',
        signal,
        body: listing
          ? undefined
          : JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply OK.' }] }),
      })
      if (!reply.ok) {
        await reply.body?.cancel()
        res.json({
          error:
            listing && [404, 405].includes(reply.status)
              ? '此地址不支持列出模型，请手动填写 ID。'
              : explain(reply.status) + ' (HTTP ' + reply.status + ')',
        })
        return
      }
      const data = await readProbe(reply)
      if (listing) {
        const ids = new Set<string>()
        for (const item of Array.isArray(data?.data) ? data.data : []) {
          const id = item?.id
          if (
            typeof id === 'string' &&
            id !== 'default' &&
            /^(?!-)[^\s\x00-\x1f\x7f]{1,512}$/.test(id) &&
            !(provider.apiKey && id.includes(provider.apiKey))
          )
            ids.add(id)
          if (ids.size === 1000) break
        }
        res.json(ids.size ? { models: [...ids] } : { error: '未获取到可用模型，请手动填写 ID。' })
        return
      }
      if (data?.type !== 'message' || !Array.isArray(data.content)) {
        res.json({ error: '返回格式不匹配，请使用支持 Anthropic Messages 的 API 地址。' })
        return
      }
      res.json({ ok: true })
    } catch {
      if (!res.destroyed)
        res.json({ error: signal.aborted ? '连接超时，请稍后重试。' : '连接失败，请检查网络和 API 地址。' })
    }
  })
}

// One short-lived, loopback-only endpoint per CLI session. The CLI and its
// inherited tool processes receive a disposable local token, never a saved key.
export async function providerGateway(provider: Connection, model: string) {
  const token = randomBytes(32).toString('hex')
  let active = false
  const server = createServer(async (req, res) => {
    if (!active || req.method !== 'POST' || req.headers.origin || req.headers['x-api-key'] !== token) {
      res.writeHead(403).end()
      return
    }
    const path = req.url?.split('?')[0]
    if (path !== '/v1/messages' && path !== '/v1/messages/count_tokens') {
      res.writeHead(404).end()
      return
    }
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 128 * 1024 * 1024) {
          res.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      // CLI aliases and auxiliary calls (e.g. session titles) must not
      // resolve to a model from the user's unrelated local configuration.
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      data.model = model
      const beta = req.headers['anthropic-beta']
      const upstreamHeaders = headers(provider, typeof beta === 'string' ? beta : undefined)
      // Some proxies buffer SSE until the compressor flushes or the reply ends.
      if (path === '/v1/messages' && data.stream === true) upstreamHeaders.set('accept-encoding', 'identity')
      const reply = await fetch(url(provider, path.slice(4)), {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify(data),
        redirect: 'manual',
        signal: controller.signal,
      })
      if (!reply.ok || !reply.body) {
        await reply.body?.cancel()
        const status = reply.status >= 400 ? reply.status : 502
        res
          .writeHead(status, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: explain(reply.status) } }))
        return
      }
      res.writeHead(200, { 'Content-Type': reply.headers.get('content-type') || 'application/json' })
      await reply.body.pipeTo(Writable.toWeb(res))
    } catch {
      if (res.headersSent) res.destroy()
      else if (!res.destroyed)
        res.writeHead(502, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            type: 'error',
            error: { type: 'api_error', message: '无法连接服务商，请检查网络和 API 地址。' },
          }),
        )
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('无法创建本地模型连接')
  const env: Record<string, string> = {
    ...providerEnvironment('http://127.0.0.1:' + address.port, model),
    ANTHROPIC_API_KEY: token,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
  return {
    env,
    activate: () => {
      active = true
    },
    close: () => {
      active = false
      server.close()
      server.closeAllConnections()
    },
  }
}
