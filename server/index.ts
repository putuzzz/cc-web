import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import express, { type ErrorRequestHandler } from 'express'
import { registerWorkspace, resolveWorkspace } from './workspace.ts'
import { registerClaude } from './claude.ts'
import { registerFiles } from './files.ts'

const production = process.argv.includes('--production')
const port = Number(process.env.PORT || 5173)
const app = express()
const server = createServer(app)
const hosts = new Set(['127.0.0.1', 'localhost'].map((host) => (port === 80 ? host : host + ':' + port)))
const cookie = 'cc_desk_' + port + '=' + randomBytes(32).toString('hex')
const signed = (header?: string) => header?.split(/;\s*/).includes(cookie)
app.disable('x-powered-by')
app.use((req, res, next) => {
  if (
    !hosts.has(req.headers.host || '') ||
    (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) ||
    (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
  ) {
    return void res.sendStatus(403)
  }
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (production)
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    )
  if (req.path.startsWith('/api/')) {
    res.set('Cache-Control', 'no-store')
    if (!signed(req.headers.cookie)) return void res.status(401).json({ error: '本地连接已重启，请刷新页面' })
    if (req.method !== 'GET' && (!req.headers.origin || !req.is('application/json')))
      return void res.sendStatus(403)
  } else if (req.path === '/' || req.path === '/index.html') {
    res.setHeader('Set-Cookie', cookie + '; HttpOnly; Path=/; SameSite=Strict')
  }
  next()
})
app.use('/api', express.json({ limit: '32mb' }))
await registerWorkspace(app)
const { releaseIdleSession, withBranchSwitch } = registerClaude(app, resolveWorkspace)
server.once('close', releaseIdleSession)
registerFiles(app, resolveWorkspace, withBranchSwitch)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: '找不到该接口' })
})
app.use(((err, _req, res, _next) => {
  if (res.headersSent) {
    res.end()
    return
  }
  const code = typeof err.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500
  res.status(code).json({
    error:
      code === 413
        ? '内容超出限制'
        : code === 400
          ? '请求格式错误'
          : err instanceof Error
            ? err.message
            : '本地服务出错',
  })
}) satisfies ErrorRequestHandler)

if (production) {
  app.use(express.static(resolve('dist')))
} else {
  const { createServer: createViteServer } = await import('vite')
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, cors: false },
    appType: 'spa',
  })
  app.use(vite.middlewares)
}
server.listen(port, '127.0.0.1', () => console.log('cc-web · http://127.0.0.1:' + port))
