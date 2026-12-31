import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAui, useAuiState, type MessageState } from '@assistant-ui/react'
import { MessageByIndexProvider } from '@assistant-ui/core/react'
import { ChevronDown, ChevronUp, Search, Undo2 } from 'lucide-react'
import type { PermissionEvent } from '../shared/claude'
import type { ClaudeOptions } from './claudeRuntime'
import { ChatMessage, EditComposer } from './Messages'
import { TurnSummary } from './TurnSummary'
import { Modal } from './ui'
import { historyWindow, fileReferences, type toolTree } from './messageUtils'

type Props = { options: ClaudeOptions; permissions: PermissionEvent[] }
type Anchor = { id: string; offset: number }
const locations = new Map<string, Anchor>()
const categories = ['全部', '提问', '文件', '失败'] as const
type Category = (typeof categories)[number]

function findIn(messages: readonly MessageState[], category: Category, query: string) {
  const hits: { id: string; category: string; excerpt: string; toolId?: string }[] = []
  const needle = query.trim().toLowerCase()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    const tree = message.metadata.custom.tree as ReturnType<typeof toolTree> | undefined
    function match(kind: string, value: string, toolId?: string) {
      if (!value || (category !== '全部' && category !== kind)) return
      const at = value.toLowerCase().indexOf(needle)
      if (at < 0) return
      const start = Math.max(0, at - 36)
      hits.push({
        id: message.id,
        category: kind,
        excerpt: (start ? '…' : '') + value.slice(start, start + 160),
        toolId,
      })
    }
    if (message.status?.type === 'incomplete' && message.status.reason === 'error')
      match('失败', String(message.status.error || '执行失败'))
    for (const part of message.parts) {
      if (part.type === 'text') {
        match(message.role === 'user' ? '提问' : '回复', part.text)
        if (category === '文件') for (const { value } of fileReferences(part.text)) match('文件', value)
      }
      if (part.type === 'tool-call') {
        if (typeof part.args.file_path === 'string') match('文件', part.args.file_path, part.toolCallId)
        const outcome = tree?.tools.get(part.toolCallId)?.outcome
        if (outcome)
          match(
            { denied: '拒绝', skipped: '跳过', stopped: '停止', unknown: '待核对' }[outcome],
            part.toolName,
            part.toolCallId,
          )
        else if (part.isError)
          match('失败', part.toolName + ' · ' + String(part.result ?? '未完成'), part.toolCallId)
        else if (needle && typeof part.args.command === 'string')
          match('命令', part.args.command, part.toolCallId)
      }
    }
  }
  return hits
}

function HistorySearch({
  close,
  jump,
  initialQuery,
}: {
  close: () => void
  jump: (messageId: string, toolId?: string) => void
  initialQuery: string
}) {
  const [category, setCategory] = useState<Category>('全部')
  const [query, setQuery] = useState(initialQuery)
  const [limit, setLimit] = useState(40)
  const messages = useAuiState((s) => s.thread.messages)
  const hits = useMemo(() => findIn(messages, category, query), [messages, category, query])
  return (
    <Modal title="本对话查找" close={close} className="history-find">
      <label className="search">
        <Search size={16} />
        <input
          autoFocus
          type="search"
          aria-label="查找本对话"
          placeholder="搜索本对话…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setLimit(40)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && hits[0])
              jump(hits[0].id, hits[0].toolId)
          }}
        />
      </label>
      <div className="find-filters">
        {categories.map((kind) => (
          <button
            key={kind}
            aria-pressed={category === kind}
            onClick={() => {
              setCategory(kind)
              setLimit(40)
            }}
          >
            {kind}
          </button>
        ))}
        <small role="status">{hits.length} 项</small>
      </div>
      <div className="find-hits" key={query + category}>
        {hits.slice(0, limit).map((hit, i) => (
          <button key={i} onClick={() => jump(hit.id, hit.toolId)}>
            <small className={hit.category === '失败' ? 'error' : ''}>{hit.category}</small>
            <span>{hit.excerpt}</span>
          </button>
        ))}
        {!hits.length && <p className="quiet">本对话没有匹配记录，试试其他关键词或分类。</p>}
        {hits.length > limit && (
          <button className="find-more" onClick={() => setLimit(limit + 40)}>
            显示更多结果
          </button>
        )}
      </div>
    </Modal>
  )
}

const HistoryRow = memo(function HistoryRow({ options, permissions }: Props) {
  const edit = useAuiState((s) => s.message.composer.isEditing)
  const assistant = useAuiState((s) => s.message.role === 'assistant')
  if (edit) return <EditComposer submitMode={options.prefs.sendKey} />
  return (
    <ChatMessage pendingToolId={permissions[0]?.toolId} pendingToolIds={permissions.map((item) => item.toolId)}>
      {assistant && (
        <TurnSummary
          showStats={options.prefs.showStats}
          openChange={options.openChange}
          pricing={options.pricing}
          editPricing={options.editPricing}
        />
      )}
    </ChatMessage>
  )
})

function readAnchor(viewport: HTMLElement): Anchor | undefined {
  const top = viewport.getBoundingClientRect().top
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom > top) return { id: row.dataset.messageId!, offset: rect.top - top }
  }
}

function restore(viewport: HTMLElement, anchor: Anchor, toolId?: string) {
  let target = viewport.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(anchor.id) + '"]')
  if (!target) return
  if (toolId) {
    const tool = target.querySelector<HTMLElement>('[data-tool-id="' + CSS.escape(toolId) + '"]')
    if (tool) {
      target = tool
      let details = tool.closest('details')
      while (details) {
        details.open = true
        details = details.parentElement?.closest('details') ?? null
      }
    }
  }
  viewport.scrollTop +=
    target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset
  return target
}

// Keep all messages in assistant-ui's store for branching, selection and cost
// calculations. Limit expensive part renderers to the current range of turns.
export function ThreadHistory(props: Props) {
  const aui = useAui()
  const count = useAuiState((s) => s.thread.messages.length)
  const tail = useAuiState((s) => s.thread.messages.at(-1)?.id)
  const session = useAuiState((s) => s.thread.messages.at(-1)?.metadata.custom.sessionId as string | undefined)
  const key = props.options.project + ':' + (session || props.options.initial || '')
  const [page, setPage] = useState<{ start: number; end?: number }>()
  const marker = useRef<HTMLSpanElement>(null)
  const [search, setSearch] = useState(false)
  const [initialQuery, setInitialQuery] = useState('')
  const [back, setBack] = useState<Anchor>()
  const [move, setMove] = useState<{ at?: Anchor; toolId?: string; highlight?: boolean; initial?: boolean }>()
  const pendingId = useRef('')
  const initial = useRef(true)
  const viewport = useCallback(() => marker.current?.closest<HTMLElement>('.viewport'), [])
  const range = useMemo(() => {
    const messages = aui.thread.getState().messages
    if (page && page.start < count) return { start: page.start, end: Math.min(page.end ?? count, count) }
    const previous = locations.get(key)
    const index = previous ? messages.findIndex((message) => message.id === previous.id) : -1
    return historyWindow(messages, index < 0 ? count - 1 : index)
  }, [aui, count, page, key])

  const jump = useCallback(
    (messageId: string, toolId?: string, returnTo?: Anchor, onLoad = false) => {
      const messages = aui.thread.getState().messages
      if (!messages.length) {
        pendingId.current = messageId
        return
      }
      const index = messages.findIndex((message) => message.id === messageId)
      if (index < 0) {
        setSearch(true)
        return
      }
      const view = viewport()
      setBack(returnTo || !view || onLoad ? undefined : readAnchor(view))
      setSearch(false)
      setInitialQuery('')
      const next = historyWindow(messages, index)
      setPage({ start: next.start, end: next.end === messages.length ? undefined : next.end })
      setMove({ at: returnTo ?? { id: messageId, offset: 44 }, toolId, highlight: !returnTo, initial: onLoad })
    },
    [aui, viewport],
  )

  useEffect(() => {
    function find(event: Event) {
      const id = (event as CustomEvent<{ messageId?: string }>).detail?.messageId
      if (id) jump(id)
      else setSearch(true)
    }
    window.addEventListener('cc:find', find)
    return () => window.removeEventListener('cc:find', find)
  }, [jump])

  useLayoutEffect(() => {
    if (!count) return
    if (initial.current) {
      initial.current = false
      const at = locations.get(key)
      const point = props.options.focusPoint
      if (point && props.options.initial === point.from) {
        // Locally composed questions get different IDs when read back from the CLI.
        const questions = aui.thread.getState().messages.filter((m) => m.role === 'user')
        const matches = questions.filter(
          (m) =>
            point.title &&
            m.parts
              .map((p) => (p.type === 'text' ? p.text : ''))
              .join('\n')
              .trim()
              .startsWith(point.title),
        )
        const byIndex = questions[point.ordinal]
        const found =
          questions.find((m) => m.id === point.messageId) ??
          (matches.includes(byIndex) ? byIndex : matches.length === 1 ? matches[0] : undefined)
        if (found) jump(found.id, undefined, undefined, true)
        else {
          setInitialQuery(point.title)
          setSearch(true)
        }
      } else if (pendingId.current) jump(pendingId.current)
      else {
        setPage({ start: range.start, end: range.end === count ? undefined : range.end })
        if (at) setMove({ at, initial: true })
      }
    } else if (aui.thread.getState().isRunning || (page && page.start >= count)) {
      setPage({ start: historyWindow(aui.thread.getState().messages, count - 1).start })
      setBack(undefined)
    }
  }, [count, tail])

  useLayoutEffect(() => {
    const view = viewport()
    if (!view || !move) return
    const apply = () => {
      if (move.at) return restore(view, move.at, move.toolId)
      view.scrollTop = view.scrollHeight
    }
    apply()
    let handle = 0
    const finish = () => {
      const target = apply()
      if (target && move.highlight && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        target.animate([{ backgroundColor: 'var(--tint)' }, { backgroundColor: 'transparent' }], {
          duration: 1200,
        })
      }
      setMove(undefined)
    }
    // assistant-ui schedules its initial bottom alignment on the first frame.
    // An explicitly saved reading position takes precedence once it settles.
    handle = requestAnimationFrame(
      move.initial
        ? () => {
            handle = requestAnimationFrame(finish)
          }
        : finish,
    )
    return () => cancelAnimationFrame(handle)
  }, [move, viewport])

  useLayoutEffect(() => {
    const view = viewport()
    if (!view || !count || !(session || props.options.initial)) return
    let frame = 0
    const remember = () => {
      frame = 0
      if (!view.isConnected || !view.clientHeight) return
      if (range.end === count && view.scrollHeight - view.clientHeight - view.scrollTop < 10) {
        locations.delete(key)
        return
      }
      const at = readAnchor(view)
      if (!at) return
      locations.set(key, at)
      if (locations.size > 80) locations.delete(locations.keys().next().value!)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(remember)
    }
    view.addEventListener('scroll', onScroll)
    return () => {
      view.removeEventListener('scroll', onScroll)
      if (frame) {
        cancelAnimationFrame(frame)
        remember()
      }
    }
  }, [key, viewport, count, range.end])

  const latest = useCallback(() => {
    const messages = aui.thread.getState().messages
    setPage({ start: historyWindow(messages, messages.length - 1).start })
    setBack(undefined)
    setMove({})
  }, [aui])
  useEffect(() => {
    if (range.end >= count) return
    const button = viewport()?.closest('.thread')?.querySelector('.scroll-bottom')
    button?.addEventListener('click', latest)
    return () => button?.removeEventListener('click', latest)
  }, [range.end, count, viewport, latest])
  function more(earlier: boolean) {
    const view = viewport()
    const messages = aui.thread.getState().messages
    if (earlier) {
      setMove({ at: view ? readAnchor(view) : undefined })
      setPage({
        start: historyWindow(messages.slice(0, range.start), range.start - 1).start,
        end: range.end === count ? undefined : range.end,
      })
    } else {
      const end = range.end + historyWindow(messages.slice(range.end), 0).end
      setPage({ start: range.start, end: end === count ? undefined : end })
    }
  }

  return (
    <>
      <span hidden ref={marker} />
      {search && (
        <HistorySearch
          initialQuery={initialQuery}
          close={() => {
            setSearch(false)
            setInitialQuery('')
          }}
          jump={jump}
        />
      )}
      {back && (
        <div className="history-back">
          <button onClick={() => jump(back.id, undefined, back)}>
            <Undo2 size={14} />
            返回阅读位置
          </button>
        </div>
      )}
      {range.start > 0 && (
        <div className="history-page">
          <button onClick={() => more(true)}>
            <ChevronUp size={14} />
            加载更早的对话
          </button>
        </div>
      )}
      {Array.from({ length: range.end - range.start }, (_, i) => {
        const index = i + range.start
        return (
          <MessageByIndexProvider key={index} index={index}>
            <HistoryRow {...props} />
          </MessageByIndexProvider>
        )
      })}
      {range.end < count && (
        <div className="history-page">
          <button onClick={() => more(false)}>
            加载后续对话
            <ChevronDown size={14} />
          </button>
          <button onClick={latest}>回到最新</button>
        </div>
      )}
    </>
  )
}
