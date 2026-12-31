import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual, promisify } from 'node:util'
import type { Express } from 'express'
import { z } from 'zod'
import { mcpScopes, type McpConfig, type McpPreview, type McpScope } from '../shared/mcp.ts'
import {
  invalid,
  isMap,
  masked,
  parseConfig,
  preflight,
  records,
  validName,
  type McpRecord,
} from './mcpConfig.ts'
import { searchRegistry } from './mcpRegistry.ts'
import { resolveWorkspace } from './workspace.ts'

const project = z.string().min(1).max(128)
const previewBody = z.object({
  project,
  name: z.string().max(128).optional(),
  scope: z.enum(mcpScopes),
  config: z.unknown().optional(),
  revision: z.string().min(1).optional(),
  remove: z.boolean().optional(),
})
export type PreviewInput = z.infer<typeof previewBody>
type Plan = {
  cwd: string
  preview: McpPreview
  prior?: McpConfig
  changes: Map<string, McpConfig>
  revisions: string[]
}
const snapshot = (rows: McpRecord[], changes: Map<string, McpConfig>) =>
  rows
    .filter((r) => changes.has(r.entry.name))
    .map((r) => r.entry.revision)
    .sort()

export async function previewMcp(cwd: string, body: PreviewInput): Promise<Plan> {
  const { scope, revision, name } = body
  const rows = await records(cwd)
  const action = body.remove ? 'remove' : revision ? 'edit' : 'add'
  const current = rows.find((r) => r.entry.scope === scope && r.entry.name === name)
  const changes = new Map<string, McpConfig>()
  let prior: McpConfig | undefined
  if (action !== 'add') {
    if (!current || !revision || current.entry.revision !== revision) invalid('配置已更新，请刷新后重试。', 409)
    if (current.entry.readOnly) invalid('该配置包含高级选项，请在 Claude Code 中管理。')
    prior = current.raw as McpConfig
  }
  let data = body.config
  if (action === 'remove') data = prior
  else if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      invalid('请检查 MCP JSON 格式。')
    }
  }
  if (!isMap(data) || JSON.stringify(data).length > 128 * 1024)
    invalid('请提供有效的 MCP 配置，大小不超过 128 KB。')
  const items = data.mcpServers
  if (items !== undefined && (!isMap(items) || Object.keys(data).length !== 1))
    invalid('请提供仅包含 mcpServers 对象的配置。')
  const configs: [string, unknown][] = isMap(items) ? Object.entries(items) : [[name ?? '', data]]
  if (!configs.length || configs.length > 10) invalid('一次可添加 1 至 10 个 MCP 服务。')
  if (prior && (configs.length !== 1 || configs[0][0] !== name)) invalid('编辑时不能更改服务名称或范围。')
  const preview: McpPreview = { token: randomUUID(), scope, action, servers: [] }
  for (const [id, raw] of configs) {
    if (!validName(id)) invalid('请填写由字母、数字、下划线或连字符组成的服务名称，不要以连字符开头。')
    const matches = rows.filter((r) => r.entry.name === id)
    if (!prior && matches.some((r) => r.entry.scope === scope))
      invalid('该范围已存在 ' + id + '，请更换名称或编辑原配置。', 409)
    const config = action === 'remove' ? prior! : parseConfig(raw, scope, prior)
    if (action === 'edit' && isDeepStrictEqual(config, prior)) invalid('配置没有变化。')
    const warnings = action === 'remove' ? [] : await preflight(cwd, scope, config)
    if (prior && 'url' in prior)
      warnings.push(
        action === 'edit'
          ? 'Claude Code 将重新添加此服务，已保存的 OAuth 登录授权可能需要重新完成。'
          : 'Claude Code 将删除本机的 OAuth 登录信息。远程授权如需撤销，请前往服务商设置。',
      )
    if (matches.some((r) => r.entry.scope !== scope)) {
      const shadowed = matches.some((r) => mcpScopes.indexOf(r.entry.scope) < mcpScopes.indexOf(scope))
      warnings.push(
        shadowed
          ? '另一个范围的同名服务优先级更高，此项不会生效。'
          : action === 'remove'
            ? '移除后将启用其他范围的同名配置。'
            : '此项会覆盖其他范围的同名服务。',
      )
    }
    preview.servers.push({ name: id, config: masked(config), warnings })
    changes.set(id, config)
  }
  return { cwd, preview, changes, prior, revisions: snapshot(rows, changes) }
}

// Neither command-line arguments nor errors should contain serialized credentials.
// OAuth uses the native callback in the host's browser and the CLI credential store.
export function runMcpCli(
  cli: string,
  cwd: string,
  args: string[],
  config?: McpConfig,
  signal?: AbortSignal,
): Promise<void> {
  const login = args[0] === 'login'
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    delete env.CLAUDECODE
    delete env.MCP_CLIENT_SECRET
    const child = spawn(cli, ['mcp', ...args], {
      cwd,
      env,
      stdio: ['pipe', 'ignore', 'ignore'],
      shell: false,
      windowsHide: true,
      timeout: login ? 120000 : 20000,
      signal,
    })
    const fail = () =>
      reject(
        Object.assign(
          Error(
            login
              ? '授权未完成，请确认浏览器登录状态，或在 Claude Code 中运行 /mcp。'
              : 'Claude Code 操作失败。请检查配置、组织策略和 CLI 版本（添加配置需要 2.1.327 或更高版本）。',
          ),
          { status: 502 },
        ),
      )
    child.once('error', fail)
    child.once('close', (code) => (code === 0 ? resolve() : fail()))
    child.stdin.on('error', () => {
      /* CLI exit code is authoritative */
    })
    child.stdin.end(config ? JSON.stringify(config) : undefined)
  })
}

async function lookup(cwd: string, scope: McpScope, name: string) {
  return (await records(cwd)).find((v) => v.entry.scope === scope && v.entry.name === name)?.raw
}

export async function applyMcp(plan: Plan, cli: string) {
  const {
    changes,
    prior,
    preview: { scope, action },
    cwd,
  } = plan
  // A native edit is remove + add. Check support for the stdin form before
  // touching the original: an old CLI couldn't add back the original either.
  if (action === 'edit') {
    const help = await promisify(execFile)(cli, ['mcp', 'add-json', '--help'], {
      cwd,
      timeout: 5000,
      maxBuffer: 32768,
    }).catch(() => undefined)
    if (!help || !/stdin|standard input/i.test(help.stdout))
      invalid('编辑需要支持标准输入的 Claude Code CLI，请升级到 2.1.327 或更高版本后重试。')
  }
  if (!isDeepStrictEqual(snapshot(await records(cwd), changes), plan.revisions))
    invalid('预览后配置已变化，请刷新后重新确认。', 409)
  const add = (name: string, config: McpConfig) =>
    runMcpCli(cli, cwd, ['add-json', name, '-', '--scope', scope], config)
  const remove = (name: string) => runMcpCli(cli, cwd, ['remove', name, '--scope', scope])
  const undo: Array<() => Promise<void>> = []
  try {
    for (const [name, config] of changes) {
      if (!isDeepStrictEqual(await lookup(cwd, scope, name), prior))
        invalid('目标配置已变化，请刷新后重试。', 409)
      if (prior) {
        await remove(name)
        undo.push(async () => {
          if ((await lookup(cwd, scope, name)) !== undefined) throw Error()
          await add(name, prior)
        })
      }
      if (action !== 'remove') {
        await add(name, config)
        undo.push(async () => {
          if (!isDeepStrictEqual(await lookup(cwd, scope, name), config)) throw Error()
          await remove(name)
        })
      }
      if (!isDeepStrictEqual(await lookup(cwd, scope, name), action === 'remove' ? undefined : config))
        invalid('Claude Code 未按预览写入配置，请检查 CLI。', 409)
    }
  } catch (error) {
    // Compensate only our own successful writes. Never replace the whole
    // .claude.json, which is also updated by other Claude processes.
    let failed = false
    for (const restore of undo.reverse())
      await restore().catch(() => {
        failed = true
      })
    if (failed) invalid('操作未完成，部分配置未能恢复，请在 Claude Code 中核对。', 409)
    throw error
  }
}

export function registerMcp(
  app: Express,
  changed: (cwd: string, global: boolean) => void,
  cli: () => string | undefined,
) {
  const plans = new Map<string, Plan>()
  let busy = false
  const executable = () => cli() || invalid('未找到 Claude Code CLI，请先安装或设置 CLAUDE_CODE_PATH。', 503)
  const workspace = (v: unknown) => resolveWorkspace(project.safeParse(v).data || invalid('请先选择项目。'))
  app.post('/api/mcp/list', async (req, res) => {
    const cwd = await workspace(req.body?.project)
    res.json({ servers: (await records(cwd)).map((r) => r.entry) })
  })
  app.post('/api/mcp/search', async (req, res) => {
    await workspace(req.body?.project)
    const result = z
      .object({ query: z.string().trim().max(128), cursor: z.string().max(2048).optional() })
      .safeParse(req.body)
    if (!result.success) invalid('搜索词过长，请精简后重试。')
    res.json(await searchRegistry(result.data.query, result.data.cursor))
  })
  app.post('/api/mcp/preview', async (req, res) => {
    const result = previewBody.safeParse(req.body)
    if (!result.success) invalid('请检查服务名称和配置范围。')
    const cwd = await workspace(result.data.project)
    const plan = await previewMcp(cwd, result.data)
    const token = plan.preview.token
    if (plans.size >= 24) plans.delete(plans.keys().next().value!)
    plans.set(token, plan)
    setTimeout(() => plans.delete(token), 5 * 60 * 1000).unref()
    res.json(plan.preview)
  })
  app.post('/api/mcp/apply', async (req, res) => {
    const cwd = await workspace(req.body?.project)
    const token = req.body?.token
    const plan = plans.get(token)
    if (!plan || plan.cwd !== cwd) invalid('预览已过期或项目不匹配，请重新预览。', 409)
    if (busy) invalid('另一项 MCP 配置正在保存，请稍后重试。', 409)
    const path = executable()
    busy = true
    plans.delete(token)
    try {
      await applyMcp(plan, path)
    } finally {
      busy = false
      // Local entries are shared by subdirectories/worktrees of the repository.
      changed(cwd, plan.preview.scope !== 'project')
    }
    res.json({ ok: true })
  })
  app.post('/api/mcp/login', async (req, res) => {
    const cwd = await workspace(req.body?.project)
    const name = req.body.name
    if (typeof name !== 'string' || !/^(?!-)[\w .:-]{1,160}$/.test(name)) invalid('请检查服务名称。')
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    await runMcpCli(executable(), cwd, ['login', name], undefined, abort.signal)
    changed(cwd, true)
    res.json({ ok: true })
  })
}
