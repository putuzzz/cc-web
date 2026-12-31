import type {
  McpServerStatus,
  SDKMessage,
  SDKResultMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { ContextUsage, HistoryMessage, McpInfo, RunEvent, ToolInput } from '../shared/claude'
import { TurnChanges } from './turnChanges.ts'
import { UsageCollector } from './usage.ts'

type Part = HistoryMessage['parts'][number]
type Tool = Extract<Part, { type: 'tool' }>
type Result = Extract<RunEvent, { type: 'result' }>
type Emit = (event: RunEvent) => void

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return value == null ? '' : JSON.stringify(value, null, 2)
  return value
    .map((item) => {
      if (!isObject(item)) return String(item)
      if (typeof item.text === 'string') return item.text
      if (item.type === 'image') return '[图片]'
      if (item.type === 'document') return '[文档]'
      return JSON.stringify(item, null, 2)
    })
    .join('\n')
}

// Persisted SDK messages are typed as unknown and may come from older CLI versions.
// Parse them with the same block rules used for completed blocks in the live stream.
function* blocks(content: unknown): Generator<Part | Result> {
  if (typeof content === 'string') {
    if (content) yield { type: 'text', text: content }
    return
  }
  if (!Array.isArray(content)) return
  for (const block of content) {
    if (!isObject(block)) continue
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text) yield { type: 'text', text: block.text }
        break
      case 'thinking':
        if (typeof block.thinking === 'string' && block.thinking)
          yield { type: 'thinking', text: block.thinking }
        break
      case 'tool_use':
      case 'server_tool_use':
      case 'mcp_tool_use':
        if (typeof block.id === 'string' && typeof block.name === 'string') {
          const input: ToolInput = isObject(block.input) ? block.input : {}
          yield { type: 'tool', id: block.id, name: block.name, input }
        }
        break
      case 'image': {
        const src = block.source
        if (
          isObject(src) &&
          src.type === 'base64' &&
          typeof src.data === 'string' &&
          typeof src.media_type === 'string' &&
          /^image\/(jpeg|png|webp|gif)$/.test(src.media_type)
        ) {
          yield { type: 'image', dataUrl: 'data:' + src.media_type + ';base64,' + src.data }
        }
        break
      }
      default:
        if (
          typeof block.type === 'string' &&
          block.type.endsWith('tool_result') &&
          typeof block.tool_use_id === 'string'
        ) {
          yield {
            type: 'result',
            id: block.tool_use_id,
            result: resultText(block.content),
            isError: block.is_error === true,
          }
        }
    }
  }
}

// The CLI wraps summaries for the next model call. Omit its instructions,
// tool list and local transcript path from the display copy only.
function compactText(value: unknown) {
  const text = [...blocks(value)].flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
  if (!text.startsWith('This session is being continued from a previous conversation')) return text
  return text
    .replace(/^This session is being continued from a previous conversation[^\n]*\n+/, '')
    .replace(
      /^<system-reminder>\s*<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>\s*<\/system-reminder>\s*/,
      '',
    )
    .replace(/^Summary:\s*/, '')
    .replace(/\n\nIf you need specific details from before compaction [^\n]+\.jsonl\s*$/, '')
    .trim()
}

export function historyMessages(messages: SessionMessage[]): HistoryMessage[] {
  const output: HistoryMessage[] = []
  const tools = new Map<string, Tool>()
  const usage = new Map<HistoryMessage, UsageCollector>()
  let compactOutput = false
  for (const item of messages) {
    const { type, uuid, message } = item
    if (type === 'system' || !isObject(message)) continue
    // SDK transcripts expose the summary and both command echoes as user
    // messages. Only fold CLI-marked records, never a user's literal XML.
    const local = 'isCompletedLocalCommand' in item && item.isCompletedLocalCommand === true
    const content = typeof message.content === 'string' ? message.content : ''
    if (local && content.startsWith('<command-name>/compact</command-name>')) {
      compactOutput = true
      continue
    }
    const previous = output.at(-1)
    if (compactOutput && local && content.startsWith('<local-command-stdout>')) {
      if (previous?.compacted) previous.id = uuid
      compactOutput = false
      continue
    }
    compactOutput = false
    if ('isCompactSummary' in item && item.isCompactSummary === true) {
      const summary = compactText(message.content)
      output.push({
        id: uuid,
        role: 'assistant',
        compacted: true,
        parts: summary ? [{ type: 'text', text: summary }] : [],
      })
      continue
    }
    const parts: Part[] = []
    for (const part of blocks(message.content)) {
      if (part.type === 'result') {
        const tool = tools.get(part.id)
        if (tool) {
          tool.result = part.result
          tool.isError = part.isError
        }
        continue
      }
      if (type === 'user' && part.type === 'text' && part.text.startsWith('<command-name>')) {
        // Some CLI-only commands persist as XML, unlike skill prompts.
        const command = part.text.match(
          /^<command-name>(\/[^<]+)<\/command-name>\s*<command-message>[^<]*<\/command-message>\s*<command-args>([\s\S]*)<\/command-args>$/,
        )
        if (command) part.text = [command[1], command[2]].filter(Boolean).join(' ')
      }
      if (part.type === 'tool') tools.set(part.id, part)
      parts.push(part)
    }
    const last = output.at(-1)
    // The final persisted block, including a tool result, is the resume point
    // for this turn. The first block can contain just the model's reasoning.
    if (last?.role === 'assistant' && !last.compacted && (type === 'assistant' || !parts.length)) {
      last.id = uuid
      last.parts.push(...parts)
    } else if (parts.length) output.push({ id: uuid, role: type, parts })
    const reply = output.at(-1)
    if (type === 'assistant' && reply?.role === 'assistant') {
      const calls = usage.get(reply) ?? new UsageCollector()
      const timestamp = 'timestamp' in item && typeof item.timestamp === 'string' ? item.timestamp : undefined
      calls.record(message, timestamp)
      usage.set(reply, calls)
    }
  }
  for (const [reply, calls] of usage) {
    const rows = calls.rows()
    if (rows.length) reply.usage = rows
  }
  return output
}

// A connection error can echo the URL, headers or command. Report its category only.
function connectionIssue(error: string) {
  if (/ENOENT|not found|command not/i.test(error)) return '找不到启动程序，请检查命令路径和运行环境。'
  if (/401|403|auth|forbidden/i.test(error)) return '授权失败，请检查凭证或重新登录。'
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(error)) return '无法访问服务，请检查地址和网络连接。'
  if (/timeout|timed out/i.test(error)) return '连接超时，请稍后重试。'
  return '连接未建立，请检查配置和运行环境。'
}

export function mcpInfo(
  servers: (Pick<McpInfo, 'name' | 'status'> & Partial<Omit<McpServerStatus, 'status' | 'config'>>)[],
): McpInfo[] {
  return servers.map(({ name, status, scope, source, serverInfo, tools, error }) => ({
    name,
    status,
    ...(scope && { scope }),
    ...(source && { source }),
    ...(serverInfo?.version && { version: serverInfo.version.slice(0, 80) }),
    ...(error && { issue: connectionIssue(error) }),
    ...(tools && {
      tools: tools.map(({ name, description, annotations }) => ({
        name,
        description: description?.slice(0, 2000),
        readOnly: annotations?.readOnly,
        destructive: annotations?.destructive,
      })),
    }),
  }))
}

export function streamMessages(emit: Emit, cwd?: string, manualCompact = false) {
  const changes = cwd ? new TurnChanges(cwd) : undefined
  const meter = new UsageCollector()
  let model: string | undefined
  let contextReport: ContextUsage | undefined
  let lastUsage: { model: string; used: number } | undefined
  let partial = ''
  let hasText = false
  let checkpoint: string | undefined
  let compacted = false
  let compactError: string | undefined
  let expectSummary = false
  function text(type: 'text' | 'thinking', value: string) {
    if (!value) return
    if (type === 'text') hasText = true
    emit({ type, text: value })
  }
  // Some turns only carry an answer on the final result. Deliver it before
  // the bridge waits for context usage and transcript metadata.
  function flushResultText(message: SDKResultMessage) {
    if (!manualCompact && !hasText && message.subtype === 'success' && !message.is_error)
      text('text', message.result)
  }
  const consume = (message: SDKMessage, summary?: ContextUsage) => {
    switch (message.type) {
      case 'system':
        switch (message.subtype) {
          case 'init':
            model = message.model
            emit({
              type: 'init',
              sessionId: message.session_id,
              model: message.model,
              tools: message.tools,
              mcp: mcpInfo(message.mcp_servers),
              commands: message.slash_commands,
            })
            break
          case 'local_command_output':
            if (!manualCompact) text('text', message.content)
            break
          case 'compact_boundary':
            // Discard any pre-compaction sample. Only the next main answer or
            // the local post-command probe measures the new window.
            contextReport = undefined
            lastUsage = undefined
            if (manualCompact && message.compact_metadata.trigger === 'manual') {
              compacted = true
              expectSummary = true
            }
            break
          case 'status':
            if (manualCompact && (message.compact_result === 'failed' || message.compact_error)) {
              compactError = /not enough messages/i.test(message.compact_error || '')
                ? '当前对话内容较少，暂时无需压缩。'
                : '上下文压缩失败，请检查模型连接后重试。'
              break
            }
            if (manualCompact && message.compact_result === 'success') compacted = true
            if (message.status === 'compacting')
              emit({ type: 'status', phase: 'compact', text: '正在压缩上下文' })
            else if (message.compact_error) emit({ type: 'status', text: message.compact_error })
            break
          case 'api_retry': {
            const reason =
              message.error === 'authentication_failed'
                ? '登录验证失败'
                : message.error === 'rate_limit'
                  ? '请求已限流'
                  : message.error_status
                    ? 'HTTP ' + message.error_status
                    : '请求失败'
            emit({
              type: 'status',
              phase: 'retry',
              attempt: message.attempt,
              text: reason + '，正在重试（' + message.attempt + '/' + message.max_retries + '）',
            })
            break
          }
          case 'task_started':
            emit({ type: 'status', phase: 'task', text: message.description })
            break
          case 'notification':
            emit({ type: 'status', text: message.text })
            break
          case 'informational':
            emit({ type: 'status', text: message.content })
            break
        }
        break
      case 'tool_progress':
        emit({
          type: 'status',
          text: message.description || message.tool_name,
          phase: 'tool-' + message.tool_use_id,
        })
        break
      case 'stream_event': {
        meter.stream(message)
        if (message.parent_tool_use_id) break
        const event = message.event
        if (event.type === 'content_block_start' || event.type === 'message_start') partial = ''
        if (event.type !== 'content_block_delta') break
        const delta = event.delta
        if (delta.type === 'text_delta') {
          partial += delta.text
          text('text', delta.text)
        } else if (delta.type === 'thinking_delta') {
          partial += delta.thinking
          text('thinking', delta.thinking)
        }
        break
      }
      case 'assistant':
      case 'user':
        if (!message.parent_tool_use_id && message.uuid) checkpoint = message.uuid
        if (manualCompact && message.type === 'user' && !message.parent_tool_use_id && expectSummary) {
          expectSummary = false
          if (message.isSynthetic) text('text', compactText(message.message.content))
        }
        if (message.type === 'assistant' && !message.error) meter.record(message.message, message.timestamp)
        if (message.type === 'assistant' && !message.parent_tool_use_id && !message.error) {
          const usage = message.message.usage
          const report = message.context_usage
          if (
            report &&
            Number.isSafeInteger(report.raw_max_tokens) &&
            report.raw_max_tokens > 0 &&
            Number.isSafeInteger(report.total_tokens) &&
            report.total_tokens >= 0
          )
            contextReport = { used: report.total_tokens, limit: report.raw_max_tokens }
          if (usage) {
            // This is the latest main-model call. The result's aggregate usage
            // counts the shared prefix again on every intermediate tool turn.
            const used =
              usage.input_tokens +
              (usage.cache_read_input_tokens ?? 0) +
              (usage.cache_creation_input_tokens ?? 0) +
              usage.output_tokens
            if (used > 0) lastUsage = { model: message.message.model, used }
          }
        }
        for (const part of blocks(message.message.content)) {
          if (part.type === 'tool') {
            changes?.tool(part.id, part.name, part.input)
            emit({ ...part, parentId: message.parent_tool_use_id ?? undefined })
          } else if (part.type === 'result') {
            if (message.type === 'user') changes?.result(part.id, part.isError, message.tool_use_result)
            emit(part)
          } else if (message.type === 'assistant' && !message.parent_tool_use_id && part.type !== 'image') {
            // Each streamed block is followed by its complete copy. Keep only the
            // missing suffix, or the full text on non-streaming providers.
            if (!message.error)
              text(part.type, part.text.startsWith(partial) ? part.text.slice(partial.length) : part.text)
            partial = ''
          }
        }
        break
      case 'result':
        // /compact can fail while the outer SDK result still reports success.
        if (compactError) {
          emit({ type: 'error', message: compactError })
        } else if (message.subtype === 'error_max_turns') {
          emit({ type: 'error', message: '已达到本次任务的最大轮数，执行已停止。可在设置中调整轮数后继续。' })
        } else if (message.subtype === 'error_max_budget_usd') {
          emit({
            type: 'error',
            message: 'Claude Code 估算费用已达到本次预算，执行已停止。可在设置中调整预算后继续。',
          })
        } else if (message.subtype !== 'success') {
          emit({ type: 'error', message: message.errors.join('\n') || message.subtype })
        } else if (message.is_error) {
          emit({ type: 'error', message: message.result || 'Claude Code 请求失败。' })
        } else if (manualCompact && !compacted) {
          emit({ type: 'error', message: 'Claude Code 未确认压缩完成，请重新打开会话核对。' })
        } else {
          flushResultText(message)
          const limit = lastUsage && message.modelUsage?.[lastUsage.model]?.contextWindow
          const context =
            contextReport ?? summary ?? (limit && lastUsage ? { used: lastUsage.used, limit } : undefined)
          const files = changes?.summary()
          emit({
            type: 'done',
            ...(compacted ? { compacted: true } : {}),
            ...(checkpoint ? { checkpoint } : {}),
            ...(context ? { context } : {}),
            ...(files?.length ? { changes: files } : {}),
            sessionId: message.session_id,
            ...meter.finish(message, lastUsage?.model || model),
            inputTokens:
              message.usage.input_tokens +
              (message.usage.cache_read_input_tokens ?? 0) +
              (message.usage.cache_creation_input_tokens ?? 0),
            outputTokens: message.usage.output_tokens,
            turns: message.num_turns,
            durationMs: message.duration_ms,
          })
        }
    }
  }
  return Object.assign(consume, {
    changes: () => changes?.summary(),
    contextReported: () => contextReport !== undefined,
    flushResultText,
  })
}
