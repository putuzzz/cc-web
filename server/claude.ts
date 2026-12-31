import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import { delimiter, isAbsolute, join, sep } from 'node:path'
import {
  archiveSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  renameSession,
  unarchiveSession,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type Query,
  type SDKUserMessage,
  type SDKSessionInfo,
} from '@anthropic-ai/claude-agent-sdk'
import type { Express, Response } from 'express'
import { z } from 'zod'
import type {
  FileChange,
  Capabilities,
  ContextUsage,
  Decision,
  RunEvent,
  RunRequest,
  SessionOptions,
  SessionSummary,
} from '../shared/claude'
import { RunStream } from './runStream.ts'
import { registerNativeSettings } from './nativeSettings.ts'
import { claudePreferencesSchema, preferenceOptions } from './claudePreferences.ts'
import { ClaudeSession, IdleSession, sessionConfig } from './claudeSession.ts'
import { createProviderStore } from './providers.ts'
import { providerGateway, registerProviderTests } from './providerGateway.ts'
import type { Provider } from '../shared/providers'
import type { GitSummary } from '../shared/files'
import { historyMessages, mcpInfo, streamMessages } from './claudeMessages.ts'
import { registerSkills } from './skills.ts'
import { registerMcp } from './mcp.ts'
import { registerPlugins } from './plugins.ts'

const project = z.string().min(1).max(4096)
const id = z.uuid()
const name = z
  .string()
  .min(1)
  .max(512)
  .regex(/^(?!-)[^\x00-\x1f]+$/)
const image = z
  .string()
  .max(7_000_000)
  .regex(/^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
const sessionSchema = z
  .object({
    project,
    model: name.optional(),
    providerId: id.optional(),
    providerRevision: id.optional(),
    agent: name.optional(),
    inheritMode: z.boolean().optional(),
    mode: z.enum(['default', 'plan', 'acceptEdits', 'auto', 'dontAsk']).optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    thinking: z.boolean().optional(),
    claude: claudePreferencesSchema.optional(),
  })
  .refine((r) => (r.providerId ? !!r.model && !!r.providerRevision : !r.providerRevision))
const prepareSchema = sessionSchema.strict().refine((r) => r.claude?.instructions === undefined)
const runSchema = sessionSchema
  .safeExtend({
    resumable: z.boolean().optional(),
    runId: id,
    prompt: z.string().max(2_000_000),
    images: z.array(image).max(20).optional(),
    sessionId: id.optional(),
    fork: z.boolean().optional(),
    resumeSessionAt: id.optional(),
  })
  .refine(
    (r) => (r.prompt.trim() || r.images?.length) && (!r.fork || r.sessionId) && (!r.resumeSessionAt || r.fork),
  )
const answerSchema = z.object({
  runId: id,
  requestId: id,
  allow: z.boolean(),
  skip: z.boolean().optional(),
  message: z.string().max(100_000).optional(),
  answers: z.record(z.string(), z.string().max(100_000)).optional(),
})
const patchSchema = z
  .object({
    project,
    title: z.string().trim().min(1).max(300).optional(),
    archived: z.boolean().optional(),
  })
  .refine((r) => r.title !== undefined || r.archived !== undefined)

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw Object.assign(Error('参数无效，请检查消息内容及附件。'), { status: 422 })
  return result.data
}

function findCli() {
  if (process.env.CLAUDE_CODE_PATH) return process.env.CLAUDE_CODE_PATH
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude')
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch {
      /* keep searching; undefined uses the SDK's bundled CLI */
    }
  }
}

function launchOptions(
  cwd: string,
  data: Partial<RunRequest> = {},
  providerEnv?: Record<string, string>,
): Options {
  // CLI settings can override shell variables. Scope both to this process.
  const env = { ...process.env, ...providerEnv }
  delete env.CLAUDECODE
  return {
    cwd,
    env,
    pathToClaudeCodeExecutable: findCli(),
    ...preferenceOptions(data.claude, providerEnv),
    settingSources: ['user', 'project', 'local'],
    includePartialMessages: true,
    enableFileCheckpointing: true,
    agent: data.agent,
    model: data.model === 'default' ? undefined : data.model,
    effort: data.effort,
    // Never turn a repository's default into an explicit CLI permission grant.
    permissionMode: data.inheritMode ? undefined : data.mode || 'default',
    resume: data.sessionId,
    forkSession: data.fork,
    resumeSessionAt: data.resumeSessionAt,
    thinking: data.thinking === undefined ? undefined : { type: data.thinking ? 'adaptive' : 'disabled' },
  }
}

function messageContent(request: RunRequest): SDKUserMessage['message']['content'] {
  if (!request.images?.length) return request.prompt
  const images = request.images.map((url) => {
    const media_type = url.slice(5, url.indexOf(';')) as 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
    return {
      type: 'image' as const,
      source: { type: 'base64' as const, media_type, data: url.slice(url.indexOf(',') + 1) },
    }
  })
  return request.prompt ? [...images, { type: 'text', text: request.prompt }] : images
}

const runtimeSchema = z.object({ project, name, action: z.enum(['enable', 'disable', 'reconnect']) }).strict()

async function discover(
  cwd: string,
  idle: IdleSession,
  waitForMcp = false,
  action?: z.infer<typeof runtimeSchema>,
): Promise<Capabilities> {
  const revision = idle.revision
  const controller = new AbortController()
  // Reuse the discovery handshake for a new default conversation. No input
  // is written until a validated /run matches this project and configuration.
  const config = await sessionConfig(cwd, {})
  const session = new ClaudeSession({ ...launchOptions(cwd), abortController: controller })
  const { client } = session
  let parked = false
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const init = await client.initializationResult()
    let mcp = await client.mcpServerStatus().catch(() => undefined)
    if (action) {
      const current = mcp?.find((server) => server.name === action.name)
      if (!current || revision !== idle.revision)
        throw Object.assign(Error('服务状态已变化，请刷新后重试。'), { status: 409 })
      if (
        ['enterprise', 'managed', 'sdk', 'claudeai', 'plugin'].includes(current.source || current.scope || '')
      )
        throw Object.assign(Error('请通过此服务的提供方管理。'), { status: 403 })
      try {
        if (action.action === 'reconnect') await client.reconnectMcpServer(action.name)
        else await client.toggleMcpServer(action.name, action.action === 'enable')
        mcp = await client.mcpServerStatus()
      } catch {
        throw Object.assign(Error('Claude Code 未能完成操作，请刷新服务状态或检查 CLI 版本。'), { status: 502 })
      }
    }
    // Initial discovery may return before local MCP processes have started.
    // An explicit inspection waits briefly for their handshakes to settle.
    const deadline = Date.now() + 4500
    while (
      waitForMcp &&
      mcp?.some((m) => m.status === 'pending') &&
      Date.now() < deadline &&
      !controller.signal.aborted
    ) {
      await new Promise((resolve) => setTimeout(resolve, 350))
      mcp = await client.mcpServerStatus().catch(() => mcp)
    }
    if (config && revision === idle.revision && !controller.signal.aborted && !idle.occupied) {
      idle.park(session, config)
      parked = true
    }
    return {
      version: init.claude_code_version || '',
      models: init.models,
      outputStyles: init.available_output_styles,
      commands: init.commands,
      agents: init.agents,
      mcp: mcpInfo(mcp ?? []),
      ...(!mcp && { mcpError: '无法读取 MCP 连接状态，请刷新重试。' }),
    }
  } finally {
    clearTimeout(timer)
    if (!parked) session.close()
  }
}

type ActiveRun = {
  cwd: string
  stream: RunStream
  changes?: () => FileChange[] | undefined
  controller: AbortController
  pending: Map<string, (answer: Decision | null) => void>
  sessionId?: string
}

function permissions(run: ActiveRun, send: (event: RunEvent) => void): CanUseTool {
  return (name, input, options) =>
    new Promise<PermissionResult>((resolve) => {
      const requestId = randomUUID()
      const signal = AbortSignal.any([run.controller.signal, options.signal])
      const cancel = () => finish(null)
      const finish = (answer: Decision | null) => {
        signal.removeEventListener('abort', cancel)
        const skipped =
          name === 'AskUserQuestion' &&
          (answer?.skip || (answer?.allow && !Object.keys(answer.answers ?? {}).length))
        if (run.pending.delete(requestId))
          send({
            type: 'permission_closed',
            requestId,
            toolId: options.toolUseID,
            outcome: !answer ? 'stopped' : skipped ? 'skipped' : !answer.allow ? 'denied' : undefined,
          })
        if (skipped) resolve({ behavior: 'deny', message: '用户跳过了这个问题。' })
        else if (!answer?.allow) {
          resolve({ behavior: 'deny', message: answer?.message?.trim() || '用户拒绝了本次操作。' })
        } else if (name === 'AskUserQuestion') {
          if (answer.answers && Object.keys(answer.answers).length) {
            resolve({ behavior: 'allow', updatedInput: { ...input, answers: answer.answers } })
          } else {
            resolve({ behavior: 'deny', message: '用户跳过了这个问题。' })
          }
        } else {
          // Never accept a replacement command from the browser on approval.
          resolve({ behavior: 'allow', updatedInput: input })
        }
      }
      if (signal.aborted) return cancel()
      signal.addEventListener('abort', cancel, { once: true })
      run.pending.set(requestId, finish)
      send({
        type: 'permission',
        name,
        input,
        requestId,
        toolId: options.toolUseID,
        reason: options.description || options.title || options.decisionReason,
      })
    })
}

// Older CLIs can ignore detail and issue token-count requests. Only use the
// local summary on verified versions. An unsupported control message, timeout
// or unexpected response falls back to the stream's last main-model usage.
export async function contextSummary(
  client: Pick<Query, 'getContextUsage'>,
  version: string,
): Promise<ContextUsage | undefined> {
  const [major, minor, patch] = version.split('.').map(Number)
  if (!(major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 352))))) return
  let timer: NodeJS.Timeout | undefined
  try {
    const response = await Promise.race([
      client.getContextUsage({ detail: 'summary' }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 350)
      }),
    ])
    if (
      response &&
      Number.isSafeInteger(response.rawMaxTokens) &&
      response.rawMaxTokens > 0 &&
      Number.isSafeInteger(response.totalTokens) &&
      response.totalTokens >= 0
    )
      return { used: response.totalTokens, limit: response.rawMaxTokens }
  } catch {
    // Optional diagnostics must never fail a completed turn.
  } finally {
    clearTimeout(timer)
  }
}

type Connection = Provider & { apiKey?: string }

async function launch(cwd: string, data: SessionOptions | RunRequest, provider?: Connection) {
  const gateway = provider ? await providerGateway(provider, data.model!) : undefined
  try {
    return new ClaudeSession(launchOptions(cwd, data, gateway?.env), gateway)
  } catch (e) {
    gateway?.close()
    throw e
  }
}

async function execute(
  cwd: string,
  data: RunRequest,
  run: ActiveRun,
  res: Response,
  idle: IdleSession,
  config?: string,
  info?: SDKSessionInfo,
  provider?: Connection,
) {
  const { controller } = run
  const revision = idle.revision
  const send = (event: RunEvent) => {
    if (event.type === 'init') run.sessionId = event.sessionId
    if (!controller.signal.aborted)
      run.stream.send(event.type === 'error' ? { ...event, changes: run.changes?.() } : event)
  }
  run.stream.attach(res)
  const session = idle.take(data.fork ? undefined : config, info) ?? (await launch(cwd, data, provider))
  if (controller.signal.aborted) return session.close()
  let parked = false
  let reusable = !data.prompt.trimStart().startsWith('/')
  controller.signal.addEventListener('abort', session.close, { once: true })
  try {
    const manualCompact = data.prompt.trim() === '/compact' && !data.images?.length
    const emitMessage = streamMessages(send, cwd, manualCompact)
    run.changes = emitMessage.changes
    session.submit(messageContent(data), permissions(run, send))
    for (;;) {
      const { value: message, done } = await session.next()
      if (controller.signal.aborted) return
      if (done) break
      if (message.type === 'system') {
        if (message.subtype === 'init') session.version = message.claude_code_version || ''
        if (
          message.subtype === 'task_started' ||
          (message.subtype === 'background_tasks_changed' && message.tasks.length > 0) ||
          ((message.subtype === 'status' || message.subtype === 'init') &&
            message.permissionMode &&
            message.permissionMode !== (data.mode || 'default'))
        )
          reusable = false
      }
      if (message.type === 'result') {
        const success = message.subtype === 'success' && !message.is_error
        emitMessage.flushResultText(message)
        const summary =
          success && !emitMessage.contextReported()
            ? await contextSummary(session.client, session.version)
            : undefined
        if (
          success &&
          config &&
          reusable &&
          (!message.terminal_reason || message.terminal_reason === 'completed') &&
          !message.deferred_tool_use &&
          !message.queued_turn_count &&
          !run.pending.size &&
          run.sessionId === message.session_id
        ) {
          const saved = await getSessionInfo(message.session_id, { dir: cwd }).catch(() => undefined)
          if (saved?.fileSize && revision === idle.revision && !controller.signal.aborted) {
            idle.park(session, config, saved)
            parked = true
          }
        }
        // Announce completion only after the session is reusable. A queued
        // prompt can arrive as soon as the browser reads the last event.
        emitMessage(message, summary)
        return
      }
      emitMessage(message)
    }
    send({ type: 'error', message: 'Claude Code 提前退出，请检查本地 CLI 和登录状态。' })
  } finally {
    controller.signal.removeEventListener('abort', session.close)
    if (!parked && !controller.signal.aborted) session.close()
  }
}

async function requireSession(cwd: string, sessionId: string) {
  const info = await getSessionInfo(sessionId, { dir: cwd })
  if (!info || (info.cwd && info.cwd !== cwd)) {
    throw Object.assign(Error('当前项目中找不到这个会话。'), { status: 404 })
  }
  return info
}

export function registerClaude(app: Express, resolveWorkspace: (project: string) => Promise<string>) {
  const providers = createProviderStore()
  providers.register(app)
  registerProviderTests(app, providers)
  const idle = new IdleSession()
  let preparation = 0
  const clearIdle = () => {
    preparation++
    idle.invalidate()
  }
  const active = new Map<string, ActiveRun>()
  const streams = new Map<string, RunStream>()
  const interrupted = new Map<string, FileChange[]>()
  const decisions = new Map<string, string>()
  app.post('/api/claude/reconnect', (req, res) => {
    const data = parse(z.object({ runId: id, project, after: z.number().int().nonnegative() }), req.body)
    const stream = streams.get(data.runId)
    if (!stream || stream.project !== data.project || !stream.attach(res, data.after))
      return void res.status(410).json({ error: '连接已过期，请重新读取会话并核对工作区。' })
  })
  const capabilities = new Map<string, Promise<Capabilities>>()
  const switching = new Set<string>()
  // A project can be a subdirectory. One checkout affects the entire worktree,
  // including runs started from another tab or a sibling project.
  const inside = (root: string, cwd: string) =>
    root === cwd || cwd.startsWith(root.endsWith(sep) ? root : root + sep)
  const switchingIn = (cwd: string) => [...switching].some((root) => inside(root, cwd))
  function checkBranch(cwd: string) {
    if (switchingIn(cwd)) throw Object.assign(Error('正在切换 Git 分支，请稍后重试。'), { status: 409 })
  }
  async function withBranchSwitch(root: string, action: () => Promise<GitSummary>) {
    checkBranch(root)
    const saving = savingSettings()
    if (saving && inside(root, saving))
      throw Object.assign(Error('项目设置正在保存，请稍后切换分支。'), { status: 409 })
    if ([...active.values()].some((run) => inside(root, run.cwd)))
      throw Object.assign(Error('此仓库还有任务在运行，请在任务结束后切换分支。'), { status: 409 })
    switching.add(root)
    clearIdle()
    try {
      return await action()
    } finally {
      for (const cwd of capabilities.keys()) if (inside(root, cwd)) capabilities.delete(cwd)
      switching.delete(root)
    }
  }
  function extensionsChanged(cwd: string, global: boolean) {
    clearIdle()
    if (global) capabilities.clear()
    else capabilities.delete(cwd)
  }
  const savingSettings = registerNativeSettings(app, resolveWorkspace, extensionsChanged, checkBranch)
  registerSkills(app, extensionsChanged)
  registerMcp(app, extensionsChanged, findCli)
  registerPlugins(app, extensionsChanged, findCli)

  app.post('/api/mcp/runtime', async (req, res) => {
    const action = parse(runtimeSchema, req.body)
    const cwd = await resolveWorkspace(action.project)
    checkBranch(cwd)
    extensionsChanged(cwd, false)
    const snapshot = await discover(cwd, idle, true, action)
    // A lookup racing the change could have captured the previous state.
    capabilities.delete(cwd)
    res.json(snapshot)
  })

  app.get('/api/claude/capabilities', async (req, res) => {
    const cwd = await resolveWorkspace(parse(project, req.query.project))
    checkBranch(cwd)
    if (req.query.refresh === '1') clearIdle()
    let task = capabilities.get(cwd)
    if (!task || req.query.refresh === '1') {
      task = discover(cwd, idle, req.query.refresh === '1')
      capabilities.set(cwd, task)
      const remove = () => {
        if (capabilities.get(cwd) === task) capabilities.delete(cwd)
      }
      task.then(() => setTimeout(remove, 60_000).unref(), remove)
    }
    res.json(await task)
  })

  app.get('/api/claude/sessions', async (req, res) => {
    const dir = await resolveWorkspace(parse(project, req.query.project))
    const items = await listSessions({ dir, includeWorktrees: false })
    const sessions: SessionSummary[] = items
      .filter((s) => !s.cwd || s.cwd === dir)
      .map((s) => ({
        id: s.sessionId,
        updatedAt: s.lastModified,
        branch: s.gitBranch,
        archived: s.archived,
        title: (s.customTitle || s.summary || s.firstPrompt || '未命名会话').replace(/\s+/g, ' ').slice(0, 300),
      }))
    res.json({ sessions })
  })

  // Explicit local body search is scoped to a previously opened project.
  // Bound disk work per request and return short text snippets only.
  app.post('/api/claude/search', async (req, res) => {
    const data = parse(
      z.object({ project, query: z.string().trim().min(1).max(256), ids: z.array(id).max(30) }),
      req.body,
    )
    const dir = await resolveWorkspace(data.project)
    const valid = new Set(
      (await listSessions({ dir, includeWorktrees: false }))
        .filter((s) => !s.archived && (!s.cwd || s.cwd === dir))
        .map((s) => s.sessionId),
    )
    const matches: Record<string, string> = {}
    let skipped = 0
    for (const session of data.ids) {
      if (res.destroyed) return
      if (!valid.has(session)) {
        skipped++
        continue
      }
      try {
        const messages = historyMessages(await getSessionMessages(session, { dir }))
        for (const row of messages.reverse()) {
          const text = row.parts
            .map((p) =>
              p.type === 'text' ? p.text : p.type === 'tool' ? p.name + ' ' + (p.input.file_path ?? '') : '',
            )
            .join(' ')
            .replace(/\s+/g, ' ')
          const at = text.toLowerCase().indexOf(data.query.toLowerCase())
          if (at < 0) continue
          matches[session] =
            (at > 36 ? '…' : '') + text.slice(Math.max(0, at - 36), at + data.query.length + 60)
          break
        }
      } catch {
        skipped++
      }
    }
    res.json({ matches, skipped })
  })

  app.get('/api/claude/sessions/:id', async (req, res) => {
    const dir = await resolveWorkspace(parse(project, req.query.project))
    const session = parse(id, req.params.id)
    await requireSession(dir, session)
    res.json({ messages: historyMessages(await getSessionMessages(session, { dir })) })
  })

  app.patch('/api/claude/sessions/:id', async (req, res) => {
    const data = parse(patchSchema, req.body)
    const dir = await resolveWorkspace(data.project)
    const session = parse(id, req.params.id)
    await requireSession(dir, session)
    clearIdle()
    if (data.title) await renameSession(session, data.title, { dir })
    if (data.archived === true) await archiveSession(session, { dir })
    if (data.archived === false) await unarchiveSession(session, { dir })
    res.json({ ok: true })
  })

  app.post('/api/claude/permission', (req, res) => {
    const answer = parse(answerSchema, req.body)
    const key = answer.runId + ':' + answer.requestId
    if (decisions.has(key)) {
      if (decisions.get(key) === JSON.stringify(answer)) return void res.json({ ok: true })
      return void res.status(409).json({ error: '该审批已经处理。' })
    }
    const respond = active.get(answer.runId)?.pending.get(answer.requestId)
    if (!respond) return void res.status(404).json({ error: '审批已结束。' })
    decisions.set(key, JSON.stringify(answer))
    setTimeout(() => decisions.delete(key), 60000).unref()
    respond(answer)
    res.json({ ok: true })
  })

  app.post('/api/claude/stop', (req, res) => {
    const { runId } = parse(z.object({ runId: id }), req.body)
    const run = active.get(runId)
    run?.controller.abort()
    res.json({ ok: true, changes: run?.changes?.() ?? interrupted.get(runId) })
  })

  async function connection(data: SessionOptions) {
    if (!data.providerId) return
    const provider = await providers.resolve(data.providerId, data.providerRevision)
    if (!provider.models.some((m) => m.id === data.model)) {
      throw Object.assign(Error('该服务商没有此模型，请刷新模型列表。'), { status: 422 })
    }
    return provider
  }

  // A typing hint can only prepare an empty input pipe. Do not resume a
  // transcript speculatively: the CLI can continue outstanding work on startup.
  app.post('/api/claude/prepare', async (req, res) => {
    const data = parse(prepareSchema, req.body)
    const ticket = ++preparation
    const cwd = await resolveWorkspace(data.project)
    if (switchingIn(cwd) || data.claude?.maxBudgetUsd !== undefined) return void res.json({ ok: true })
    const [config, provider] = await Promise.all([sessionConfig(cwd, data), connection(data)])
    const stale = () => ticket !== preparation || active.size > 0 || res.destroyed
    if (config && !stale() && !idle.hasBlank(config)) {
      const session = await launch(cwd, data, provider)
      if (stale()) session.close()
      else idle.park(session, config)
    }
    res.json({ ok: true })
  })

  app.post('/api/claude/run', async (req, res) => {
    const data = parse(runSchema, req.body)
    const cwd = await resolveWorkspace(data.project)
    checkBranch(cwd)
    const [config, info, provider] = await Promise.all([
      sessionConfig(cwd, data),
      data.sessionId ? requireSession(cwd, data.sessionId) : undefined,
      connection(data),
    ])
    if (data.resumeSessionAt && data.sessionId) {
      // The model's context must match the selected branch, even after a CLI
      // compaction or a concurrent change to the transcript on disk.
      const history = await getSessionMessages(data.sessionId, { dir: cwd })
      if (!history.some((m) => m.uuid === data.resumeSessionAt)) {
        return void res.status(409).json({ error: '这条消息已不在原会话中，请重新打开会话再创建分支。' })
      }
    }
    if (res.destroyed) return
    checkBranch(cwd)
    if (
      active.has(data.runId) ||
      streams.has(data.runId) ||
      (data.sessionId && !data.fork && [...active.values()].some((r) => r.sessionId === data.sessionId))
    ) {
      return void res.status(409).json({ error: '该会话仍在运行中。' })
    }
    const controller = new AbortController()
    const stream = new RunStream(data.project, !!data.resumable, () => controller.abort())
    if (data.resumable) streams.set(data.runId, stream)
    const run: ActiveRun = {
      cwd,
      stream,
      controller,
      pending: new Map(),
      sessionId: data.fork ? undefined : data.sessionId,
    }
    preparation++
    active.set(data.runId, run)
    try {
      await execute(cwd, data, run, res, idle, config, info, provider)
    } catch (error) {
      if (!run.controller.signal.aborted) {
        const message = error instanceof Error ? error.message : 'Claude Code 运行失败。'
        stream.send({ type: 'error', message, changes: run.changes?.() })
      }
    } finally {
      if (run.controller.signal.aborted) {
        // The streaming socket can close before its companion /stop arrives.
        const partial = run.changes?.()
        if (partial?.length) {
          interrupted.set(data.runId, partial)
          setTimeout(() => interrupted.delete(data.runId), 10000).unref()
        }
      }
      active.delete(data.runId)
      run.controller.abort()
      stream.finish()
      if (data.resumable) setTimeout(() => streams.delete(data.runId), 30000).unref()
    }
  })
  return { releaseIdleSession: clearIdle, withBranchSwitch }
}
