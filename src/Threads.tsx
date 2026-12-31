import { createContext, memo, useContext, useId, useMemo, useRef, useLayoutEffect, type ReactNode } from 'react'
import { ThreadListItemByIndexProvider } from '@assistant-ui/core/react'
import {
  ThreadListPrimitive as List,
  ThreadListItemPrimitive as Item,
  ThreadListItemMorePrimitive as More,
  useAui,
  useAuiState,
  type ExternalStoreThreadListAdapter,
} from '@assistant-ui/react'
import {
  Archive,
  Search,
  Copy,
  ArchiveRestore,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderOpen,
  GitFork,
  MessageSquare,
  PencilLine,
  Pin,
} from 'lucide-react'
import type { Recent } from '../shared/workspace'
import { relativeTime } from './ui'

type Row = Recent & { shortId?: string; detail?: string; snippet?: string }
type Source = {
  sessions: Recent[]
  active?: Recent
  selection: number
  pinned: string[]
  fresh: () => void
  select: (s: Recent) => void
  patch: (s: Recent, change: { archived?: boolean; title?: string }) => Promise<void>
}
function indexThreads(source: Pick<Source, 'sessions' | 'selection' | 'active' | 'pinned'>) {
  // A Claude session id arrives *after* the first send and can change on a
  // branch switch. Keep the runtime id fixed until a different thread is opened.
  const threadId = 'view-' + source.selection
  const idOf = (s: Recent) => (s.id === source.active?.id ? threadId : s.id)
  const sessions = new Map(source.sessions.map((s) => [idOf(s), s]))
  if (source.active && !sessions.has(threadId)) sessions.set(threadId, source.active)
  // CLI forks can inherit their source's custom title. Disambiguate them in
  // the UI without renaming any transcripts on disk.
  const titleKey = (s: Recent) => s.project.id + ':' + s.title
  const counts = new Map<string, number>()
  for (const s of sessions.values()) {
    const key = titleKey(s)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const rows: Row[] = Array.from(sessions.values(), (s) => {
    if (counts.get(titleKey(s)) === 1) return s
    const date = new Date(s.updatedAt).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    return { ...s, shortId: s.id.slice(0, 6), detail: [date, s.branch].filter(Boolean).join(' · ') }
  })
  const pinned = new Set(source.pinned)
  const regular = rows
    .filter((s) => !s.archived)
    .sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || b.updatedAt - a.updatedAt)
  const archived = rows.filter((s) => s.archived)
  const data = (s: Recent) => ({ id: idOf(s), title: s.title, remoteId: s.id, externalId: s.project.id })
  return {
    sessions,
    regular,
    archived,
    idOf,
    threadId,
    threads: regular.map((s) => ({ ...data(s), status: 'regular' as const })),
    archivedThreads: archived.map((s) => ({ ...data(s), status: 'archived' as const })),
  }
}
export function useThreadList(source: Source) {
  // Stable arrays let assistant-ui skip rebuilding every thread on status updates.
  // Keep callbacks outside the memo so they always see the current permissions and drafts.
  const { sessions: rows, selection, active, pinned } = source
  const { sessions, regular, archived, idOf, threadId, threads, archivedThreads } = useMemo(
    () => indexThreads({ sessions: rows, selection, active, pinned }),
    [rows, selection, active, pinned],
  )
  const patch = (id: string, change: { archived?: boolean; title?: string }) => {
    const row = sessions.get(id)
    if (row) return source.patch(row, change)
  }
  const adapter: ExternalStoreThreadListAdapter = {
    threadId,
    threads,
    archivedThreads,
    onSwitchToThread: (id) => {
      const row = sessions.get(id)
      if (row) source.select(row)
    },
    onSwitchToNewThread: source.fresh,
    onRename: (id, title) => patch(id, { title }),
    onArchive: (id) => patch(id, { archived: true }),
    onUnarchive: (id) => patch(id, { archived: false }),
  }
  return { adapter, regular, archived, idOf }
}
type Actions = {
  pinned: boolean
  current: boolean
  disabled: boolean
  onPin: () => void
  onRename: () => void
  onFork: () => void
  onProject: () => void
  find?: () => void
  copy: () => void
  parent?: { title: string; back: () => void }
  draft?: boolean
  signal?: string
}
type MenuProps = { header: true; actions: Actions } | { header?: false; row: Recent }
const RecentActions = createContext<((row: Recent) => Actions) | null>(null)
export function ThreadMenu(props: MenuProps) {
  const { header } = props
  const label = header ? '当前会话操作' : '更多会话操作'
  return (
    <More.Root sharedFocusGroup={!header}>
      <More.Trigger className="icon-btn" title={label} aria-label={label}>
        <Ellipsis />
      </More.Trigger>
      <More.Content
        className="popover thread-menu"
        align={header ? 'end' : 'start'}
        collisionPadding={12}
        sideOffset={6}
      >
        <ThreadMenuItems {...props} />
      </More.Content>
    </More.Root>
  )
}
// Only an open menu subscribes to changing action callbacks. Closed rows can
// skip renders without retaining an old project, busy flag or selection.
function ThreadMenuItems(props: MenuProps) {
  const menu = useContext(RecentActions)
  const a = props.header ? props.actions : menu!(props.row)
  const { header } = props
  return (
    <>
      {header && a.find && (
        <More.Item className="menu-item" onSelect={a.find}>
          <Search />
          本对话查找
        </More.Item>
      )}
      {header && a.parent && (
        <More.Item disabled={a.disabled} className="menu-item" onSelect={a.parent.back}>
          <GitFork />
          <span>
            返回父会话<small>{a.parent.title} · 文件不会回滚</small>
          </span>
        </More.Item>
      )}
      <More.Item className="menu-item" onSelect={a.onPin}>
        <Pin />
        {a.pinned ? '取消置顶' : '置顶对话'}
      </More.Item>
      {a.current ? (
        <>
          <More.Item className="menu-item" disabled={a.disabled} onSelect={a.onRename}>
            <PencilLine />
            重命名
          </More.Item>
          <More.Item className="menu-item" disabled={a.disabled} onSelect={a.onFork}>
            <GitFork />
            创建分支
          </More.Item>
          <More.Item asChild disabled={a.disabled}>
            <Item.Archive disabled={a.disabled} className="menu-item">
              <Archive />
              归档
            </Item.Archive>
          </More.Item>
        </>
      ) : (
        <More.Item className="menu-item" onSelect={a.onProject}>
          <FolderOpen />
          打开所在项目
        </More.Item>
      )}
      <More.Item className="menu-item" onSelect={a.copy}>
        <Copy />
        复制会话 ID
      </More.Item>
    </>
  )
}

type RecentRowProps = {
  row: Row
  projectName: string
  onSelect: () => void
  time: string
} & Pick<Actions, 'pinned' | 'draft' | 'signal'>

// Inserting a new thread shifts all indices, but does not change the other rows' content.
const RecentRow = memo(function RecentRow({ index, ...props }: RecentRowProps & { index: number }) {
  return (
    <ThreadListItemByIndexProvider index={index} archived={false}>
      <RecentContent {...props} />
    </ThreadListItemByIndexProvider>
  )
})
const RecentContent = memo(function RecentContent({
  row,
  projectName,
  onSelect,
  pinned,
  draft,
  signal,
  time,
}: RecentRowProps) {
  return (
    <Item.Root className="recent" data-session-id={row.id}>
      <Item.Trigger
        onClick={onSelect}
        className="recent-open"
        title={[row.project.name, row.title, row.detail, row.shortId].filter(Boolean).join(' · ')}
      >
        {pinned && <Pin size={13} />}
        <span>
          <Item.Title />
          {projectName ? (
            <small className="recent-project">
              <Folder size={12} aria-hidden="true" />
              <span>{projectName}</span>
              {row.shortId && <span className="session-id">· {row.shortId}</span>}
            </small>
          ) : (
            row.detail && <small>{row.detail}</small>
          )}
        </span>
        <time data-state={signal || draft || undefined}>{signal || (draft ? '草稿' : time)}</time>
      </Item.Trigger>
      <ThreadMenu row={row} />
    </Item.Root>
  )
})

export function RecentList({
  group,
  folded,
  onToggle,
  title,
  rows,
  idOf,
  menu,
  onSelect,
  activeId,
  more,
  notices,
}: {
  group: 'project' | 'all'
  folded: boolean
  onToggle: () => void
  title: string
  rows: Row[]
  idOf: (s: Recent) => string
  menu: (s: Recent) => Actions
  onSelect: () => void
  activeId?: string
  more?: () => void
  notices?: ReactNode
}) {
  const history = useRef<HTMLDivElement>(null)
  const sectionId = useId()
  const sectionLabel = group === 'project' ? title + '对话' : title
  // Both sections share the same assistant-ui thread indices.
  const ids = useAuiState((s) => s.threads.threadIds)
  const positions = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids])
  const activeIndex = activeId ? rows.findIndex((row) => row.id === activeId) : -1
  useLayoutEffect(() => {
    if (folded || activeIndex < 0) return
    const frame = requestAnimationFrame(() =>
      history.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [activeId, activeIndex, folded])
  return (
    <List.Root
      className="history"
      role="region"
      aria-label={sectionLabel}
      data-group={group}
      data-folded={folded || undefined}
    >
      <div className="recents-head">
        <button
          className="history-title"
          type="button"
          aria-label={(folded ? '展开' : '折叠') + sectionLabel}
          aria-expanded={!folded}
          aria-controls={sectionId}
          onClick={() => {
            onToggle()
            if (folded && group === 'all') {
              requestAnimationFrame(() =>
                history.current?.firstElementChild?.scrollIntoView({ block: 'nearest' }),
              )
            }
          }}
        >
          {title}
          <ChevronDown aria-hidden="true" />
        </button>
      </div>
      {notices}
      <div id={sectionId} className="history-scroll" hidden={folded} ref={history}>
        <RecentActions.Provider value={menu}>
          {!folded &&
            rows.map((row) => {
              const index = positions.get(idOf(row))
              if (index == null) return null
              const { pinned, signal, draft } = menu(row)
              return (
                <RecentRow
                  key={row.id}
                  index={index}
                  row={row}
                  projectName={group === 'all' ? row.project.name : ''}
                  onSelect={onSelect}
                  pinned={pinned}
                  signal={signal}
                  draft={draft}
                  time={relativeTime(row.updatedAt)}
                />
              )
            })}
        </RecentActions.Provider>
        {!rows.length && (
          <div className="history-empty">{group === 'project' ? '当前项目暂无对话' : '暂无对话'}</div>
        )}
        {more && (
          <button className="more" onClick={more}>
            加载更早的项目记录
          </button>
        )}
      </div>
    </List.Root>
  )
}
export function ThreadResults({
  rows,
  archive = false,
  preview,
  close,
}: {
  rows: Row[]
  archive?: boolean
  preview?: (s: Recent) => void
  close: () => void
}) {
  const visible = new Map(rows.map((s) => [s.id, s]))
  return (
    <List.Root className="results">
      <List.Items archived={archive}>
        {({ threadListItem }) => {
          const row = visible.get(threadListItem.remoteId ?? '')
          if (!row) return null
          return (
            <Item.Root>
              {archive ? (
                <div className="archive-row">
                  <button className="menu-item" onClick={() => preview?.(row)}>
                    <span>
                      <Item.Title />
                      <small>查看记录 · {relativeTime(row.updatedAt)}</small>
                    </span>
                  </button>
                  <Item.Unarchive className="secondary">
                    <ArchiveRestore size={15} />
                    恢复
                  </Item.Unarchive>
                </div>
              ) : (
                <Item.Trigger className="menu-item" onClick={close}>
                  <MessageSquare />
                  <span>
                    <Item.Title />
                    <small>
                      {row.snippet ||
                        [
                          row.project.name,
                          row.detail || [row.branch, relativeTime(row.updatedAt)].filter(Boolean).join(' · '),
                        ].join(' · ')}
                    </small>
                  </span>
                </Item.Trigger>
              )}
            </Item.Root>
          )
        }}
      </List.Items>
      {!rows.length && <p className="quiet">{archive ? '当前项目没有已归档的对话' : '没有找到对话'}</p>}
    </List.Root>
  )
}
export function RenameForm({ id, value, set }: { id: string; value: string; set: (text: string) => void }) {
  const aui = useAui()
  return (
    <form
      className="padded"
      onSubmit={(e) => {
        e.preventDefault()
        if (value.trim()) aui.threads.item({ id }).rename(value.trim())
      }}
    >
      <input
        autoFocus
        className="field"
        aria-label="对话标题"
        value={value}
        onChange={(e) => set(e.target.value)}
        maxLength={300}
      />
      <div className="actions">
        <button className="primary" disabled={!value.trim()}>
          保存
        </button>
      </div>
    </form>
  )
}
