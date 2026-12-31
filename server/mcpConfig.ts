import { createHmac, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { mcpMask, mcpScopes, type McpConfig, type McpEntry, type McpScope } from '../shared/mcp.ts'

export function invalid(message: string, status = 422): never {
  throw Object.assign(Error(message), { status })
}
const key = randomBytes(32)
export const revision = (data: unknown) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex')
export const isMap = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const safeKey = (v: string) => !['__proto__', 'prototype', 'constructor'].includes(v)
export const validName = (v: string) => /^(?!-)[a-zA-Z0-9_-]{1,128}$/.test(v) && safeKey(v)
const field = z
  .string()
  .max(8192)
  .regex(/^[^\x00-\x1f\x7f]*$/)
const mapOf = (pattern: RegExp) => z.record(z.string().regex(pattern).refine(safeKey), field).optional()
const stdio = z.strictObject({
  type: z.literal('stdio').optional(),
  command: field.min(1),
  args: z.array(field).max(256).optional(),
  env: mapOf(/^[a-zA-Z_]\w{0,127}$/),
})
const remote = z.strictObject({
  type: z.enum(['http', 'sse', 'ws']),
  url: field.min(1),
  headers: mapOf(/^[a-zA-Z0-9_-]{1,128}$/),
  oauth: z
    .strictObject({ clientId: field.min(1), callbackPort: z.number().int().min(1).max(65535).optional() })
    .optional(),
})
const spec = z.union([stdio, remote])
const envRef = /^(?:(?:Bearer|Basic) )?\$\{[a-zA-Z_]\w*\}$/i
function publicValue(key: string, value: string) {
  return (
    !value ||
    envRef.test(value) ||
    (/_PORT$/.test(key) && /^\d{1,5}$/.test(value)) ||
    (/^(?:Accept|Content-Type)$/i.test(key) && /^(?:application\/json|text\/event-stream)$/.test(value))
  )
}
const secretFlag =
  /(?:api[_-]?key|secret|token|auth(?:orization)?|password|passphrase|cookie|credentials?|private[_-]?key)/i
const secretValue =
  /(?:\bBearer\s+(?!\$\{)|\b(?:sk-|ghp_|github_pat_|xox[baprs]-|eyJ)[a-zA-Z0-9_.-]{8,}|:\/\/[^/\s]+@|\$\{[^}]+:-|[?&][^=]+=[^&]+|(?:token|secret|api[_-]?key|password|authorization)\s*[=:](?!\$\{))/i
function privateUrl(value: string) {
  const url = URL.parse(value)
  return !url || !!url.username || !!url.password || /[?#]/.test(value) || secretValue.test(value)
}

// Only projected form fields leave this module. Return markers instead of
// credential values, even for unrecognized provider-specific header names.
function maskMap(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, publicValue(k, v) ? v : mcpMask]))
}
export function masked(config: McpConfig): McpConfig {
  if ('url' in config) {
    return {
      ...config,
      url: privateUrl(config.url) ? mcpMask : config.url,
      ...(config.headers && { headers: maskMap(config.headers) }),
    }
  }
  const args = config.args?.map((a, i, all) => {
    const prev = all[i - 1] ?? ''
    return !envRef.test(a) &&
      (secretValue.test(a) || (prev.startsWith('-') && secretFlag.test(prev)) || /^[a-zA-Z0-9_-]{48,}$/.test(a))
      ? mcpMask
      : a
  })
  return {
    ...config,
    command: secretValue.test(config.command) ? mcpMask : config.command,
    ...(args && { args }),
    ...(config.env && { env: maskMap(config.env) }),
  }
}

function mergeMap(
  values: Record<string, string>,
  old: Record<string, string> | undefined,
  sameTarget: boolean,
) {
  for (const [k, v] of Object.entries(values)) {
    if (v !== mcpMask) continue
    if (!sameTarget || !old || !Object.hasOwn(old, k)) invalid('目标或凭证名称已更改，请重新输入凭证。')
    values[k] = old[k]
  }
}

function checkUrl(config: Extract<McpConfig, { url: string }>) {
  const url = URL.parse(config.url)
  if (
    !url ||
    !/^(?:https?|wss?):\/\/[^/]/i.test(config.url) ||
    /[\\\s]/.test(config.url) ||
    privateUrl(config.url)
  )
    invalid('请填写不含用户名、密码、查询参数或令牌的服务地址。凭证请填写在请求头。')
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  const webSocket = config.type === 'ws'
  if (
    url.protocol !== (webSocket ? 'wss:' : 'https:') &&
    !(local && url.protocol === (webSocket ? 'ws:' : 'http:'))
  )
    invalid(webSocket ? '远程 WebSocket 请使用 wss:// 地址。' : '远程 MCP 请使用 HTTPS，本机服务可用 HTTP。')
}

// A masked secret can only survive an edit of its own server and destination.
// Never allow an old API key to be forwarded to a different endpoint.
export function parseConfig(input: unknown, scope: McpScope, old?: McpConfig): McpConfig {
  if (isMap(input) && !input.type && typeof input.url === 'string') input = { ...input, type: 'http' }
  const result = spec.safeParse(input)
  if (!result.success)
    invalid(
      '配置无效。远程服务需要 type、url，本地服务需要 command，args 应为字符串数组。请检查是否包含不支持的字段。',
    )
  const config = result.data
  if ('url' in config) {
    checkUrl(config)
    const names = Object.keys(config.headers ?? {}).map((k) => k.toLowerCase())
    if (new Set(names).size !== names.length) invalid('有重复的请求头，请保留一条。')
    const before = old && 'url' in old ? old : undefined
    if (config.headers)
      mergeMap(config.headers, before?.headers, before?.url === config.url && before.type === config.type)
  } else {
    if (!config.command.trim() || config.command.startsWith('-') || secretValue.test(config.command))
      invalid('请填写可执行文件名或完整路径，将参数单独填写。')
    const view = masked(config)
    if ('args' in view && view.args?.includes(mcpMask))
      invalid('命令参数可能含有凭证。请改用环境变量传递密钥。')
    const before = old && 'command' in old ? old : undefined
    if (config.env)
      mergeMap(
        config.env,
        before?.env,
        before?.command === config.command &&
          JSON.stringify(before.args ?? []) === JSON.stringify(config.args ?? []),
      )
  }
  if (JSON.stringify(config).includes(mcpMask)) invalid('请重新填写被隐藏的配置字段。')
  const values = 'url' in config ? config.headers : config.env
  if (scope === 'project' && Object.entries(values ?? {}).some(([k, v]) => !publicValue(k, v)))
    invalid('团队配置会随仓库共享。请在环境变量或请求头中用 ${VARIABLE} 引用凭证，或选择仅自己可用。')
  return config
}

async function regularFile(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink > 1 || info.size > limit) invalid('文件过大或为链接，请在本机检查。')
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}
async function jsonFile(path: string): Promise<Record<string, unknown>> {
  try {
    const data: unknown = JSON.parse(await regularFile(path, 16 * 1024 * 1024))
    if (!isMap(data)) throw Error()
    return data
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    invalid('无法安全读取 Claude Code 配置，请检查 .claude.json 和 .mcp.json 的格式、链接及权限。')
  }
}

// Claude Code stores local entries under the repository root, even when
// launched from a subdirectory. A worktree points at its main .git directory.
async function projectKey(cwd: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const git = join(dir, '.git')
    const info = await lstat(git).catch(() => null)
    if (info?.isDirectory()) return dir
    if (info?.isFile() && info.size < 4096) {
      const target = (await regularFile(git, 4096)).trim().match(/^gitdir: (.*)$/)?.[1]
      if (target) {
        const root = resolve(dir, target)
        const main = resolve(root, '../../..')
        if (root === join(main, '.git', 'worktrees', basename(root))) {
          // The project's own .git file is not authority to edit another
          // project's local configuration. The worktree must point back too.
          const link = await regularFile(join(root, 'gitdir'), 4096).catch(() => '')
          if (resolve(root, link.trim()) !== git) invalid('工作树与 Git 根目录不匹配，请重新打开项目。')
          return main
        }
      }
      return dir
    }
    if (dir === dirname(dir)) return cwd
  }
}

export type McpRecord = { entry: McpEntry; raw: unknown }
export async function records(cwd: string): Promise<McpRecord[]> {
  const base = process.env.CLAUDE_CONFIG_DIR || homedir()
  const [user, project, root] = await Promise.all([
    jsonFile(join(base, '.claude.json')),
    jsonFile(join(cwd, '.mcp.json')),
    projectKey(cwd),
  ])
  const local = isMap(user.projects) ? user.projects[root] : undefined
  const byScope = {
    local: isMap(local) ? local.mcpServers : undefined,
    project: project.mcpServers,
    user: user.mcpServers,
  }
  const rows: McpRecord[] = []
  const seen = new Set<string>()
  for (const scope of mcpScopes) {
    const servers = byScope[scope]
    if (servers === undefined) continue
    if (!isMap(servers)) invalid('配置中的 mcpServers 应为服务名称与配置的映射。')
    for (const [name, raw] of Object.entries(servers)) {
      const parsed = spec.safeParse(raw)
      const config = parsed.success ? masked(parsed.data) : { command: '高级配置' }
      const readOnly =
        !parsed.success ||
        !validName(name) ||
        ('command' in config && (config.command === mcpMask || !!config.args?.includes(mcpMask))) ||
        ('url' in config && config.url === mcpMask)
      rows.push({
        entry: {
          name,
          scope,
          config,
          readOnly,
          shadowed: seen.has(name),
          revision: revision([cwd, name, scope, raw]),
        },
        raw,
      })
      seen.add(name)
    }
  }
  return rows
}

async function canRun(command: string, cwd: string) {
  const paths = command.includes('/')
    ? [resolve(cwd, command)]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, command))
  for (const path of paths) {
    try {
      await access(path, constants.X_OK)
      if ((await stat(path)).isFile()) return true
    } catch {
      /* check the next PATH entry */
    }
  }
  return false
}

export async function preflight(cwd: string, scope: McpScope, config: McpConfig) {
  const warnings: string[] = []
  if ('command' in config) {
    if (!(await canRun(config.command, cwd)))
      warnings.push('未找到可执行文件 ' + config.command + '，请先安装或填写绝对路径。')
    if (['npx', 'uvx', 'docker'].includes(config.command))
      warnings.push('首次连接可能会下载并运行第三方软件，请核对发布来源、版本和权限。')
    if (config.args?.some((arg) => /@latest$|:latest$/.test(arg)))
      warnings.push('建议用具体版本替代 latest，避免下次启动时运行未经确认的新版本。')
  }
  const refs = [...new Set([...JSON.stringify(config).matchAll(/\$\{([a-zA-Z_]\w*)\}/g)].map((m) => m[1]))]
  if (refs.length) warnings.push('将使用环境变量 ' + refs.join('、') + '。请确认服务有权读取这些值。')
  const missing = refs.filter((key) => !process.env[key])
  if (missing.length)
    warnings.push('缺少环境变量 ' + missing.join('、') + '，请设置后重启本地应用，或修改占位符。')
  const fields = 'command' in config ? config.env : config.headers
  if (Object.entries(fields ?? {}).some(([k, v]) => !publicValue(k, v)))
    warnings.push('请求头或环境变量的值将保存在个人 Claude Code 配置中。建议使用环境变量引用密钥。')
  if (scope === 'project') warnings.push('将修改项目的 .mcp.json，配置可能随仓库共享。')
  return warnings
}
