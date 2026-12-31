import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  useExternalStoreRuntime,
  MessageNotSentError,
  WebSpeechDictationAdapter,
  WebSpeechSynthesisAdapter,
  type AppendMessage,
  type ExternalThreadQueueAdapter,
  type CompleteAttachment,
  type QuoteInfo,
  type ExternalStoreThreadListAdapter,
  type MessageStatus,
} from '@assistant-ui/react'
import type {
  FileChange,
  Capabilities,
  HistoryMessage,
  RunEvent,
  RunRequest,
  PermissionEvent,
} from '../shared/claude'
import type { PricingSettingsValue } from '../shared/pricing'
import {
  type Preferences,
  type SetPrefs,
  type Overlay,
  api,
  errorMessage,
  response,
  interactiveCommands,
  effortNames,
  modes,
  isLocal,
} from './ui'
import { drafts, extractDraft, hasDraft, restoreDraft } from './drafts'
import type { Editor } from './Composer'
import { claudeOverrides, sessionOptions, type ModelControls } from './models'
import { convertMessage } from './Messages'
import { afterTool, toolActivity } from './activity'
import { rememberTurn, recalledTurn, type Turn } from './turnData'
import { attachmentAdapter, toFiles } from './attachments'

const speech =
  typeof window.speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined'
    ? new WebSpeechSynthesisAdapter()
    : undefined
const dictation = WebSpeechDictationAdapter.isSupported()
  ? new WebSpeechDictationAdapter({ language: 'zh-CN' })
  : undefined

export type BranchPoint = { from: string; title: string; messageId: string; ordinal: number }
export type CompactAction = {
  running: boolean
  disabledReason?: string
  run: () => void
}
export type ClaudeOptions = {
  project: string
  initial?: string
  fork: boolean
  threadList: ExternalStoreThreadListAdapter
  active: (id: string, title: string) => void
  busy: (running: boolean) => void
  onInit: (event: Extract<RunEvent, { type: 'init' }>) => void
  onFinish: () => void
  editor: RefObject<Editor | null>
  prefs: Preferences
  inheritMode?: boolean
  settingsRevision?: string
  models: ModelControls
  providersReady: boolean
  pricing: PricingSettingsValue
  editPricing: (model?: string, returnTo?: string, providerId?: string) => void
  change: SetPrefs
  caps?: Capabilities
  agent?: string
  setAgent: (name?: string) => void
  open: (overlay: Overlay) => void
  openFiles: () => void
  fresh: () => void
  checkChanges: () => void
  reload: () => void
  routing: Pick<ReturnType<typeof import('./ModelDialogs').useModelRouting>, 'remember' | 'needsConsent'>
  draftKey: string
  draftOrigin: Pick<import('./drafts').SavedDraft, 'project' | 'session' | 'fork' | 'title'>
  onCapture: RefObject<(() => boolean) | null>
  setSignal: (status: string) => void
  onBranch: (to: string, point: BranchPoint) => void
  focusPoint?: BranchPoint
  openChange: (file: string, snapshot?: string) => void
  showCliCommand: (command: string, sessionId?: string) => void
  toast: (text: string) => void
}
type ClaudeMessage = HistoryMessage & {
  attachments?: readonly CompleteAttachment[]
  quote?: QuoteInfo
  status?: MessageStatus
  sessionId?: string
  originSessionId?: string
  checkpoint?: string
  pendingBranch?: Pick<RunRequest, 'sessionId' | 'resumeSessionAt'>
  stats?: Turn
}
function historyMessage(message: HistoryMessage, sessionId: string, previous?: Turn): ClaudeMessage {
  if (message.role === 'assistant')
    return {
      ...message,
      sessionId,
      checkpoint: message.id,
      stats: recalledTurn(sessionId, message.id, message.usage, previous),
    }
  // Make restored images available to the native edit composer, too.
  const attachments: CompleteAttachment[] = []
  for (const part of message.parts)
    if (part.type === 'image') {
      const mime = part.dataUrl.slice(5, part.dataUrl.indexOf(';'))
      attachments.push({
        id: message.id + '-img-' + attachments.length,
        type: 'image',
        name: '图片 ' + (attachments.length + 1) + '.' + mime.split('/')[1],
        contentType: mime,
        status: { type: 'complete' },
        content: [{ type: 'image', image: part.dataUrl }],
      })
    }
  return { ...message, sessionId, attachments, parts: message.parts.filter((p) => p.type !== 'image') }
}

function textOf(message: ClaudeMessage) {
  return message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
}
function userMessage(message: AppendMessage): ClaudeMessage {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    attachments: message.attachments,
    quote: message.metadata?.custom?.quote as QuoteInfo | undefined,
    parts: message.content.flatMap((p) => (p.type === 'text' ? [{ type: 'text' as const, text: p.text }] : [])),
  }
}

type Packet = RunEvent & { seq?: number }
async function* readEvents(r: Response) {
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const lines = (buf + value).split('\n')
      buf = lines.pop() || ''
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as Packet
    }
    if (buf.trim()) yield JSON.parse(buf) as Packet
  } finally {
    reader.releaseLock()
  }
}
async function* events(request: RunRequest, signal: AbortSignal): AsyncGenerator<RunEvent> {
  const lost = '连接中断，执行结果待核对。请重新读取记录并检查工作区。'
  let r: Response | undefined
  try {
    r = await response('claude/run', request, 'POST', signal)
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError)) throw error
  }
  let after = 0,
    deadline = 0,
    attempt = 0
  for (;;) {
    if (r) {
      try {
        for await (const packet of readEvents(r)) {
          if (packet.seq != null) {
            if (packet.seq <= after) continue
            if (packet.seq !== after + 1) throw Error('事件不完整')
            after = packet.seq
          }
          attempt = 0
          deadline = 0
          yield packet
          if (packet.type === 'done' || packet.type === 'error') return
        }
      } catch (error) {
        if (signal.aborted) throw error
      }
      r = undefined
    }
    if (signal.aborted) return
    deadline ||= Date.now() + 15000
    if (Date.now() >= deadline) throw Error(lost)
    yield { type: 'status', phase: 'reconnect', text: '正在恢复连接 · 第 ' + ++attempt + ' 次' }
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, Math.min(1500, attempt * 300, deadline - Date.now()))
      signal.addEventListener('abort', finish, { once: true })
    })
    if (signal.aborted) return
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), Math.max(1, Math.min(deadline - Date.now(), 2500)))
    try {
      r = await response(
        'claude/reconnect',
        { runId: request.runId, project: request.project, after },
        'POST',
        AbortSignal.any([signal, timeout.signal]),
      )
    } catch (e) {
      if (e instanceof Error && 'status' in e && [401, 403, 404, 410].includes(Number(e.status)))
        throw Error(lost)
    } finally {
      clearTimeout(timer)
    }
  }
}

function emptyView(options: ClaudeOptions) {
  return {
    id: options.threadList.threadId,
    runId: undefined as string | undefined,
    activity: '',
    compacting: false,
    phase: '',
    started: 0,
    configuration: '',
    interrupted: undefined as FileChange[] | undefined,
    recoverable: undefined as ClaudeMessage | undefined,
    sessionId: options.initial,
    messages: [] as readonly ClaudeMessage[],
    loading: !!options.initial,
    historyError: '',
    fork: options.fork,
  }
}

export function useClaudeRuntime(options: ClaudeOptions) {
  const { initial, project, prefs, agent, open, change, toast, threadList } = options
  const [view, setView] = useState(() => emptyView(options))
  // A different selection replaces the message path before the new runtime sees
  // a snapshot. File previews stay mounted across thread changes.
  if (view.id !== threadList.threadId) setView(emptyView(options))
  const { messages, historyError, loading, fork } = view
  const [permissions, setPermissions] = useState<PermissionEvent[]>([])
  const current = useRef<
    { runId: string; controller: AbortController; stopping?: Promise<{ changes?: FileChange[] }> } | undefined
  >(undefined)
  const [retry, retryLoad] = useState(0)
  const running = !!view.runId
  const active = options.models.active
  const claude = claudeOverrides(prefs, project)
  const configKey = JSON.stringify([
    project,
    active.id,
    active.provider?.revision,
    active.effort,
    active.thinking,
    prefs.mode,
    options.inheritMode,
    options.settingsRevision,
    agent,
    claude,
  ])
  const configuration = [
    active.provider?.name,
    active.label,
    modes[prefs.mode][0],
    agent,
    active.effort ? '推理' + effortNames[active.effort] : '',
    active.thinking == null ? '' : active.thinking ? '思考开启' : '思考关闭',
  ]
    .filter(Boolean)
    .join(' · ')
  const [pending, setPending] = useState<{
    message: ClaudeMessage
    config: string
    label: string
    runId: string
    paused?: boolean
  }>()
  const [completed, setCompleted] = useState('')
  function queueMessage(message: AppendMessage) {
    const row = userMessage(message)
    if (pending || !view.runId || isLocal(textOf(row))) {
      toast(pending ? '已有待发消息，请先编辑或移除' : '本地命令请在本轮结束后使用')
      throw new MessageNotSentError()
    }
    setPending({ message: row, config: configKey, label: configuration, runId: view.runId })
  }
  const queue: ExternalThreadQueueAdapter | undefined =
    running && !view.compacting
      ? {
          items: pending
            ? [
                {
                  id: pending.message.id,
                  prompt: textOf(pending.message),
                  parts: pending.message.parts.flatMap((part) =>
                    part.type === 'text' ? [{ type: 'text' as const, text: part.text }] : [],
                  ),
                },
              ]
            : [],
          steerItems: [],
          enqueue: queueMessage,
          steer: queueMessage,
          remove: () => setPending(undefined),
          edit: () => editPending(),
          move: () => {},
        }
      : undefined
  function savePending() {
    if (!pending) return
    drafts.set(project + ':queued-' + pending.message.id, {
      ...options.draftOrigin,
      title: '待发 · ' + options.draftOrigin.title,
      text: textOf(pending.message),
      attachments: pending.message.attachments ?? [],
      quote: pending.message.quote,
      agent,
    })
    setPending(undefined)
    toast('待发消息已存到侧栏草稿，重新发送时使用当前设置')
  }
  function editPending() {
    const composer = runtime.thread.composer
    if (!pending) return
    if (hasDraft(composer.getState())) return toast('输入框已有内容，可先将待发消息存为草稿')
    restoreDraft(
      composer,
      {
        text: textOf(pending.message),
        attachments: pending.message.attachments ?? [],
        quote: pending.message.quote,
      },
      toast,
    )
    setPending(undefined)
    requestAnimationFrame(() => options.editor.current?.focus())
  }
  useEffect(() => {
    if (!pending) return
    if ((permissions.length || configKey !== pending.config || options.models.unavailable) && !pending.paused)
      setPending({ ...pending, paused: true })
    else if (!running && !pending.paused && pending.runId === completed && !loading && !historyError) {
      setPending(undefined)
      void send(pending.message, messages, 'new').catch(() => setPending({ ...pending, paused: true }))
    }
  }, [
    running,
    completed,
    configKey,
    pending,
    permissions.length,
    loading,
    historyError,
    options.models.unavailable,
  ])
  useEffect(() => {
    if (!running) return
    const state = permissions.length ? '待确认' : '运行中'
    options.setSignal(state)
  }, [running, permissions.length])
  useEffect(() => {
    if (!pending) return
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [pending])
  useEffect(() => {
    const abort = new AbortController()
    if (initial) {
      setView((v) => ({ ...v, loading: true, historyError: '' }))
      api<{ messages: HistoryMessage[] }>(
        'claude/sessions/' + initial + '?project=' + project,
        undefined,
        undefined,
        abort.signal,
      )
        .then((data) => {
          if (abort.signal.aborted) return
          let previous: Turn | undefined
          const loaded = data.messages.map((message) => {
            const row = historyMessage(message, initial, previous)
            if (row.stats?.billing) previous = row.stats
            return row
          })
          setView((v) => (v.id === threadList.threadId ? { ...v, messages: loaded, loading: false } : v))
        })
        .catch((e) => {
          if (!abort.signal.aborted) setView((v) => ({ ...v, historyError: errorMessage(e), loading: false }))
        })
    }
    return () => {
      abort.abort()
      current.current?.controller.abort()
    }
  }, [threadList.threadId, initial, project, retry])

  async function cancel() {
    const run = current.current
    if (!run || run.stopping) return
    run.stopping = api<{ changes?: FileChange[] }>(
      'claude/stop',
      { runId: run.runId },
      'POST',
      AbortSignal.timeout(3000),
    ).catch(() => ({}))
    run.controller.abort()
    await run.stopping
  }

  function localCommand(text: string) {
    if (text === '/new' || text === '/clear') {
      runtime.threads.switchToNewThread()
      return true
    }
    const command = /^\/(\S+)(?:[ \t].*)?$/.exec(text)?.[1]
    if (command && (Object.hasOwn(interactiveCommands, command) || /^\/plugins?\s/.test(text))) {
      // A pending fork still points at the source transcript. Never offer it for resume.
      if (fork || messages.at(-1)?.pendingBranch) toast('请先发送消息创建分支，再使用 CLI 命令')
      else options.showCliCommand(text, view.sessionId)
      return true
    }
    const actions: Record<string, Overlay> = {
      '/resume': 'search',
      '/mcp': 'mcp',
      '/agents': 'agents',
      '/skills': 'skills',
      '/plugin': 'plugins',
      '/plugins': 'plugins',
      '/model': 'models',
      '/help': 'shortcuts',
      '/config': 'settings',
    }
    if (Object.hasOwn(actions, text)) {
      open(actions[text])
      return true
    }
    if (text === '/plan') {
      change({ mode: 'plan' })
      toast('已切换为计划模式')
      return true
    }
    if (text.startsWith('/model ')) {
      const id = text.slice(7).trim()
      const error =
        options.providersReady || id === 'default'
          ? options.models.selectById(id)
          : '服务商列表暂不可用，请在模型管理中刷新后再切换'
      if (error || !options.models.native)
        toast(error || (id === 'default' ? '已跟随 Claude Code 默认模型' : '已切换到 ' + id))
      return true
    }
    return false
  }
  function compactDisabled() {
    if (view.compacting) return '压缩完成后会更新用量。'
    if (running) return '请等当前任务结束后再压缩。'
    if (loading || historyError) return '请先完成会话加载。'
    if (pending) return '请先处理待发消息。'
    if (fork || messages.at(-1)?.pendingBranch) return '请先发送消息创建当前分支。'
    if (!view.sessionId || !messages.length) return '请先完成一轮对话。'
    if (messages.at(-1)?.compacted) return '刚刚已压缩，继续对话后可再次压缩。'
    if (options.models.native?.pending) return '正在同步模型配置。'
    if (options.models.unavailable) return '请先选择可用模型。'
  }
  const compact: CompactAction = {
    running: view.compacting,
    disabledReason: compactDisabled(),
    run: () => {
      if (current.current || compact.disabledReason) return
      if (runtime.thread.composer.getState().submission) return toast('正在准备附件，请稍后再试')
      // A separate command must not consume the editable draft, quote or attachments.
      void send(
        { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: '/compact' }] },
        messages,
        'compact',
      )
    },
  }
  async function send(
    user: ClaudeMessage,
    previous: readonly ClaudeMessage[],
    action: 'new' | 'edit' | 'reload' | 'compact',
  ) {
    const branch = action === 'edit' || action === 'reload'
    const unsent = (message: string) => {
      toast(message)
      // Let assistant-ui put the unsent text, attachments and quote back.
      if (action !== 'reload' && action !== 'compact') throw new MessageNotSentError(message)
    }
    if (current.current || loading || historyError) return unsent('当前对话暂时无法发送消息')
    const files = toFiles(user.attachments)
    const raw = textOf(user)
    const compacting =
      action === 'compact' ||
      (action === 'new' &&
        raw.trim() === '/compact' &&
        !files.length &&
        !user.quote &&
        !fork &&
        !!view.sessionId)
    if (compacting && compact.disabledReason) return unsent(compact.disabledReason)
    if (isLocal(raw)) {
      const cmd = raw.trim()
      if (cmd.includes('\n')) return unsent('请单独执行本地命令。要作为普通文本发送，请在命令前加上说明。')
      const keep = files.length || user.quote
      if (keep && /^\/(new|clear)(\s|$)/.test(cmd)) return unsent('请先移除附件或引用，再新建对话')
      if (!localCommand(cmd)) return unsent('本地命令参数有误，草稿已保留')
      if (keep) throw new MessageNotSentError()
      return
    }
    if (options.models.native?.pending) return unsent('模型配置正在同步，草稿已保留，请稍后发送。')
    if (options.models.unavailable) return unsent('当前服务商或模型不可用，请在模型管理中重新选择。')
    // Regeneration reuses the parent user message. Edits supply a new sibling.
    // Never replay the submitted turn on top of the CLI's later history.
    if (branch && pending) return unsent('请先编辑或移除待发消息')
    const parent = previous.at(-1)
    if (branch && parent && (!parent.sessionId || !parent.checkpoint)) {
      return unsent('当前轮次缺少分叉点，请重新打开会话后重试')
    }
    // Before CLI initialization a cancelled or failed fork has no new session.
    // A subsequent message must still start at the selected point, never at
    // the tip of the source session.
    const point = branch
      ? { sessionId: parent?.sessionId, resumeSessionAt: parent?.checkpoint }
      : parent?.pendingBranch
    const base = point ? point.sessionId : view.sessionId
    if (
      base &&
      options.routing.needsConsent(
        base,
        active.provider,
        previous.findLast((m) => m.stats?.billing)?.stats?.billing?.turn[0]?.providerId,
      )
    ) {
      if (action !== 'reload' && action !== 'compact') throw new MessageNotSentError()
      return
    }
    const runId = crypto.randomUUID(),
      controller = new AbortController()
    const request: RunRequest = {
      ...sessionOptions(project, active, prefs.mode, agent, claude, options.inheritMode),
      runId,
      resumable: true,
      prompt:
        (raw.trim() || '请分析这些附件。') +
        (user.quote ? '\n\n引用的原文：\n> ' + user.quote.text.replaceAll('\n', '\n> ') : '') +
        files
          .filter((f) => f.text !== undefined)
          .map((f) => '\n\n--- ' + f.name + ' ---\n' + f.text)
          .join(''),
      images: files.flatMap((f) => (f.dataUrl ? [f.dataUrl] : [])),
      sessionId: base,
      fork: point ? !!base : fork,
      resumeSessionAt: point?.resumeSessionAt,
    }
    current.current = { runId, controller }
    const title = raw.trim().slice(0, 65) || '附件分析'
    const parts: HistoryMessage['parts'] = []
    let activity = compacting ? '正在压缩上下文' : '正在处理请求',
      phase = compacting ? 'compact' : 'prepare',
      started = Date.now()
    let interrupted: FileChange[] | undefined
    let recoverable: ClaudeMessage | undefined
    function mark(next: string, label: string) {
      if (phase !== next) {
        phase = next
        started = Date.now()
      }
      activity = label
    }
    let status: MessageStatus = { type: 'running' }
    let stats: Turn | undefined,
      frame = 0
    let sessionId = request.fork ? undefined : base
    const original = view.sessionId
    const pivot = branch ? messages[previous.length] : previous.findLast((m) => m.role === 'user')
    const paint = () => {
      const answer: ClaudeMessage = {
        role: 'assistant',
        id: runId,
        parts: [...parts],
        status,
        sessionId,
        stats,
        originSessionId: request.fork || branch ? original : undefined,
        checkpoint: stats?.checkpoint,
        pendingBranch: !sessionId ? point : undefined,
      }
      const activeRun = current.current?.runId
      const label = activeRun ? activity : ''
      // Compaction is a session operation. Keep the transcript intact while
      // running or on failure and add only the confirmed boundary on success.
      const visible = compacting
        ? stats && !activeRun
          ? [...previous, { ...answer, compacted: true }]
          : previous
        : [...previous, user, answer]
      setView((v) =>
        v.id !== threadList.threadId
          ? v
          : {
              ...v,
              runId: activeRun,
              compacting: compacting && !!activeRun,
              activity: label,
              phase,
              started,
              interrupted: compacting ? v.interrupted : interrupted,
              recoverable: compacting ? v.recoverable : recoverable,
              configuration,
              messages: visible,
              sessionId: answer.sessionId ?? v.sessionId,
              fork: answer.sessionId ? false : v.fork,
            },
      )
    }
    options.busy(true)
    setCompleted('')
    paint()
    const sent = performance.now()
    let ready: number | undefined
    let timing: Turn['timing']
    try {
      for await (const event of events(request, controller.signal)) {
        if (controller.signal.aborted) break
        const firstOutput =
          !parts.length && (event.type === 'text' || event.type === 'thinking' || event.type === 'tool')
        if (ready !== undefined && !timing && (firstOutput || event.type === 'permission')) {
          timing = { setupMs: Math.round(ready - sent), waitMs: Math.round(performance.now() - ready) }
        }
        if (event.type === 'text' && timing && timing.textMs == null)
          timing.textMs = Math.round(performance.now() - sent)
        switch (event.type) {
          case 'init':
            if (compacting && event.sessionId !== base) throw Error('会话已变化，请重新打开对话。')
            ready ??= performance.now()
            options.routing.remember(event.sessionId, active.provider)
            options.onInit(event)
            sessionId = event.sessionId
            if ((request.fork || branch) && original && original !== sessionId) {
              if (branch && !view.fork) options.onCapture.current?.()
              options.onBranch(sessionId, {
                from: original,
                title: pivot ? textOf(pivot).trim().slice(0, 65) : title,
                messageId: pivot?.id || user.id,
                ordinal: previous.filter((m) => m.role === 'user').length - (branch ? 0 : 1),
              })
            }
            options.active(sessionId, title)
            break
          case 'status':
            mark(event.phase || phase, event.text.trim() || activity)
            break
          case 'text':
          case 'thinking': {
            const last = parts.at(-1)
            if (last?.type === event.type) parts[parts.length - 1] = { ...last, text: last.text + event.text }
            else parts.push({ type: event.type, text: event.text })
            if (!compacting) mark(event.type, event.type === 'text' ? '正在生成回复' : '正在思考')
            break
          }
          case 'tool':
            parts.push({ ...event, startedAt: Date.now() })
            mark('tool-' + event.id, toolActivity(event))
            break
          case 'result': {
            const index = parts.findIndex((p) => p.type === 'tool' && p.id === event.id)
            const old = parts[index]
            if (old?.type === 'tool')
              parts[index] = {
                ...old,
                result: event.result,
                isError: event.isError,
                durationMs: old.startedAt ? Date.now() - old.startedAt : undefined,
              }
            const pendingTool = parts.findLast((p) => p.type === 'tool' && p.result === undefined)
            mark(pendingTool?.type === 'tool' ? 'tool-' + pendingTool.id : 'summary', afterTool(parts))
            break
          }
          case 'permission':
            setPending((queued) => (queued ? { ...queued, paused: true } : queued))
            setPermissions((p) => [...p, event])
            break
          case 'permission_closed': {
            const i = parts.findIndex((p) => p.type === 'tool' && p.id === event.toolId)
            const tool = parts[i]
            if (tool?.type === 'tool' && event.outcome) parts[i] = { ...tool, outcome: event.outcome }
            started = Date.now()
            setPermissions((p) => p.filter((item) => item.requestId !== event.requestId))
            break
          }
          case 'error':
            interrupted = event.changes
            throw Error(event.message)
          case 'done': {
            if (compacting && (!event.compacted || event.sessionId !== base))
              throw Error('Claude Code 未确认当前会话已压缩，请重新打开会话核对。')
            if (event.sessionId && sessionId !== event.sessionId) options.active(event.sessionId, title)
            sessionId = event.sessionId || sessionId
            // An interrupted response can still add usage to the SDK snapshot.
            // Retain earlier totals, but only difference consecutive completions.
            const prior = previous.findLast((m) => m.stats?.billing)?.stats
            const baseline = prior && prior !== parent?.stats ? { ...prior, snapshot: undefined } : prior
            stats = rememberTurn(
              event,
              compacting ? undefined : timing,
              baseline,
              !request.sessionId,
              request.providerId,
            )
            status = { type: 'complete', reason: 'stop' }
            break
          }
        }
        // Show the first content immediately. Coalesce subsequent deltas by frame.
        if (firstOutput) {
          cancelAnimationFrame(frame)
          frame = 0
          paint()
        } else if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            paint()
          })
      }
      if (!stats) throw Error('连接中断，请检查 Claude Code 状态。')
    } catch (e) {
      if (current.current?.stopping) interrupted = (await current.current.stopping).changes
      if (compacting) {
        toast(controller.signal.aborted ? '已停止压缩上下文' : errorMessage(e))
        return
      }
      interrupted ??= []
      if (action === 'new' && !controller.signal.aborted) {
        const composer = runtime.thread.composer
        // A rejected HTTP request hasn't started a CLI run. A broken stream
        // might have. Never replay either or overwrite the next draft.
        if (
          ready == null &&
          !parts.length &&
          e instanceof Error &&
          'status' in e &&
          Number(e.status) >= 400 &&
          Number(e.status) < 500 &&
          !hasDraft(composer.getState())
        ) {
          restoreDraft(composer, { text: raw, attachments: user.attachments ?? [], quote: user.quote }, toast)
          toast('请求未被接受，草稿已恢复')
        } else recoverable = user
      }
      for (const [i, p] of parts.entries())
        if (p.type === 'tool' && p.result === undefined && !p.outcome)
          parts[i] = { ...p, outcome: controller.signal.aborted ? 'stopped' : 'unknown' }
      status = controller.signal.aborted
        ? { type: 'incomplete', reason: 'cancelled' }
        : { type: 'incomplete', reason: 'error', error: errorMessage(e) }
    } finally {
      cancelAnimationFrame(frame)
      if (compacting && stats) toast('已压缩上下文')
      if (stats) setCompleted(runId)
      options.setSignal(stats ? '已完成' : controller.signal.aborted ? '已停止' : '失败')
      current.current = undefined
      paint()
      setPermissions([])
      options.busy(false)
      options.onFinish()
    }
  }

  const runtime = useExternalStoreRuntime<ClaudeMessage>({
    queue,
    adapters: { threadList, attachments: attachmentAdapter, speech, dictation },
    messages,
    convertMessage,
    isRunning: running,
    isLoading: loading,
    isDisabled: loading,
    isSendDisabled: !!historyError || !!pending || view.compacting,
    onNew: (message) => send(userMessage(message), messages, 'new'),
    onEdit: async (message) => {
      const index = messages.findIndex((m) => m.id === message.sourceId)
      if (index < 0) {
        toast('无法定位原消息，请重新打开会话')
        throw new MessageNotSentError()
      }
      await send(userMessage(message), messages.slice(0, index), 'edit')
    },
    onReload: async (parentId) => {
      const index = messages.findIndex((m) => m.id === parentId)
      const user = messages[index]
      if (user?.role !== 'user') return toast('没有可重试的用户消息')
      await send(user, messages.slice(0, index), 'reload')
    },
    setMessages: (next) => {
      // assistant-ui owns branch topology. Its visible leaf identifies the
      // Claude transcript to use on the next turn and for CLI resume.
      const leaf = next.at(-1)
      if (leaf?.sessionId && leaf.sessionId !== view.sessionId) {
        if (options.onCapture.current?.() === false) return
        options.active(leaf.sessionId, textOf(next.find((m) => m.role === 'user') ?? leaf).slice(0, 65))
      }
      setView((v) => ({
        ...v,
        messages: next,
        sessionId: leaf?.sessionId ?? v.sessionId,
        ...(leaf?.id !== v.messages.at(-1)?.id ? { interrupted: undefined, recoverable: undefined } : {}),
      }))
    },
    onCancel: cancel,
  })
  // The external-store runtime swaps composer instances on a thread change.
  // Restore only after its history barrier, when attachment adds are enabled.
  const restored = useRef('')
  useLayoutEffect(() => {
    if (loading || restored.current === options.draftKey) return
    restored.current = options.draftKey
    const draft = drafts.get(options.draftKey)
    if (draft) {
      drafts.delete(options.draftKey)
      restoreDraft(runtime.thread.composer, draft, toast)
      options.setAgent(draft.agent)
    }
  }, [runtime, loading, options.draftKey])
  useLayoutEffect(() => {
    options.onCapture.current = () => {
      if (loading || restored.current !== options.draftKey) return true
      if (pending) {
        toast('请先编辑或移除待发消息')
        return false
      }
      const composer = runtime.thread.composer
      const state = composer.getState()
      if (state.submission) {
        toast('正在准备附件，请稍后再试')
        return false
      }
      if (hasDraft(state))
        drafts.set(options.draftKey, { ...extractDraft(state), ...options.draftOrigin, agent })
      else drafts.delete(options.draftKey)
      void composer.reset()
      restored.current = ''
      return true
    }
    return () => {
      options.onCapture.current = null
    }
  })
  useEffect(() => {
    if (!running) return
    function leave(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !permissions.length &&
        !document.querySelector(
          '[role="dialog"],[role="alertdialog"],dialog:modal,.popover,.scrim,[role="menu"],.approval,.matches',
        )
      )
        runtime.thread.cancelRun()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('beforeunload', leave)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('beforeunload', leave)
    }
  }, [runtime, running, permissions.length])

  return {
    runtime,
    loading,
    historyError,
    retry: () => retryLoad((v) => v + 1),
    activity: view.activity,
    started: view.started,
    interrupted: view.interrupted,
    recoverDraft:
      view.recoverable &&
      (() => {
        const user = view.recoverable
        if (!user) return
        const composer = runtime.thread.composer
        const draft = { text: textOf(user), attachments: user.attachments ?? [], quote: user.quote }
        if (hasDraft(composer.getState())) {
          drafts.set(project + ':queued-' + user.id, {
            ...options.draftOrigin,
            ...draft,
            title: '未完成 · ' + options.draftOrigin.title,
            agent,
          })
          toast('已保留当前输入，原消息已存到侧栏草稿')
        } else {
          restoreDraft(composer, draft, toast)
          options.editor.current?.focus()
        }
        setView((v) => ({ ...v, recoverable: undefined }))
      }),
    pending: pending && {
      text: textOf(pending.message) || '附件',
      attachments: pending.message.attachments?.length ?? 0,
      configuration: pending.label,
      paused: pending.paused || !running,
      save: savePending,
      edit: editPending,
      remove: () => setPending(undefined),
    },
    runningConfig: view.configuration,
    nextConfig: configuration,
    permissions,
    fork,
    runId: view.runId,
    compact,
    // During streaming keep the last known sample for this branch.
    usage: messages.findLast((m) => m.compacted || m.stats !== undefined)?.stats?.context,
  }
}
