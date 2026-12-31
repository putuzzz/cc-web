import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'
import type { Express } from 'express'
import { z } from 'zod'
import type { PluginItem, PluginMarket, PluginPreview, PluginApplyResult } from '../shared/plugins.ts'
import { resolveWorkspace } from './workspace.ts'

const project = z.string().min(1).max(100)
const listBody = z.object({
  project,
  discover: z.boolean().default(false),
  query: z.string().trim().max(200).default(''),
  market: z.string().max(200).default(''),
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).max(100000).default(0),
  refresh: z.boolean().default(false),
})
const pluginScope = z.enum(['local', 'project', 'user'])
const previewBody = z.object({
  project,
  id: z
    .string()
    .max(400)
    .regex(/^[\w][\w.+-]*@[\w][\w.+-]*$/),
  scope: pluginScope,
  action: z.enum(['install', 'uninstall', 'disable', 'enable', 'update']),
  revision: z.string().length(64),
})
const applyBody = z.object({ project, token: z.string().uuid() }).strict()

function fail(message: string, status = 422): never {
  throw Object.assign(Error(message), { status })
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  return result.success ? result.data : fail('请检查插件与作用范围')
}

type RecordData = Record<string, unknown>
function record(value: unknown): RecordData {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordData) : {}
}
function str(value: unknown) {
  return typeof value === 'string' ? value : undefined
}
function safeSource(value: unknown): string | undefined {
  const entry = record(value)
  const location = str(value) || str(entry.url) || str(entry.repo) || str(entry.package) || str(entry.path)
  if (!location) return entry.source === 'command' ? '由本机命令提供' : str(entry.source)
  // Never expose URL credentials, query strings, headers, environment or helper commands.
  let path = location.split(/[?#]/)[0]
  if (path.includes('://')) {
    try {
      const url = new URL(path)
      path = url.protocol + '//' + url.host + url.pathname
    } catch {
      return undefined
    }
  }
  const ref = str(entry.sha) || str(entry.ref)
  return [path, entry.url && str(entry.path), ref].filter(Boolean).join(' · ').slice(0, 600)
}

function run(binary: string, cwd: string, args: string[]) {
  return new Promise<{ stdout: string; ok: boolean }>((resolve, reject) => {
    const child = execFile(
      binary,
      ['plugin', ...args],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: args.includes('--available') ? 45000 : 90000,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err && typeof err.code !== 'number') {
          reject(
            Object.assign(
              Error(
                err.killed
                  ? 'Claude Code 响应超时，请刷新后核对插件状态'
                  : '无法调用 Claude Code，请检查本机 CLI',
              ),
              { status: 502 },
            ),
          )
        } else resolve({ stdout, ok: !err })
      },
    )
    child.stdin?.end()
  })
}

function readJSON(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return fail('无法识别 Claude Code 返回的插件信息，请检查 CLI 版本', 502)
  }
}

type Catalog = { installed: PluginItem[]; available: PluginItem[]; markets: PluginMarket[] }

async function catalog(binary: string, cwd: string, discover: boolean): Promise<Catalog> {
  const [plugins, markets] = await Promise.all([
    run(binary, cwd, ['list', '--json', ...(discover ? ['--available'] : [])]),
    run(binary, cwd, ['marketplace', 'list', '--json']),
  ])
  if (!plugins.ok) fail('无法读取插件，请检查 Claude Code 版本与市场配置', 502)
  const raw = readJSON(plugins.stdout)
  const installed = Array.isArray(raw) ? raw : record(raw).installed
  const available = discover ? record(raw).available : []
  if (!Array.isArray(installed) || !Array.isArray(available))
    fail('当前 CLI 不支持插件目录，请更新 Claude Code', 502)
  const sources = markets.ok ? readJSON(markets.stdout) : []
  const known = new Map<string, PluginMarket>()
  if (Array.isArray(sources))
    for (const value of sources) {
      const item = record(value)
      const name = str(item.name)
      if (name) known.set(name, { name, source: safeSource(item) })
    }
  const result: Catalog = { installed: [], available: [], markets: [] }
  for (const [items, isInstalled] of [
    [installed, true],
    [available, false],
  ] as const) {
    for (const value of items) {
      const item = record(value)
      const id = str(isInstalled ? item.id : item.pluginId)
      if (!id || !id.includes('@')) continue
      // CLI reports installations from other projects as well as available entries.
      const path = str(item.projectPath)
      if (isInstalled && path && path !== cwd && (await realpath(path).catch(() => '')) !== cwd) continue
      const [name, market] = id.split('@')
      const source = safeSource(item.source) || known.get(market)?.source
      const scope = pluginScope.safeParse(item.scope)
      const version = str(item.folderVersion) || str(item.version)
      const builtin = market === 'builtin' || market === 'skills-dir'
      // Popularity may change during review. Only the install target and its
      // provenance, not the marketplace's download counter, bind the preview.
      const code = createHash('sha256')
        .update(JSON.stringify([{ ...item, installCount: undefined }, known.get(market)?.source]))
        .digest('hex')
      const entry: PluginItem = {
        id,
        name: str(item.displayName) || name,
        namespace: str(item.mcpServerNamespace),
        market,
        source,
        version: version === 'unknown' ? undefined : version,
        description: (str(item.description) || str(item.summary))?.slice(0, 1000),
        mcpServers: Object.keys(record(item.mcpServers)),
        enabled: isInstalled ? item.enabled === true : undefined,
        scope: !isInstalled ? undefined : scope.success ? scope.data : 'managed',
        readonly: builtin || (isInstalled && (!scope.success || !!item.requiredByOrganization)),
        issues: Array.isArray(item.errors) ? item.errors.length : undefined,
        revision: code,
      }
      if (!builtin && !known.has(market)) known.set(market, { name: market })
      if (isInstalled) result.installed.push(entry)
      else result.available.push(entry)
    }
  }
  result.markets = [...known.values()]
  return result
}

// The CLI has no JSON option for details. Keep only the inventory, never permissions,
// command output or arbitrary diagnostics. The listing's server names remain a fallback.
export function pluginInventory(stdout: string) {
  const section = stripVTControlCharacters(stdout)
    .split(/^Component inventory\s*$/m)[1]
    ?.split(/\n\s*\n/)[0]
  const inventory: PluginPreview['inventory'] = []
  const labels: Record<string, string> = {
    Skills: '技能',
    Agents: '智能体',
    Hooks: '钩子',
    'MCP servers': 'MCP 服务',
    'LSP servers': '语言服务',
    Commands: '命令',
  }
  for (const line of section?.split('\n') || []) {
    const match = /^\s+(Skills|Agents|Hooks|MCP servers|LSP servers|Commands) \((\d+)\)\s*(.*)$/.exec(line)
    if (match && Number(match[2]))
      inventory.push({
        label: labels[match[1]],
        names: match[1] === 'Hooks' || !match[3] ? match[2] + ' 项' : match[3].slice(0, 1000),
      })
  }
  return inventory
}

type Request = z.output<typeof previewBody>
type Pending = {
  cwd: string
  binary: string
  data: Request
  preview: PluginPreview
  digest?: string
  expires: number
}
function current(cat: Catalog, data: Request) {
  const rows = data.action === 'install' ? cat.available : cat.installed
  const item = rows.find((p) => p.id === data.id && (!p.scope || p.scope === data.scope))
  if (!item || item.revision !== data.revision) fail('插件来源或配置已变化，请刷新并重新选择', 409)
  if (item.readonly) fail('此插件由 Claude Code 或组织管理', 403)
  return item
}

export function registerPlugins(
  app: Express,
  changed: (cwd: string, global: boolean) => void,
  cli: () => string | undefined,
  workspace = resolveWorkspace,
) {
  const plans = new Map<string, Pending>()
  let pending = false
  let cache: { cwd: string; binary: string; expires: number; task: Promise<Catalog> } | undefined
  function executable() {
    return cli() || fail('未找到 Claude Code，请检查本机 CLI 安装路径', 503)
  }
  function read(binary: string, cwd: string, discover: boolean, refresh = false) {
    if (!refresh && cache && cache.cwd === cwd && cache.binary === binary && cache.expires > Date.now())
      return cache.task
    const task = catalog(binary, cwd, discover)
    if (discover) {
      cache = { cwd, binary, task, expires: Date.now() + 60000 }
      task.catch(() => {
        if (cache?.task === task) cache = undefined
      })
    } else if (refresh) cache = undefined
    return task
  }

  function save(plan: Pending) {
    for (const [token, item] of plans) if (item.expires < Date.now() || plans.size >= 64) plans.delete(token)
    plans.set(plan.preview.token, plan)
    return plan.preview
  }

  app.post('/api/plugins/list', async (req, res) => {
    const data = parse(listBody, req.body)
    const cwd = await workspace(data.project)
    const { installed, available, markets } = await read(executable(), cwd, data.discover, data.refresh)
    const query = data.query.toLowerCase()
    const found = data.discover
      ? available.filter(
          (p) =>
            (!data.market || p.market === data.market) &&
            (!query || [p.name, p.id, p.description, p.source].join(' ').toLowerCase().includes(query)),
        )
      : []
    res.json({
      installed,
      markets,
      available: found.slice(data.offset, data.offset + data.limit),
      total: found.length,
    })
  })

  app.post('/api/plugins/preview', async (req, res) => {
    const data = parse(previewBody, req.body)
    const cwd = await workspace(data.project)
    const binary = executable()
    const item = current(await read(binary, cwd, data.action === 'install'), data)
    const inventory = item.scope ? pluginInventory((await run(binary, cwd, ['details', item.id])).stdout) : []
    const preview = { item, inventory, token: randomUUID() }
    res.json(save({ cwd, binary, data, preview, expires: Date.now() + 180000 }))
  })

  app.post('/api/plugins/apply', async (req, res) => {
    const { project, token } = parse(applyBody, req.body)
    const cwd = await workspace(project)
    const plan = plans.get(token)
    if (!plan || plan.expires < Date.now() || cwd !== plan.cwd || executable() !== plan.binary)
      fail('确认已过期，请重新查看插件', 409)
    if (pending) fail('另一个插件正在变更，请稍后重试', 409)
    plans.delete(token)
    pending = true
    try {
      const { data, binary } = plan
      const { id, scope, action } = data
      current(await read(binary, cwd, action === 'install', true), data)
      const args = [action, id, '--scope', scope, '--json']
      if (action === 'uninstall') args.push('--keep-data')
      if (plan.digest) args.push('--accept-command', plan.digest)
      const response = await run(binary, cwd, args)
      const result = record(readJSON(response.stdout.trim().split('\n').at(-1) || '{}'))
      const shown = record(result.shownCommand)
      const command = str(shown.command)
      const digest = str(shown.sha256)
      if (
        !response.ok &&
        (action === 'install' || action === 'update') &&
        shown.pluginId === id &&
        command &&
        digest &&
        /^[a-f0-9]{64}$/.test(digest)
      ) {
        // Only a complete, reviewable command can be authorized. The CLI binds this
        // digest to the exact plugin and marketplace revision; never use --yes.
        if (
          !/^[ -~]{1,1500}$/.test(command) ||
          /token|secret|password|authorization|api[-_]?key|:\/\/[^/ ]+@/i.test(command)
        )
          fail('命令可能包含凭证或无法完整展示，请在本机 Claude Code 的 /plugin 中确认')
        const preview = save({
          ...plan,
          digest,
          expires: Date.now() + 180000,
          preview: { ...plan.preview, command, token: randomUUID() },
        })
        return void res.json({ applied: false, preview } satisfies PluginApplyResult)
      }
      if (!(response.ok && result.outcome === 'ok') && !result.alreadyInGoalState) {
        if (result.commandFailed) fail('插件安装命令执行失败，请在本机 Claude Code 里检查依赖')
        fail('插件操作未完成，请确认版本、依赖和权限，或在 Claude Code 中打开 /plugin 查看原因')
      }
      const unchanged = result.alreadyInGoalState === true || result.updateOutcome === 'up_to_date'
      if (!unchanged) changed(cwd, scope === 'user')
      res.json({ applied: true, unchanged } satisfies PluginApplyResult)
    } finally {
      cache = undefined
      pending = false
    }
  })
}
