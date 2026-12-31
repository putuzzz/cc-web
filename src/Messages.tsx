import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ActionBarPrimitive,
  ActionBarMorePrimitive as More,
  AuiIf,
  AttachmentPrimitive,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePartPrimitive,
  MessagePrimitive,
  useAuiState,
  type CompleteAttachment,
  type ImageMessagePartProps,
  type MessageStatus,
  type PartState,
  type QuoteInfo,
  type ReasoningMessagePartProps,
  type ThreadMessageLike,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react'
import {
  MessagePartComponent,
  TextMessagePartProvider,
  useActionBarCopy,
  useActionBarReload,
} from '@assistant-ui/core/react'
import { FileLink, MessageWorkspace, RichText } from './MessageMarkdown'
export { MessageWorkspace } from './MessageMarkdown'
import { mcpName, projectPath, replacementPositions, toolTree, type Tool } from './messageUtils'
import type { FilePreview } from '../shared/files'
import { diffLines, diffWordsWithSpace } from 'diff'
import './approval.css'
import {
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Copy,
  Download,
  Ellipsis,
  FilePenLine,
  FileText,
  FlaskConical,
  FoldVertical,
  Layers,
  ListTree,
  LoaderCircle,
  MessageSquarePlus,
  PencilLine,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  SquareTerminal,
  Volume2,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import type { HistoryMessage, Decision, PermissionEvent, ToolInput } from '../shared/claude'
import type { Turn } from './turnData'
import { isTestCommand } from './activity'
import { DraftAttachment, DraftQuote } from './Composer'
import './timeline.css'
import { api, CopyText, errorMessage, Menu, Modal, type Preferences } from './ui'

export function convertMessage(
  message: HistoryMessage & {
    attachments?: readonly CompleteAttachment[]
    status?: MessageStatus
    quote?: QuoteInfo
    stats?: Turn
    sessionId?: string
    originSessionId?: string
  },
): ThreadMessageLike {
  return {
    id: message.id,
    role: message.role,
    status: message.status,
    attachments: message.attachments,
    metadata: {
      custom: {
        quote: message.quote,
        turn: message.stats,
        compacted: message.compacted,
        sessionId: message.sessionId,
        originSessionId: message.originSessionId,
        tree: message.parts.some((part) => part.type === 'tool') ? toolTree(message.parts) : undefined,
      },
    },
    content: message.parts.map((part) => {
      if (part.type === 'tool')
        return {
          type: 'tool-call',
          toolCallId: part.id,
          toolName: part.name,
          argsText: JSON.stringify(part.input),
          result: part.result,
          isError: part.isError,
          providerExecuted: true,
        }
      if (part.type === 'image') return { type: 'image', image: part.dataUrl }
      return { type: part.type === 'thinking' ? 'reasoning' : 'text', text: part.text }
    }),
  }
}

// While reasoning streams, its disclosure doubles as the single live status row.
export const ReasoningIndicator = createContext<ReactNode>(null)
function Reasoning({ status }: ReasoningMessagePartProps) {
  const indicator = useContext(ReasoningIndicator)
  return (
    <details className="thinking">
      <summary>
        {status.type === 'running' && indicator ? (
          indicator
        ) : (
          <>
            <Brain size={15} />
            思考过程
          </>
        )}
        <ChevronRight size={14} className="chev" />
      </summary>
      <RichText />
    </details>
  )
}
function FilePath({ path }: { path: string }) {
  const start = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  return (
    <>
      <FileText size={16} />
      <code dir="ltr">
        <span>{path.slice(0, start)}</span>
        {path.slice(start)}
      </code>
    </>
  )
}

// Keep giant replacements reviewable as complete text without blocking the UI on a
// quadratic diff or mounting thousands of individual rows.
function editRows(before: string, after: string) {
  if (before.length + after.length > 150_000) return
  const changes = diffLines(before, after, { timeout: 40, maxEditLength: 1000 })
  if (!changes || changes.reduce((n, chunk) => n + chunk.count, 0) > 1200) return
  const blocks = changes.map((chunk) => ({
    ...chunk,
    lines: chunk.value.replace(/\r?\n$/, '').split(/\r?\n/),
  }))
  const lines = blocks.map(({ lines }) => [...lines] as ReactNode[])
  let added = 0,
    removed = 0
  for (const [i, block] of blocks.entries()) {
    if (block.added) added += block.count
    if (!block.removed) continue
    removed += block.count
    const next = blocks[i + 1]
    if (!next?.added) continue
    for (const [j, line] of block.lines.entries()) {
      const replacement = next.lines[j]
      if (replacement === undefined || line.length + replacement.length > 2000) continue
      const changes = diffWordsWithSpace(line, replacement, { maxEditLength: 80 })
      if (!changes) continue
      lines[i][j] = changes.map((word, k) =>
        word.added ? null : word.removed ? <mark key={k}>{word.value}</mark> : word.value,
      )
      lines[i + 1][j] = changes.map((word, k) =>
        word.removed ? null : word.added ? <mark key={k}>{word.value}</mark> : word.value,
      )
    }
  }
  const content = blocks.map((block, i) => (
    <div key={i} className={block.added ? 'diff-insert' : block.removed ? 'diff-delete' : 'diff-context'}>
      {lines[i].map((line, j) => (
        <div className="diff-line" key={j}>
          <b>{block.added ? '+' : block.removed ? '−' : ' '}</b>
          <code>{line}</code>
        </div>
      ))}
    </div>
  ))
  return { added, removed, content }
}

const EditDiff = memo(function EditDiff({
  path,
  before,
  after,
  all,
}: {
  path: string
  before: string
  after: string
  all: boolean
}) {
  const diff = editRows(before, after)
  return (
    <div className="review-file">
      <div className="review-path">
        <FilePath path={path} />
        {all && <strong>替换全部匹配项</strong>}
        {diff && (
          <>
            <em>
              {all && '每处 '}+{diff.added}
            </em>
            <em>−{diff.removed}</em>
          </>
        )}
      </div>
      {diff ? (
        diff.content
      ) : (
        <>
          <pre className="diff-delete">
            修改前{'\n'}
            {before}
          </pre>
          <pre className="diff-insert">
            修改后{'\n'}
            {after}
          </pre>
        </>
      )}
      {before.endsWith('\n') !== after.endsWith('\n') && (
        <small>{before.endsWith('\n') ? '移除末尾换行' : '新增末尾换行'}</small>
      )}
    </div>
  )
})

function ToolBody({ name, input }: { name: string; input: ToolInput }) {
  if (name === 'ExitPlanMode' && typeof input.plan === 'string')
    return (
      <TextMessagePartProvider text={input.plan}>
        <RichText />
      </TextMessagePartProvider>
    )
  if (name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    const { old_string, new_string, file_path, replace_all, ...other } = input
    return (
      <>
        <EditDiff
          path={String(file_path ?? '')}
          before={old_string}
          after={new_string}
          all={replace_all === true}
        />
        {Object.keys(other).length > 0 && <pre>{JSON.stringify(other, null, 2)}</pre>}
      </>
    )
  }
  if (name === 'Write' && typeof input.content === 'string') {
    const { content, file_path, ...other } = input
    return (
      <div className="review-file">
        <div className="review-path">
          <FilePath path={String(file_path ?? '')} />
        </div>
        <pre>{content || '（空文件）'}</pre>
        {Object.keys(other).length > 0 && <pre>{JSON.stringify(other, null, 2)}</pre>}
      </div>
    )
  }
  if (name === 'Bash' && typeof input.command === 'string') {
    const { command, ...other } = input
    return (
      <>
        <pre>{command}</pre>
        {Object.keys(other).length > 0 && <pre>{JSON.stringify(other, null, 2)}</pre>}
      </>
    )
  }
  const entries = Object.values(input)
  return (
    <pre>
      {entries.length === 1 && typeof entries[0] === 'string' ? entries[0] : JSON.stringify(input, null, 2)}
    </pre>
  )
}

type Tree = ReturnType<typeof toolTree>
const ApprovalIds = createContext<readonly string[]>([])
const resultLabels = { unknown: '结果待核对', denied: '已拒绝', stopped: '已停止', skipped: '已跳过' }

function ToolTime({ tool }: { tool: Tool }) {
  const [now, setNow] = useState(Date.now)
  const running = !!tool.startedAt && tool.durationMs == null && tool.result === undefined && !tool.outcome
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const duration = tool.durationMs ?? (running ? Math.max(0, now - tool.startedAt!) : undefined)
  return duration == null ? null : <small>{(duration / 1000).toFixed(running ? 0 : 1)} 秒</small>
}

function Subtask({
  tool,
  indices,
  tree,
  children,
}: {
  tool: Tool
  indices: number[]
  tree: Tree
  children: ReactNode
}) {
  const pending = useContext(ApprovalIds)
  const parts = useAuiState((s) => s.message.parts)
  const tasks = indices.flatMap((index) => {
    const part = parts[index]
    return part?.type === 'tool-call' ? [part] : []
  })
  const waiting = tasks.filter((task) => pending.includes(task.toolCallId)).length
  const errors = tasks.filter((task) => task.isError && !tree.tools.get(task.toolCallId)?.outcome).length
  const finished = tasks.filter(
    (task) => task.result !== undefined || tree.tools.get(task.toolCallId)?.outcome,
  ).length
  const refused = tasks.filter((task) => tree.tools.get(task.toolCallId)?.outcome === 'denied').length
  const description = tool.input.description ?? tool.input.prompt
  const status = tool.outcome
    ? resultLabels[tool.outcome]
    : tool.isError
      ? '执行失败'
      : tool.result !== undefined
        ? '已完成'
        : tool.startedAt
          ? '执行中'
          : '未完成'
  return (
    <details
      className="execution-group subtask"
      data-attention={!!(waiting || errors || refused || tool.isError) || undefined}
    >
      <summary>
        <Layers size={16} />
        <span title={typeof description === 'string' ? description : tool.name}>
          {typeof description === 'string' ? description : tool.name}
        </span>
        <span className="subtask-meta">
          <small>
            {finished}/{tasks.length} 个工具
          </small>
          <ToolTime tool={tool} />
          {!!waiting && <small className="pending">{waiting} 项待确认</small>}
          {!!errors && <small className="error">{errors} 项失败</small>}
          {!!refused && <small>{refused} 项已拒绝</small>}
          {!waiting && (!(errors || refused) || status !== '已完成') && (
            <small className={tool.isError && !tool.outcome ? 'error' : ''}>{status}</small>
          )}
        </span>
        <ChevronRight size={14} className="chev" />
      </summary>
      <div className="execution-steps">
        {children}
        {indices.map((index) => (
          <MessagePrimitive.PartByIndex key={index} index={index} components={assistantParts} />
        ))}
      </div>
    </details>
  )
}

// Claude executes the tools. Reuse assistant-ui's part scopes when a tool
// belongs to a parallel agent, without interleaving unrelated executions.
function toolRenderer(Icon: LucideIcon) {
  return function ToolCall({
    toolName,
    toolCallId,
    args,
    result,
    isError,
    status,
  }: ToolCallMessagePartProps<ToolInput>) {
    const pending = useContext(ApprovalIds).includes(toolCallId)
    const tree = useAuiState((s) => s.message.metadata.custom.tree as Tree | undefined)
    const tool = tree?.tools.get(toolCallId)
    const indices = tree?.indices.get(toolCallId)
    const outcome = tool?.outcome
    const running = !pending && !outcome && !isError && result === undefined && status.type === 'running'
    const summary = args.description || args.file_path || args.command || args.pattern || args.query || args.url
    const output = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
    const content = (
      <details
        className="tool-call"
        data-tool-id={toolCallId}
        data-error={(isError && !outcome) || undefined}
        data-running={running || undefined}
      >
        <summary>
          <Icon size={15} />
          <b title={toolName}>{toolName}</b>
          <span title={typeof summary === 'string' ? summary : undefined}>
            {typeof summary === 'string' ? summary : ''}
          </span>
          {pending ? (
            <small className="pending">等待确认</small>
          ) : outcome ? (
            <small>{resultLabels[outcome]}</small>
          ) : isError ? (
            <CircleAlert className="error" size={15} aria-label="执行失败" />
          ) : result !== undefined ? (
            <Check size={15} className="ok" aria-label="已完成" />
          ) : running ? (
            <LoaderCircle className="spin" size={15} aria-label="执行中" />
          ) : (
            <small>未完成</small>
          )}
          <ChevronRight className="chev" size={14} />
        </summary>
        <div>
          <McpDetails name={toolName} />
          <div className="tool-caption">
            {typeof args.file_path === 'string' && (
              <FileLink
                value={args.file_path}
                literal
                line={typeof args.offset === 'number' ? args.offset : undefined}
              >
                {args.file_path}
              </FileLink>
            )}
            <span>参数</span>
            <CopyText text={JSON.stringify(args, null, 2)} />
          </div>
          <ToolBody name={toolName} input={args} />
          {result !== undefined && (
            <>
              <div className="tool-caption">
                <span>输出</span>
                {output && <CopyText text={output} />}
              </div>
              <pre className={isError && !outcome ? 'error' : ''}>
                {output || (outcome ? resultLabels[outcome] : isError ? '执行失败' : '操作完成')}
              </pre>
            </>
          )}
        </div>
      </details>
    )
    return tool && tree && indices?.length ? (
      <Subtask tool={tool} tree={tree} indices={indices}>
        {content}
      </Subtask>
    ) : (
      content
    )
  }
}

const tools = {
  by_name: {
    Bash: toolRenderer(SquareTerminal),
    Read: toolRenderer(FileText),
    Grep: toolRenderer(Search),
    Glob: toolRenderer(Search),
    WebSearch: toolRenderer(Search),
    Write: toolRenderer(FilePenLine),
    Edit: toolRenderer(FilePenLine),
    ExitPlanMode: toolRenderer(ShieldCheck),
    AskUserQuestion: toolRenderer(CircleHelp),
  },
  Fallback: toolRenderer(Wrench),
}

const localImage = /^data:image\/(png|jpeg|gif|webp);base64,/i
function ImagePart({ image }: ImageMessagePartProps) {
  return localImage.test(image) ? (
    <MessagePartPrimitive.Image className="user-image" alt="图片附件" />
  ) : (
    <span>[图片]</span>
  )
}
const assistantParts = { Text: RichText, Reasoning, Image: ImagePart, tools }
const userParts = { Text: () => <MessagePartPrimitive.Text smooth={false} />, Image: ImagePart }

// Only successful, adjacent operations can collapse together. Text, failures,
// unresolved tools, unknown MCP tools and approvals all break the sequence.
const stages = {
  'group-read': { label: '读取', icon: Layers },
  'group-search': { label: '搜索', icon: Search },
  'group-edit': { label: '修改', icon: FilePenLine },
  'group-test': { label: '测试', icon: FlaskConical },
  'group-command': { label: '命令', icon: SquareTerminal },
}
type Stage = keyof typeof stages
type Group = Stage | 'group-steps'

function stageFor(part: PartState): Stage | undefined {
  if (part.type !== 'tool-call' || part.isError || part.result === undefined) return
  switch (part.toolName) {
    case 'Read':
      return 'group-read'
    case 'Grep':
    case 'Glob':
    case 'WebSearch':
      return 'group-search'
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return 'group-edit'
    case 'Bash':
      return isTestCommand(part.args.command) ? 'group-test' : 'group-command'
  }
}
function executionGroups(part: PartState): Group[] | null {
  if (part.type === 'reasoning' && part.status.type === 'complete') return ['group-steps']
  const stage = stageFor(part)
  return stage ? ['group-steps', stage] : null
}

function executionTitle(group: Group, parts: PartState[]) {
  const count = parts.length
  if (count < 2) return
  switch (group) {
    case 'group-steps': {
      const groups = new Map<Stage, PartState[]>()
      for (const part of parts) {
        const stage = stageFor(part)
        if (!stage) continue
        if (!groups.has(stage)) groups.set(stage, [])
        groups.get(stage)!.push(part)
      }
      if (groups.size + Number(parts.some((part) => part.type === 'reasoning')) < 2) return
      const labels = Array.from(groups, ([stage, tasks]) => {
        if (stage === 'group-read' || stage === 'group-edit') {
          const paths = tasks.map((part) => part.type === 'tool-call' && part.args.file_path)
          const verb = stage === 'group-read' ? '读' : '改'
          return paths.every((path) => typeof path === 'string' && path)
            ? verb + ' ' + new Set(paths).size + ' 个文件'
            : verb + ' ' + tasks.length + ' 次'
        }
        if (stage === 'group-test') return '测试命令成功' + (tasks.length > 1 ? ' × ' + tasks.length : '')
        if (stage === 'group-search') return '搜索 ' + tasks.length + ' 次'
        return tasks.length + ' 条命令成功'
      })
      return '执行过程 · ' + labels.join(' · ')
    }
    case 'group-read':
    case 'group-edit': {
      const paths = parts.map((part) => part.type === 'tool-call' && part.args.file_path)
      const action = stages[group].label
      return paths.every((path) => typeof path === 'string' && path)
        ? '已' + action + ' ' + new Set(paths).size + ' 个文件'
        : '已' + action + ' ' + count + ' 次'
    }
    case 'group-search':
      return '已搜索 ' + count + ' 次'
    case 'group-test':
      return count + ' 条测试命令成功'
    case 'group-command':
      return '已执行 ' + count + ' 条命令'
  }
}
function ExecutionGroup({
  group,
  indices,
  children,
}: {
  group: Group
  indices: readonly number[]
  children: ReactNode
}) {
  const title = useAuiState((s) =>
    executionTitle(group, s.message.parts.slice(indices[0], indices[0]! + indices.length)),
  )
  if (!title) return children
  const Icon = group === 'group-steps' ? ListTree : stages[group].icon
  return (
    <details className="execution-group">
      <summary title={title}>
        <Icon size={16} />
        <span>{title}</span>
        <ChevronRight size={14} className="chev" />
      </summary>
      <div className="execution-steps">{children}</div>
    </details>
  )
}
function AssistantParts({
  pendingToolId,
  pendingToolIds,
}: {
  pendingToolId?: string
  pendingToolIds?: string[]
}) {
  const tree = useAuiState((s) => s.message.metadata.custom.tree as Tree | undefined)
  const groupBy = useMemo(
    () => (part: PartState) => {
      if (
        part.type === 'tool-call' &&
        (tree?.children.has(part.toolCallId) ||
          tree?.indices.get(part.toolCallId)?.length ||
          tree?.tools.get(part.toolCallId)?.outcome ||
          pendingToolIds?.includes(part.toolCallId))
      )
        return null
      return executionGroups(part)
    },
    [tree, pendingToolIds],
  )

  return (
    <ApprovalIds.Provider value={pendingToolIds || []}>
      <MessagePrimitive.GroupedParts groupBy={groupBy} indicator="never">
        {({ part, children }) => {
          if ('indices' in part)
            return (
              <ExecutionGroup group={part.type} indices={part.indices}>
                {children}
              </ExecutionGroup>
            )
          if (
            part.type === 'tool-call' &&
            (tree?.children.has(part.toolCallId) || part.toolCallId === pendingToolId)
          )
            return <></>
          return <MessagePartComponent components={assistantParts} />
        }}
      </MessagePrimitive.GroupedParts>
    </ApprovalIds.Provider>
  )
}

function SentAttachments() {
  return (
    <MessagePrimitive.Attachments>
      {({ attachment }) => {
        const image = attachment.content?.find((p) => p.type === 'image')?.image
        return (
          <AttachmentPrimitive.Root className="sent-file">
            {image && localImage.test(image) ? (
              <img src={image} className="user-image" alt={attachment.name} />
            ) : (
              <>
                <FileText size={15} />
                <AttachmentPrimitive.Name />
              </>
            )}
          </AttachmentPrimitive.Root>
        )
      }}
    </MessagePrimitive.Attachments>
  )
}

function MessageMenu({ children }: { children: ReactNode }) {
  return (
    <More.Root>
      <More.Trigger className="icon-btn message-more" aria-label="更多消息操作" title="更多消息操作">
        <Ellipsis />
      </More.Trigger>
      <More.Content className="popover message-menu" align="end" side="top" collisionPadding={10}>
        {children}
      </More.Content>
    </More.Root>
  )
}

function BranchInfo() {
  const question = useAuiState(
    (s) => s.thread.messages[s.message.role === 'user' ? s.message.index : s.message.index - 1],
  )
  const answer = useAuiState(
    (s) => s.thread.messages[s.message.role === 'user' ? s.message.index + 1 : s.message.index],
  )
  const previous = useAuiState((s) => s.thread.messages[s.message.index - (s.message.role === 'user' ? 1 : 2)])
  const current = answer?.metadata.custom.sessionId
  const origin = answer?.metadata.custom.originSessionId
  const prior = previous?.metadata.custom.sessionId
  const title = question?.parts.find((part) => part.type === 'text')?.text
  return (
    <Menu
      label="分支详情"
      className="branch-info"
      side="top"
      autoFocus
      button={
        <button className="branch-count" aria-label="分支详情">
          <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
        </button>
      }
    >
      {(close) => (
        <>
          <strong>
            当前分支 <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
          </strong>
          {typeof current === 'string' && (
            <p>
              当前会话 <code>{current}</code>
            </p>
          )}
          {typeof origin === 'string' ? (
            <p>
              来源会话 <code>{origin}</code>
            </p>
          ) : (
            typeof prior === 'string' &&
            prior !== current && (
              <p>
                上轮会话 <code>{prior}</code>
              </p>
            )
          )}
          {question?.role === 'user' && (
            <button
              className="menu-item"
              onClick={() => {
                close()
                window.dispatchEvent(new CustomEvent('cc:find', { detail: { messageId: question.id } }))
              }}
            >
              <ChevronRight size={15} />
              <span>回到起点提问{title ? ' · ' + title.slice(0, 60) : ''}</span>
            </button>
          )}
          <small>分支共享工作区，切换不会还原文件。</small>
        </>
      )}
    </Menu>
  )
}

function RetryAction({ retry }: { retry: boolean }) {
  const { reload, disabled } = useActionBarReload()
  const [confirm, setConfirm] = useState(false)
  const written = useAuiState(
    (s) =>
      (s.message.metadata.custom.turn as Turn | undefined)?.totals?.count ||
      s.message.parts.some(
        (p) =>
          p.type === 'tool-call' &&
          ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(p.toolName) &&
          !p.isError &&
          p.result !== undefined,
      ),
  )
  const label = retry ? '重试' : '在新分支中重新生成'
  return (
    <>
      <button
        className={retry ? 'retry' : 'icon-btn'}
        title={label}
        aria-label={label}
        disabled={disabled}
        onClick={() => (retry && written ? setConfirm(true) : reload())}
      >
        <RotateCcw />
        {retry && '重试'}
      </button>
      {confirm && (
        <Modal title="重新执行这一轮？" close={() => setConfirm(false)} className="retry-confirm">
          <p>这一轮已经修改了文件。新分支会使用当前工作区，之前的操作可能被重复执行。请先核对改动。</p>
          <div className="actions">
            <button className="secondary" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button
              className="primary"
              disabled={disabled}
              onClick={() => {
                setConfirm(false)
                reload()
              }}
            >
              仍然重试
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

async function copyMessage(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch (error) {
    window.prompt('剪贴板不可用，请手动复制这条消息', text)
    throw error // Keep assistant-ui's checkmark exclusive to successful writes.
  }
}

function MessageActions({ assistant, children }: { assistant: boolean; children?: ReactNode }) {
  const disabled = useAuiState((s) => s.thread.isDisabled)
  const hasText = useAuiState((s) => s.message.parts.some((p) => p.type === 'text' && !!p.text))
  const canEdit = useAuiState((s) => !s.thread.isDisabled && s.thread.capabilities.edit)
  const {
    copy,
    disabled: copyDisabled,
    isCopied: copied,
  } = useActionBarCopy({ copyToClipboard: copyMessage, copiedDuration: 1600 })
  const speaking = useAuiState((s) => !!s.message.speech)
  const isLast = useAuiState((s) => s.message.isLast)
  const retry = useAuiState((s) => s.message.status?.type === 'incomplete') && isLast
  return (
    <div className="message-actions">
      {!disabled && (
        <BranchPickerPrimitive.Root hideWhenSingleBranch className="branch-controls">
          <BranchPickerPrimitive.Previous className="icon-btn" title="上一个分支" aria-label="上一个分支">
            <ChevronLeft />
          </BranchPickerPrimitive.Previous>
          <BranchInfo />
          <BranchPickerPrimitive.Next className="icon-btn" title="下一个分支" aria-label="下一个分支">
            <ChevronRight />
          </BranchPickerPrimitive.Next>
        </BranchPickerPrimitive.Root>
      )}
      {/* Keep completed replies in place when a new run starts. Reload disables itself during the run. */}
      <ActionBarPrimitive.Root
        className="copy-action"
        data-speaking={speaking || undefined}
        hideWhenRunning={!assistant || isLast}
      >
        {hasText && (
          <>
            <button
              type="button"
              onClick={copy}
              disabled={copyDisabled}
              className={assistant ? 'icon-btn' : 'icon-btn extra-action'}
              aria-label="复制消息"
              title={copied ? '已复制' : '复制消息'}
            >
              {copied ? <Check /> : <Copy />}
            </button>
            {assistant && (
              <>
                <AuiIf condition={(s) => s.thread.capabilities.speech}>
                  {speaking ? (
                    <ActionBarPrimitive.StopSpeaking
                      className="icon-btn"
                      title="停止朗读"
                      aria-label="停止朗读"
                    >
                      <Square />
                    </ActionBarPrimitive.StopSpeaking>
                  ) : (
                    <ActionBarPrimitive.Speak className="icon-btn extra-action" title="朗读" aria-label="朗读">
                      <Volume2 />
                    </ActionBarPrimitive.Speak>
                  )}
                </AuiIf>
                <ActionBarPrimitive.ExportMarkdown
                  className="icon-btn extra-action"
                  title="导出本条回复为 Markdown"
                  aria-label="导出 Markdown"
                >
                  <Download />
                </ActionBarPrimitive.ExportMarkdown>
              </>
            )}
          </>
        )}
        {assistant ? (
          <AuiIf condition={(s) => !s.thread.isDisabled && s.thread.capabilities.reload}>
            <RetryAction retry={retry} />
          </AuiIf>
        ) : (
          canEdit && (
            <ActionBarPrimitive.Edit
              className="icon-btn extra-action"
              title="在新分支中编辑"
              aria-label="编辑消息"
            >
              <PencilLine />
            </ActionBarPrimitive.Edit>
          )
        )}
        {assistant && hasText && (
          <MessageMenu>
            <AuiIf condition={(s) => s.thread.capabilities.speech && !s.message.speech}>
              <More.Item asChild>
                <ActionBarPrimitive.Speak className="menu-item">
                  <Volume2 />
                  朗读
                </ActionBarPrimitive.Speak>
              </More.Item>
            </AuiIf>
            <More.Item asChild>
              <ActionBarPrimitive.ExportMarkdown className="menu-item" title="仅导出本条回复">
                <Download />
                导出 Markdown
              </ActionBarPrimitive.ExportMarkdown>
            </More.Item>
          </MessageMenu>
        )}
        {!assistant && (hasText || canEdit) && (
          <MessageMenu>
            {hasText && (
              <More.Item asChild>
                <button type="button" onClick={copy} disabled={copyDisabled} className="menu-item">
                  {copied ? <Check /> : <Copy />}
                  复制消息
                </button>
              </More.Item>
            )}
            {canEdit && (
              <More.Item asChild>
                <ActionBarPrimitive.Edit className="menu-item">
                  <PencilLine />
                  编辑消息
                </ActionBarPrimitive.Edit>
              </More.Item>
            )}
          </MessageMenu>
        )}
      </ActionBarPrimitive.Root>
      {children}
    </div>
  )
}

export function ChatMessage({
  pendingToolId,
  pendingToolIds,
  children,
}: {
  pendingToolId?: string
  pendingToolIds?: string[]
  children?: ReactNode
}) {
  const messageId = useAuiState((s) => s.message.id)
  const role = useAuiState((s) => s.message.role)
  const isLast = useAuiState((s) => s.message.isLast)
  const compacted = useAuiState((s) => s.message.metadata.custom.compacted)
  const hasSummary = useAuiState((s) => !!s.message.metadata.custom.compacted && s.message.parts.length > 0)
  if (compacted) {
    const label = (
      <>
        <FoldVertical size={15} />
        已压缩上下文
      </>
    )
    return (
      <MessagePrimitive.Root className="compact-boundary" data-message-id={messageId}>
        {hasSummary ? (
          <details>
            <summary>
              {label}
              <ChevronRight size={14} />
            </summary>
            <div>
              <MessagePrimitive.Parts />
            </div>
          </details>
        ) : (
          <span>{label}</span>
        )}
        {children}
      </MessagePrimitive.Root>
    )
  }
  const assistant = role === 'assistant'
  return (
    <MessagePrimitive.Root
      className={'message ' + role}
      data-last={isLast || undefined}
      data-message-id={messageId}
      role="article"
      aria-label={assistant ? '助手回复' : '用户消息'}
    >
      <div className="message-body">
        <MessagePrimitive.Quote>
          {({ text }) => <blockquote className="quote-sent">{text}</blockquote>}
        </MessagePrimitive.Quote>
        {role === 'user' && <SentAttachments />}
        {assistant ? (
          <AssistantParts
            pendingToolId={isLast ? pendingToolId : undefined}
            pendingToolIds={isLast ? pendingToolIds : undefined}
          />
        ) : (
          <MessagePrimitive.Parts components={userParts} />
        )}
      </div>
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="problem">
          <ErrorPrimitive.Message />
        </ErrorPrimitive.Root>
      </MessagePrimitive.Error>
      <MessageActions assistant={assistant}>{children}</MessageActions>
    </MessagePrimitive.Root>
  )
}

export function EditComposer({ submitMode = 'enter' }: { submitMode?: Preferences['sendKey'] }) {
  return (
    <MessagePrimitive.Root className="message user">
      <ComposerPrimitive.Root className="composer edit-composer">
        <DraftQuote />
        <div className="attachments">
          <ComposerPrimitive.Attachments>{() => <DraftAttachment />}</ComposerPrimitive.Attachments>
        </div>
        <ComposerPrimitive.Input
          autoFocus
          minRows={2}
          maxRows={8}
          submitMode={submitMode}
          aria-label="编辑消息内容"
          addAttachmentOnPaste={false}
        />
        <div className="actions">
          <small>将创建新分支，已修改的文件不会回退。</small>
          <ComposerPrimitive.Cancel className="secondary">取消编辑</ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send className="primary">保存并发送</ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  )
}

type Baseline = { kind: 'loading' | 'unknown' | 'missing' } | { kind: 'text'; content: string }
function useBaseline(item: PermissionEvent): Baseline | undefined {
  const workspace = useContext(MessageWorkspace)
  const needed = item.name === 'Write' || (item.name === 'Edit' && item.input.replace_all === true)
  const target =
    needed &&
    workspace &&
    typeof item.input.file_path === 'string' &&
    projectPath(workspace.path, item.input.file_path, true)
  const url =
    target && workspace
      ? 'files/preview?' + new URLSearchParams({ project: workspace.id, path: target.path, approval: '1' })
      : ''
  const [result, setResult] = useState<{ id: string; data: Baseline }>()
  const id = item.requestId + url
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    api<FilePreview | { kind: 'missing' }>(url, undefined, undefined, controller.signal)
      .then((file) => {
        if (!controller.signal.aborted)
          setResult({
            id,
            data:
              file.kind === 'missing'
                ? file
                : file.kind === 'text' && !file.truncated
                  ? { kind: 'text', content: file.content }
                  : { kind: 'unknown' },
          })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ id, data: { kind: 'unknown' } })
      })
    return () => controller.abort()
  }, [url, id])
  if (!needed) return
  if (!url) return { kind: 'unknown' }
  return result?.id === id ? result.data : { kind: 'loading' }
}

function MatchReview({ text, needle, path }: { text: string; needle: string; path: string }) {
  const [current, setCurrent] = useState(0)
  const matches = useMemo(() => replacementPositions(text, needle), [text, needle])
  const match = matches[current]
  if (!match) return <p className="error">现有内容中未找到完全匹配的文本，请核对后再批准。</p>
  const end = match.start + needle.length
  return (
    <div className="match-review">
      <div>
        <strong>
          匹配 {current + 1} / {matches.length}
        </strong>
        <FileLink value={path} literal line={match.line}>
          第 {match.line} 行 · 第 {match.column} 列
        </FileLink>
        <button aria-label="上一处匹配" disabled={!current} onClick={() => setCurrent(current - 1)}>
          <ChevronLeft size={16} />
        </button>
        <button
          aria-label="下一处匹配"
          disabled={current === matches.length - 1}
          onClick={() => setCurrent(current + 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <pre key={current}>
        {match.start > 70 ? '…' : ''}
        {text.slice(Math.max(0, match.start - 70), match.start)}
        <mark>{needle}</mark>
        {text.slice(end, end + 70)}
        {end + 70 < text.length ? '…' : ''}
      </pre>
    </div>
  )
}

function McpDetails({ name }: { name: string }) {
  const mcp = mcpName(name)
  return (
    mcp && (
      <div className="mcp-details">
        <span>服务</span>
        <code>{mcp.service}</code>
        <span>操作</span>
        <code>{mcp.action}</code>
        <CopyText text={name} />
      </div>
    )
  )
}

function ReviewPreview({ item: { name, input }, baseline }: { item: PermissionEvent; baseline?: Baseline }) {
  const path = String(input.file_path ?? '')
  if (name === 'Write' && baseline?.kind === 'text' && typeof input.content === 'string') {
    return (
      <>
        <p>
          {baseline.content === input.content ? '文件已存在，内容相同。' : '覆盖现有文件 · 以下为审批时的差异'}
        </p>
        <EditDiff path={path} before={baseline.content} after={input.content} all={false} />
      </>
    )
  }
  return (
    <>
      {baseline &&
        (baseline.kind === 'text' && typeof input.old_string === 'string' ? (
          <MatchReview text={baseline.content} path={path} needle={input.old_string} />
        ) : (
          <p>
            {baseline.kind === 'loading'
              ? '正在核对现有内容…'
              : baseline.kind === 'missing'
                ? name === 'Write'
                  ? '新建文件'
                  : '未找到目标文件，无法核对匹配项。'
                : '现有内容未核对，请确认路径和写入范围。'}
          </p>
        ))}
      <ToolBody name={name} input={input} />
    </>
  )
}

function PendingItems({ queue }: { queue: PermissionEvent[] }) {
  return (
    <ol className="review-queue">
      {queue.map(({ name, input, requestId }, i) => {
        const object = input.file_path ?? input.command ?? input.url ?? input.description ?? input.query
        return (
          <li key={requestId}>
            <b>
              {i === 0 ? '当前 · ' : ''}
              {name}
            </b>
            {typeof object === 'string' && <code>{object}</code>}
          </li>
        )
      })}
    </ol>
  )
}

function approvalTitle({ name, input }: PermissionEvent) {
  const file = typeof input.file_path === 'string' ? input.file_path.split(/[\\/]/).at(-1) : ''
  if (mcpName(name)) return '允许调用 MCP 工具吗？'
  if (name === 'Edit' && file) return '允许修改 ' + file + ' 吗？'
  if (name === 'Write' && file) return '允许写入 ' + file + ' 吗？'
  if (name === 'Bash') return '允许执行这条命令吗？'
  if (name === 'ExitPlanMode') return '是否批准执行此计划？'
  return '允许使用 ' + name + ' 吗？'
}
type Question = { question: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }
export function Approval({
  item,
  runId,
  count,
  queue = [item],
  onApproved,
  stop,
}: {
  stop: () => void
  item: PermissionEvent
  runId: string
  count: number
  queue?: PermissionEvent[]
  onApproved: () => void
}) {
  const baseline = useBaseline(item)
  const review = useRef<HTMLElement>(null)
  const [showQueue, setShowQueue] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [feedback, setFeedback] = useState('')
  const [raw, setRaw] = useState(false)
  const [commenting, setCommenting] = useState(false)
  const questions: Question[] =
    item.name === 'AskUserQuestion' && Array.isArray(item.input.questions) ? item.input.questions : []
  const plan = item.name === 'ExitPlanMode'
  const answers = Object.fromEntries(
    questions.map(({ question: q }, index) => [
      q,
      [...(selected[index] || []), custom[index]?.trim()].filter(Boolean).join(', '),
    ]),
  )
  const unanswered = questions.filter(({ question }) => !answers[question])
  const firstUnanswered = questions.indexOf(unanswered[0])
  function jumpQuestion() {
    const field = review.current?.querySelectorAll('fieldset')[firstUnanswered]
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'start' })
  }
  async function decide(allow: boolean) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      await api('claude/permission', {
        runId,
        requestId: item.requestId,
        allow,
        answers: allow && questions.length ? answers : undefined,
        skip: !allow && questions.length ? true : undefined,
        message: allow || questions.length ? undefined : feedback,
      } satisfies Decision)
      if (allow && plan) onApproved()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  const preview = ['Edit', 'Write', 'Bash', 'ExitPlanMode'].includes(item.name)
  const title = questions.length ? 'Claude 需要你的选择' : approvalTitle(item)
  const mcp = mcpName(item.name)
  const multiple = questions.length > 1
  const planFeedback = plan && (commenting || !!feedback.trim())
  function closeFeedback() {
    setCommenting(false)
    review.current?.querySelector<HTMLButtonElement>('.review-note')?.focus()
  }
  return (
    <section
      className="approval"
      aria-label={title}
      ref={review}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        e.preventDefault()
        if (commenting) closeFeedback()
        else if (showQueue) setShowQueue(false)
        else if (raw) setRaw(false)
        else if (e.target instanceof HTMLInputElement) e.target.blur()
      }}
    >
      <header>
        {questions.length ? <CircleHelp /> : <ShieldCheck />}
        <h3 title={title} aria-live="polite">
          {title}
        </h3>
        {multiple && (
          <small role="status">
            已答 {questions.length - unanswered.length}/{questions.length}
          </small>
        )}
        {count > 1 && (
          <button
            className="review-queue-trigger"
            aria-expanded={showQueue}
            onClick={() => {
              setShowQueue(!showQueue)
              const details = review.current?.querySelector('.approval-details')
              if (details) details.scrollTop = 0
            }}
          >
            待确认 {count} 项<ChevronRight size={14} />
          </button>
        )}
        {preview && (
          <button
            className="review-params"
            aria-expanded={raw}
            onClick={() => {
              setCommenting(false)
              setRaw(!raw)
            }}
          >
            {raw ? '返回预览' : '查看参数'}
            <ChevronRight size={14} />
          </button>
        )}
      </header>
      <div className="approval-details" key={raw ? 'params' : 'preview'}>
        {showQueue && <PendingItems queue={queue} />}
        {mcp && <McpDetails name={item.name} />}
        {item.reason && <p>{item.reason}</p>}
        {questions.length ? (
          questions.map(({ question: q, options, multiSelect }, index) => (
            <fieldset key={index} tabIndex={-1}>
              <legend>
                {multiple && index + 1 + '. '}
                {q}
                {multiSelect && <small>（可多选）</small>}
              </legend>
              {options?.map(({ label, description }) => (
                <label className="answer" key={label}>
                  <input
                    name={'answer-' + index}
                    type={multiSelect ? 'checkbox' : 'radio'}
                    checked={!!selected[index]?.includes(label)}
                    onChange={(e) => {
                      setSelected({
                        ...selected,
                        [index]: multiSelect
                          ? e.target.checked
                            ? [...(selected[index] || []), label]
                            : selected[index].filter((v) => v !== label)
                          : [label],
                      })
                      if (!multiSelect) setCustom({ ...custom, [index]: '' })
                    }}
                  />
                  <div>
                    {label}
                    <small>{description}</small>
                  </div>
                </label>
              ))}
              <input
                className="field"
                placeholder="其他回答…"
                aria-label={q + ' · 其他回答'}
                value={custom[index] || ''}
                onChange={(e) => {
                  setCustom({ ...custom, [index]: e.target.value })
                  if (!multiSelect) setSelected({ ...selected, [index]: [] })
                }}
              />
            </fieldset>
          ))
        ) : mcp ? (
          <details className="mcp-parameters" open>
            <summary>
              调用参数 <ChevronRight size={14} />
            </summary>
            <pre>{JSON.stringify(item.input, null, 2)}</pre>
          </details>
        ) : raw || !preview ? (
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
        ) : (
          <ReviewPreview item={item} baseline={baseline} />
        )}
        {commenting && (
          <textarea
            autoFocus
            rows={2}
            maxLength={100000}
            className="field"
            aria-label={plan ? '计划修改意见' : '拒绝时给 Claude 的反馈'}
            placeholder={plan ? '说明需要修改的地方…' : '拒绝时给 Claude 的反馈（可选）'}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
        )}
      </div>
      {plan && (
        <small className="plan-mode">
          {planFeedback
            ? '提交修改会拒绝本次执行，并将意见发给 Claude。'
            : '批准后将以默认权限执行，需要确认的操作仍会询问。'}
        </small>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="review-actions">
        <button className="review-stop" onClick={stop}>
          <Square size={14} />
          停止任务
        </button>
        {multiple && unanswered.length > 0 && (
          <button className="jump-question" onClick={jumpQuestion}>
            剩 {unanswered.length} 题 · 去回答
            <ChevronRight size={14} />
          </button>
        )}
        {!questions.length && (
          <button className="review-note" aria-expanded={commenting} onClick={() => setCommenting(!commenting)}>
            <MessageSquarePlus size={15} />
            {commenting ? '收起反馈' : feedback ? '编辑反馈' : plan ? '提出修改' : '添加反馈'}
          </button>
        )}
        {planFeedback ? (
          <button
            className="secondary"
            disabled={busy}
            onClick={() => {
              setFeedback('')
              closeFeedback()
            }}
          >
            取消修改
          </button>
        ) : (
          <button className="secondary" disabled={busy} onClick={() => decide(false)}>
            {questions.length ? '跳过' : '拒绝'}
          </button>
        )}
        <button
          className="primary"
          disabled={busy || !!unanswered.length || (planFeedback && !feedback.trim())}
          onClick={() => decide(!planFeedback)}
        >
          {questions.length ? '提交' : planFeedback ? '提交修改' : plan ? '批准计划' : '允许一次'}
        </button>
      </div>
    </section>
  )
}
