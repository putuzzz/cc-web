import { z } from 'zod'
import type { McpSearch, McpTemplate } from '../shared/mcp.ts'

// Registry records are untrusted data. Only generate forms for transports and
// runtimes the local CLI understands. Never execute package-supplied runners.
const text = z
  .string()
  .max(2048)
  .regex(/^[^\x00-\x1f\x7f]*$/)
const param = z.object({
  name: text.optional(),
  type: text.optional(),
  value: text.optional(),
  valueHint: text.optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  description: z.string().max(4096).optional(),
})
type Param = z.infer<typeof param>
const params = z.array(param).max(80).default([])
const remote = z.object({ type: text, url: text, headers: params })
const pkg = z.object({
  registryType: text,
  registryBaseUrl: text.optional(),
  identifier: text,
  version: text.optional(),
  transport: z.object({ type: text }),
  packageArguments: params,
  runtimeArguments: params,
  environmentVariables: params,
})
const serverSchema = z.object({
  name: text.min(1),
  description: z.string().max(5000).default(''),
  version: text,
  repository: z.object({ url: text.optional() }).optional(),
  remotes: z.array(z.unknown()).default([]),
  packages: z.array(z.unknown()).default([]),
})
const recordSchema = z.object({
  server: serverSchema,
  _meta: z.object({
    'io.modelcontextprotocol.registry/official': z.object({ status: text, isLatest: z.boolean().optional() }),
  }),
})

// Avoid mapping a publisher's generic "{path}" or "{token}" onto an actual
// process variable such as PATH. Users can replace each reference in the form.
const variable = (name: string) => '${MCP_INPUT_' + name.replace(/[^a-zA-Z0-9_]+/g, '_').toUpperCase() + '}'
function withPlaceholders(value: string) {
  return value.replace(/\$?\{([\w-]+)(?::-[^}]*)?\}/g, (_, name: string) => variable(name))
}

function remoteTemplate(r: z.infer<typeof remote>): McpTemplate | undefined {
  const type = r.type === 'streamable-http' ? 'http' : r.type === 'sse' ? 'sse' : null
  if (!type || !r.url.startsWith('https://')) return
  const notes: string[] = []
  const headers: Record<string, string> = Object.create(null)
  for (const h of r.headers) {
    if (!h.name || !/^[\w-]+$/.test(h.name)) return
    if (h.description) notes.push(h.name + ' · ' + h.description)
    if (!h.value && !h.isRequired) continue // optional auth, allow OAuth
    headers[h.name] = h.value ? withPlaceholders(h.value) : variable(h.name)
  }
  return {
    label: type.toUpperCase(),
    config: { type, url: withPlaceholders(r.url), ...(Object.keys(headers).length ? { headers } : {}) },
    notes,
  }
}

function appendArgs(out: string[], parameters: Param[], notes: string[]) {
  for (const arg of parameters) {
    if (!arg.isRequired && (!arg.value || /\{.+?\}/.test(arg.value))) continue
    if (arg.type === 'named' && arg.name) out.push(arg.name)
    if (arg.value) out.push(withPlaceholders(arg.value))
    else if (arg.valueHint || arg.type === 'positional')
      out.push(variable(arg.valueHint || arg.name || 'argument'))
    if (arg.description) notes.push(arg.description)
  }
}
function packageTemplate(p: z.infer<typeof pkg>): McpTemplate | undefined {
  const { identifier: id, registryType: kind, version: v, registryBaseUrl: base } = p
  if (p.transport.type !== 'stdio') return
  const notes: string[] = []
  const args: string[] = []
  let command: string
  const env: Record<string, string> = Object.create(null)
  for (const item of p.environmentVariables) {
    if (!item.name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(item.name)) return
    if (item.description && (item.isRequired || item.isSecret)) notes.push(item.name + ' · ' + item.description)
    if (item.isRequired) env[item.name] = variable(item.name)
  }
  // Require exact versions and the standard registry for that package type.
  if (kind === 'oci') {
    if (!/^[a-z0-9][a-z0-9_./-]*(?::(?!latest$)[a-zA-Z0-9_.-]+|@sha256:[a-f0-9]{64})$/.test(id)) return
    command = 'docker'
    args.push('run', '--rm', '-i')
    for (const a of p.runtimeArguments) {
      if (a.type !== 'named' || !a.name || !a.value) {
        if (a.isRequired) return
        continue
      }
      if (!a.isRequired && a.value.includes('{')) continue
      if (['-p', '--publish'].includes(a.name) && /^127\.0\.0\.1:\d+:\d+$/.test(a.value))
        args.push('-p', a.value)
      else if (['-e', '--env'].includes(a.name) && /^[a-zA-Z_]\w*=/.test(a.value)) {
        const i = a.value.indexOf('=')
        env[a.value.slice(0, i)] = withPlaceholders(a.value.slice(i + 1))
      } else if (a.isRequired) return
    }
    for (const key of Object.keys(env)) args.push('-e', key)
    args.push(id)
  } else {
    if (!v || !/^\d[\w.+-]*$/.test(v) || p.runtimeArguments.some((a) => a.isRequired)) return
    if (
      kind === 'npm' &&
      /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(v) &&
      /^(?:@[\w.-]+\/)?[a-zA-Z0-9][\w.-]*$/.test(id) &&
      (!base || /^https:\/\/registry\.npmjs\.org\/?$/.test(base))
    ) {
      command = 'npx'
      args.push('-y', id + '@' + v)
    } else if (
      kind === 'pypi' &&
      /^[a-zA-Z0-9][\w.-]*$/.test(id) &&
      (!base || /^https:\/\/pypi\.org(?:\/simple)?\/?$/.test(base))
    ) {
      command = 'uvx'
      args.push('--from', id + '==' + v, id)
    } else return
  }
  appendArgs(args, p.packageArguments, notes)
  return {
    label: kind === 'oci' ? 'Docker' : kind === 'npm' ? 'npm' : 'PyPI',
    config: { type: 'stdio', command, args, ...(Object.keys(env).length ? { env } : {}) },
    notes,
  }
}

export function registryPage(data: unknown): McpSearch {
  const parsed = z
    .object({
      servers: z.array(z.unknown()).max(100),
      metadata: z.object({ nextCursor: text.optional() }).optional(),
    })
    .safeParse(data)
  if (!parsed.success) throw Error('服务目录格式有变化，请稍后重试。')
  const servers: McpSearch['servers'] = []
  for (const entry of parsed.data.servers) {
    const result = recordSchema.safeParse(entry)
    if (!result.success) continue
    const { server: s, _meta } = result.data
    const meta = _meta['io.modelcontextprotocol.registry/official']
    if (meta.status !== 'active' || meta.isLatest === false) continue
    const templates: McpTemplate[] = []
    for (const obj of s.remotes) {
      const r = remote.safeParse(obj)
      const t = r.success && remoteTemplate(r.data)
      if (t) templates.push(t)
    }
    for (const obj of s.packages) {
      const p = pkg.safeParse(obj)
      const t = p.success && packageTemplate(p.data)
      if (t) templates.push(t)
    }
    const website = URL.parse(s.repository?.url ?? '')
    const repository =
      website?.protocol === 'https:' && !website.username && !website.password ? website.href : undefined
    const suggestedName =
      (s.name.split('/').pop() || 'mcp')
        .replace(/[^\w-]+/g, '-')
        .replace(/^-+/, '')
        .slice(0, 64) || 'mcp'
    servers.push({
      name: s.name,
      description: s.description,
      version: s.version,
      repository,
      suggestedName,
      templates,
    })
  }
  return { servers, cursor: parsed.data.metadata?.nextCursor }
}

const cache = new Map<string, { until: number; task: Promise<McpSearch> }>()
let retryAt = 0
export async function searchRegistry(query: string, cursor?: string) {
  const params = new URLSearchParams({ version: 'latest', limit: '20' })
  if (query) params.set('search', query)
  if (cursor) params.set('cursor', cursor)
  const key = params.toString()
  const cached = cache.get(key)
  if (cached && cached.until > Date.now()) return cached.task
  if (retryAt > Date.now()) throw Error('目录访问频繁，请稍后重试。')
  const task = (async () => {
    const response = await fetch('https://registry.modelcontextprotocol.io/v0.1/servers?' + key, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status === 429) retryAt = Date.now() + 30_000
    if (!response.ok) throw Error('目录暂时不可用。')
    return registryPage(await response.json())
  })()
  cache.delete(key)
  if (cache.size >= 32) cache.delete(cache.keys().next().value!)
  cache.set(key, { until: Date.now() + 120_000, task })
  try {
    return await task
  } catch {
    cache.delete(key)
    throw Error('暂时无法访问 MCP 目录，请稍后重试或手动添加。')
  }
}
