import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import hljs from 'highlight.js/lib/common'
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Binary,
  BookOpenCheck,
  Columns2,
  List,
  MessageSquarePlus,
  Quote,
  WrapText,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode,
  FileImage,
  FileText,
  Files as FilesIcon,
  Folder,
  FolderOpen,
  GitBranch,
  GitCompare,
  Info,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type {
  FileDiff,
  FilePreview,
  FileSearch,
  FileTree,
  FileTarget,
  GitChange,
  GitSummary,
} from '../shared/files'
import {
  cite,
  pairLines,
  parseSection,
  reviewText,
  sourceNames,
  textBlock,
  type Block,
  type Line,
  type Citation,
} from './fileReview'
import './files.css'

type Tab = 'files' | 'git'
type Props = {
  project: string
  tab: Tab
  preview?: FileTarget
  thread?: string
  git?: GitSummary
  onRefresh?: () => void
  onBranches: () => void
  onReview?: (text: string) => void
  onTab: (tab: Tab) => void
  onAttach: (path: string) => void
  onClose: () => void
}
type Position = { top: number; left: number; row?: string; offset?: number }
type Navigation = {
  query: string
  expanded: Set<string>
  selected: Partial<Record<Tab, string>>
  targets: Partial<Record<Tab, FileTarget>>
  positions: Map<string, Position>
  reviewed: Map<string, string>
  split: boolean
  wrap: boolean
  ignoreSpace: boolean
}

// Keep navigation in this tab only. No code, branch names or file paths in local storage.
const navigation = new Map<string, Navigation>()
function forProject(project: string): Navigation {
  const saved = navigation.get(project)
  if (saved) return saved
  const value: Navigation = {
    query: '',
    expanded: new Set(),
    selected: {},
    targets: {},
    positions: new Map(),
    reviewed: new Map(),
    split: false,
    wrap: false,
    ignoreSpace: false,
  }
  if (navigation.size >= 12) navigation.delete(navigation.keys().next().value!)
  navigation.set(project, value)
  return value
}

type BrowserProps = {
  nav: Navigation
  tab: Tab
  git?: GitSummary
  project: string
  refresh: unknown
  onOpen: (path: string) => void
  onAttach: (path: string) => void
}

function useFileData<T>(
  project: string,
  endpoint: string,
  refresh: unknown,
  args: Record<string, string> = {},
  enabled = true,
): { data?: T; error?: string } {
  const url = '/api/files/' + endpoint + '?' + new URLSearchParams({ project, ...args })
  const id = url
  const [result, setResult] = useState<{ id: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    async function fetchData() {
      try {
        const response = await fetch(url, { signal: controller.signal })
        const body = await response.json()
        if (!response.ok) throw Error(body.error || '读取失败，请重试。')
        if (!controller.signal.aborted) setResult({ id, data: body })
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({ id, error: error instanceof Error ? error.message : '读取失败，请重试。' })
      }
    }
    const timer = window.setTimeout(fetchData, endpoint === 'search' ? 150 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [url, id, endpoint, enabled, refresh])
  return result?.id === id ? result : {}
}

function IconButton({
  title,
  onClick,
  children,
  className = '',
}: {
  title: string
  onClick: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <button
      className={'ccf-icon ' + className}
      type="button"
      aria-label={title}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function Waiting({ error }: { error?: string }) {
  return (
    <div className="ccf-note" role="status">
      {error || <LoaderCircle size={15} aria-label="正在读取" className="ccf-loading" />}
    </div>
  )
}

function Empty({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="ccf-empty">
      {icon}
      <span>{text}</span>
    </div>
  )
}

function FileGlyph({ path }: { path: string }) {
  if (/\.(png|gif|jpe?g|webp|avif|svg|ico)$/i.test(path)) return <FileImage size={16} className="ccf-pic" />
  if (/\.(js|jsx|cjs|mjs|tsx?|json|css|html|sql|vue|py|sh|rs|java|go|c|cpp|rb)$/i.test(path)) {
    return <FileCode size={16} className="ccf-source" />
  }
  return <FileText size={16} />
}

const statuses: Record<string, string> = {
  '?': '未跟踪',
  M: '已修改',
  A: '新增',
  D: '已删除',
  U: '冲突',
  T: '类型已改变',
}

function FileRow({
  path,
  depth = 0,
  detail,
  change,
  nav,
  tab,
  onOpen,
  onAttach,
}: {
  path: string
  depth?: number
  detail?: boolean
  change?: GitChange
} & Pick<BrowserProps, 'onOpen' | 'onAttach' | 'nav' | 'tab'>) {
  const name = path.split('/').at(-1)!
  const folder = path.slice(0, -name.length - 1)
  return (
    <div
      className="ccf-row"
      data-current={nav.selected[tab] === path || undefined}
      style={{ paddingLeft: Math.min(88, 10 + 16 * depth) }}
    >
      <button className="ccf-entry" type="button" title={path} onClick={() => onOpen(path)}>
        <FileGlyph path={path} />
        <span className="ccf-path">
          <span>{name}</span>
          {detail && folder && (
            <small>
              <bdi>{folder}</bdi>
            </small>
          )}
        </span>
        {change && (
          <b data-change={change.status}>
            {nav.reviewed.has(path) && <Check aria-label="已阅" size={14} />}
            {statuses[change.status] ?? change.status}
            {change.status !== '?' && (
              <small>
                {change.status === 'U'
                  ? '待解决'
                  : change.staged
                    ? change.unstaged
                      ? '部分暂存'
                      : '已暂存'
                    : '未暂存'}
              </small>
            )}
          </b>
        )}
      </button>
      {change?.status !== 'D' && (
        <IconButton className="ccf-add" title={'引用 ' + name} onClick={() => onAttach(path)}>
          <Plus size={15} />
        </IconButton>
      )}
    </div>
  )
}

function Tree({ path = '', depth = 0, ...props }: BrowserProps & { path?: string; depth?: number }) {
  const expanded = props.nav.expanded
  const [, refreshTree] = useState(0)
  const { data, error } = useFileData<FileTree>(props.project, 'tree', props.refresh, { path })
  useEffect(() => {
    if (!data || data.truncated) return
    const prefix = path ? path + '/' : ''
    const dirs = new Set(data.entries.filter((item) => item.directory).map((item) => item.name))
    for (const key of expanded)
      if (key.startsWith(prefix) && !dirs.has(key.slice(prefix.length).split('/')[0])) expanded.delete(key)
  }, [path, data, expanded])
  if (!data) return <Waiting error={error} />
  if (!data.entries.length)
    return (
      <div className="ccf-note" style={{ paddingLeft: 14 + depth * 16 }}>
        空文件夹
      </div>
    )
  return (
    <>
      {data.entries.map((entry) => {
        const entryPath = path ? path + '/' + entry.name : entry.name
        const open = expanded.has(entryPath)
        const toggle = () => {
          if (open) expanded.delete(entryPath)
          else expanded.add(entryPath)
          refreshTree((v) => v + 1)
        }
        if (!entry.directory) return <FileRow key={entry.name} {...props} path={entryPath} depth={depth + 1} />
        return (
          <div key={entry.name}>
            <div className="ccf-row ccf-dir" style={{ paddingLeft: Math.min(72, 4 + depth * 16) }}>
              <button
                className="ccf-entry"
                type="button"
                title={entryPath}
                aria-expanded={open}
                onClick={toggle}
              >
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {open ? <FolderOpen size={16} /> : <Folder size={16} />}
                <span className="ccf-path">
                  <span>{entry.name}</span>
                </span>
              </button>
            </div>
            {open && <Tree path={entryPath} depth={depth + 1} {...props} />}
          </div>
        )
      })}
      {data.truncated && <div className="ccf-note">仅显示前 {data.entries.length} 项</div>}
    </>
  )
}

function Results({ q, ...props }: BrowserProps & { q: string }) {
  const { data, error } = useFileData<FileSearch>(props.project, 'search', props.refresh, { q })
  if (!data) return <Waiting error={error} />
  if (!data.files.length)
    return (
      <Empty
        icon={<Search />}
        text={data.truncated ? '仅扫描了部分目录，请输入子目录路径继续查找。' : '找不到匹配的文件'}
      />
    )
  return (
    <>
      {data.files.map((path) => (
        <FileRow key={path} {...props} path={path} detail />
      ))}
      {data.truncated && <div className="ccf-note">仅显示部分结果，请缩小搜索范围</div>}
    </>
  )
}

function Browser(props: BrowserProps) {
  const [query, update] = useState(props.nav.query)
  const setQuery = (value: string) => {
    props.nav.query = value
    update(value)
  }
  return (
    <div className="ccf-stack">
      <div className="ccf-search">
        <Search size={15} />
        <input
          aria-label="搜索项目文件"
          placeholder="搜索文件名或路径"
          value={query}
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation()
              setQuery('')
            }
          }}
        />
        {query && (
          <IconButton title="清空搜索" onClick={() => setQuery('')}>
            <X size={14} />
          </IconButton>
        )}
      </div>
      <FileList key={query.trim() ? 'search' : 'tree'} nav={props.nav} name={query.trim() ? 'search' : 'tree'}>
        {query.trim() ? <Results {...props} q={query.trim()} /> : <Tree {...props} />}
      </FileList>
    </div>
  )
}

function FileList({ nav, name, children }: { nav: Navigation; name: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = list.current!
    const top = nav.positions.get(name)?.top ?? 0
    const watch = new ResizeObserver(() => {
      if (!node.clientHeight) return
      node.scrollTop = top
      if (node.scrollTop >= top - 1) watch.disconnect()
    })
    watch.observe(node.firstElementChild!)
    watch.observe(node)
    const stop = () => watch.disconnect()
    node.addEventListener('wheel', stop)
    node.addEventListener('pointerdown', stop)
    return () => {
      stop()
      node.removeEventListener('wheel', stop)
      node.removeEventListener('pointerdown', stop)
      if (node.clientHeight) nav.positions.set(name, { top: node.scrollTop, left: 0 })
    }
  }, [nav, name])
  return (
    <div className="ccf-list" ref={list}>
      <div>{children}</div>
    </div>
  )
}

function Git(props: BrowserProps & Pick<Props, 'onBranches'>) {
  const [detail, setDetail] = useState(false)
  const [copy, copyBranch] = useState('')
  const { data: initial, error } = useFileData<GitSummary>(props.project, 'git', props.refresh, {}, !props.git)
  const data = props.git ?? initial
  useEffect(() => copyBranch(''), [data?.branch])
  if (!data) return <Waiting error={error} />
  if (!data.branch) return <Empty icon={<GitBranch />} text="当前目录没有 Git 仓库" />
  const branch = data.branch
  return (
    <div className="ccf-stack">
      <div className="ccf-branch">
        <button
          type="button"
          aria-label={'切换分支 · ' + branch}
          title={'切换分支 · ' + branch}
          onClick={props.onBranches}
        >
          <GitBranch size={15} />
          <strong>{branch}</strong>
          <ChevronDown size={13} />
        </button>
        <small>
          {data.changes.length}
          {data.truncated && '+'} 个改动
        </small>
        <IconButton title="分支与改动说明" onClick={() => setDetail(!detail)}>
          <Info size={15} />
        </IconButton>
      </div>
      {detail && (
        <div className="ccf-detail">
          <div>{branch}</div>
          <button
            type="button"
            onClick={() =>
              navigator.clipboard.writeText(branch).then(
                () => copyBranch('已复制'),
                () => copyBranch('复制失败，请手动选择'),
              )
            }
          >
            <Copy size={13} /> {copy || '复制分支名'}
          </button>
          <p>已暂存的改动将进入下次提交。部分暂存表示同一文件还有未暂存的修改。未跟踪文件尚未加入 Git。</p>
        </div>
      )}
      {!data.changes.length ? (
        <Empty icon={<CheckCircle2 />} text="没有可显示的改动" />
      ) : (
        <FileList nav={props.nav} name="git">
          {data.changes.map((change) => (
            <FileRow key={change.path} {...props} path={change.path} change={change} detail />
          ))}
          {data.truncated && <div className="ccf-note">仅显示前 {data.changes.length} 个改动</div>}
        </FileList>
      )}
    </div>
  )
}

// highlight.js escapes source text. Close and reopen only its span tags across
// line boundaries so a multi-line comment or string keeps its styling.
function highlight(path: string, text: string) {
  const ext = path.split('.').at(-1)?.toLowerCase() || ''
  const aliases: Record<string, string> = { jsx: 'js', tsx: 'ts', mjs: 'js', cjs: 'js', vue: 'xml' }
  const language = Object.hasOwn(aliases, ext) ? aliases[ext] : ext
  if (text.length > 50000 || text.split('\n').some((line) => line.length > 1000) || !hljs.getLanguage(language))
    return
  const stack: string[] = []
  return hljs
    .highlight(text, { language })
    .value.split('\n')
    .map((line) => {
      const start = stack.join('')
      for (const match of line.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (match[0] === '</span>') stack.pop()
        else stack.push(match[0])
      }
      return start + line + '</span>'.repeat(stack.length)
    })
}

type Lane = 'old' | 'new'
type SelectionRange = { source: Block['source']; start: number; end: number; lane?: Lane }
type PickLine = (key: string, shift: boolean, lane?: Lane) => void

function Lines({
  block,
  html,
  split,
  selected,
  target,
  onPick,
}: {
  block: Block
  html?: string[]
  split: boolean
  selected: Set<string>
  target?: number
  onPick: PickLine
}) {
  const { lines, source } = block
  const file = source === 'file'
  function row(line: Line | undefined, lane?: Lane) {
    if (!line) return <div className="ccf-blank" />
    const { kind, key, before, after, text } = line
    const number = lane === 'old' ? before : (after ?? before)
    if (!number)
      return (
        <div key={key} className="ccf-marker" data-row={key} data-kind={kind}>
          <code>{text}</code>
        </div>
      )
    const syntax = html?.[number - 1]
    const label = '选择' + (lane === 'old' || kind === '-' ? '原' : '') + '第 ' + number + ' 行'
    return (
      <div
        className="ccf-line"
        key={lane ? lane + key : key}
        data-row={key}
        data-kind={kind}
        data-lane={lane}
        data-selected={selected.has(key) || undefined}
        data-target={(file && target === number) || undefined}
      >
        <button
          type="button"
          className="ccf-gutter"
          tabIndex={-1}
          aria-label={label}
          title={label + '，按住 Shift 可选择多行'}
          onClick={(e) => onPick(key, e.shiftKey, lane)}
        >
          <span data-number={number} />
          {!file && <b data-sign={kind} />}
        </button>
        {syntax ? <code dangerouslySetInnerHTML={{ __html: syntax }} /> : <code>{text || ' '}</code>}
      </div>
    )
  }
  const body =
    split && !file
      ? pairLines(lines).map(([left, right]) =>
          left && !left.before && !left.after ? (
            row(left)
          ) : (
            <div key={(left ?? right)!.key} className="ccf-pair">
              {row(left, 'old')}
              {row(right, 'new')}
            </div>
          ),
        )
      : lines.map((line) => row(line))
  if (file) return <div className="ccf-code">{body}</div>
  return (
    <div className="ccf-diff">
      <h4>
        {sourceNames[source]}
        {block.truncated && <small>当前片段</small>}
        <b className="ccf-green">+{lines.filter((line) => line.kind === '+').length}</b>
        <b className="ccf-red">−{lines.filter((line) => line.kind === '-').length}</b>
      </h4>
      {body}
    </div>
  )
}

function readPosition(view: HTMLElement) {
  const { x, y } = view.getBoundingClientRect()
  const row = document.elementFromPoint(x + 12, y + 45)?.closest<HTMLElement>('[data-row]')
  return {
    top: view.scrollTop,
    left: view.scrollLeft,
    row: row && view.contains(row) ? row.dataset.row : undefined,
    offset: row ? row.getBoundingClientRect().top - y : undefined,
  }
}

function scrollToRow(view: HTMLElement, row: Element, offset: number) {
  view.scrollTop += row.getBoundingClientRect().top - view.getBoundingClientRect().top - offset
}

function useWide(view: React.RefObject<HTMLDivElement | null>, expanded: boolean) {
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const node = view.current!
    const observer = new ResizeObserver(() => setWide(node.clientWidth >= 680))
    observer.observe(node)
    return () => observer.disconnect()
  }, [view, expanded])
  return wide
}

function Preview({
  project,
  target,
  tab,
  nav,
  refresh,
  onBack,
  onAttach,
  onCite,
  onRead,
}: Pick<Props, 'project' | 'tab' | 'onAttach'> & {
  target: FileTarget
  nav: Navigation
  refresh: unknown
  onBack: () => void
  onCite?: (citation: Citation, direct: boolean) => void
  onRead: (path: string, revision: string) => void
}) {
  const { path, snapshot, fromTurn, line } = target
  const [turn, setTurn] = useState(!!snapshot)
  const [liveFile, setLiveFile] = useState(tab === 'files')
  const [expanded, setExpanded] = useState(false)
  const [ignoreSpace, setIgnoreSpace] = useState(nav.ignoreSpace)
  const [wrap, setWrap] = useState(nav.wrap)
  const [sideBySide, setSideBySide] = useState(nav.split)
  const [notice, setNotice] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const wide = useWide(view, expanded)
  const split = !liveFile && sideBySide && wide
  const hideSpace = ignoreSpace && wide
  const request = useFileData<FilePreview | FileDiff>(
    project,
    liveFile ? 'preview' : 'diff',
    turn ? 0 : refresh,
    turn && snapshot ? { path, snapshot } : { path },
  )
  const [kept, setKept] = useState<typeof request.data>()
  // Never swap the code under a selection or a review when Git refreshes.
  const data = kept ?? request.data
  const stale = useMemo(
    () =>
      !turn &&
      kept &&
      (request.error ||
        (request.data &&
          request.data !== kept &&
          (request.data.revision !== kept.revision ||
            ('sections' in kept && JSON.stringify(request.data) !== JSON.stringify(kept))))),
    [turn, kept, request.data, request.error],
  )
  useEffect(() => {
    if (!kept && request.data) setKept(request.data)
  }, [kept, request.data])
  const diff = data && 'sections' in data ? data : undefined
  const file = data && 'kind' in data ? data : undefined
  const content =
    file?.kind === 'text' ? file.content : diff?.sections.map((section) => section.text).join('\n')
  const truncated = file?.truncated || diff?.sections.some((section) => section.truncated)
  const blocks = useMemo(
    () =>
      diff
        ? diff.sections.map((section) => parseSection(section, hideSpace))
        : file?.kind === 'text' && file.content
          ? [textBlock(file.content)]
          : [],
    [file, diff, hideSpace],
  )
  const syntax = useMemo(
    () => (file?.kind === 'text' ? highlight(path, file.content) : undefined),
    [file, path],
  )

  const [range, setRange] = useState<SelectionRange>()
  useLayoutEffect(() => setRange(undefined), [hideSpace])
  const block = blocks.find((block) => block.source === range?.source)
  const lines =
    block && range
      ? block.lines.slice(Math.min(range.start, range.end), Math.max(range.start, range.end) + 1)
      : []
  const citation = block && cite(path, data?.revision, block.source, lines, range?.lane)
  const selected = new Set(
    lines
      .filter((l) => (range?.lane === 'old' ? l.before : range?.lane === 'new' ? l.after : true))
      .map((line) => line.key),
  )
  const pick: PickLine = (key, shift, lane) => {
    const block = blocks.find((block) => key.startsWith(block.source + '-'))
    if (!block) return
    const end = block.lines.findIndex((line) => line.key === key)
    setRange((previous) => {
      const start = shift && previous?.source === block.source && previous.lane === lane ? previous.start : end
      return { source: block.source, start, end, lane }
    })
  }
  useEffect(() => {
    function select() {
      const value = document.getSelection()
      if (!value?.rangeCount || value.isCollapsed) return
      const row = (node: Node | null) => {
        if (!node || !view.current?.contains(node)) return
        return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-row]')
      }
      const a = row(value.anchorNode)
      const b = row(value.focusNode)
      const source = blocks.find((block) => a?.dataset.row?.startsWith(block.source + '-'))
      if (!source || !b) return
      const start = source.lines.findIndex((line) => line.key === a?.dataset.row)
      const end = source.lines.findIndex((line) => line.key === b.dataset.row)
      if (start >= 0 && end >= 0)
        setRange({
          source: source.source,
          start,
          end,
          lane: a?.dataset.lane === b.dataset.lane ? (b.dataset.lane as Lane) : undefined,
        })
      else setRange(undefined)
    }
    let timer: number
    function schedule() {
      clearTimeout(timer)
      timer = window.setTimeout(select, 80)
    }
    document.addEventListener('selectionchange', schedule)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', schedule)
    }
  }, [blocks])

  const positionKey = (turn ? 'turn:' + snapshot : liveFile ? 'file' : 'diff') + ':' + path
  const jump = useRef<number | undefined>(line)
  useLayoutEffect(() => {
    jump.current = target.line
  }, [target])
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal()
  }, [expanded])
  useLayoutEffect(() => {
    const node = view.current!
    if (!data) return
    const saved = nav.positions.get(positionKey)
    if (jump.current && file) {
      const row = node.querySelector('[data-row="file-' + jump.current + '"]')
      if (row) {
        scrollToRow(node, row, Math.min(node.clientHeight / 3, 120))
      } else setNotice('第 ' + jump.current + ' 行不在可预览范围内')
      jump.current = undefined
      // A message link is a one-time jump. Returning from the other tab keeps
      // the reader's current position, even after scrolling past the link.
      if (nav.targets[tab] === target) nav.targets[tab] = { ...target, line: undefined }
    } else if (saved) {
      const row = saved.row && node.querySelector('[data-row="' + saved.row + '"]')
      if (row) scrollToRow(node, row, saved.offset ?? 0)
      else node.scrollTop = saved.top
      node.scrollLeft = saved.left
    }
    return () => {
      if (node.clientHeight) nav.positions.set(positionKey, readPosition(node))
    }
  }, [nav, positionKey, target, tab, data, expanded, split, wrap, hideSpace])
  useLayoutEffect(() => {
    view.current?.focus({ preventScroll: true })
  }, [target, expanded])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 2400)
    return () => clearTimeout(id)
  }, [notice])

  const copy = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(message)
    } catch {
      setNotice('复制失败，请手动选择文本。')
    }
  }
  function show(mode: 'turn' | 'diff' | 'file') {
    setTurn(mode === 'turn')
    setLiveFile(mode === 'file')
    setKept(undefined)
    setRange(undefined)
  }
  function move(direction: number) {
    const node = view.current!
    const top = node.getBoundingClientRect().top + 39
    const hunks = Array.from(node.querySelectorAll('.ccf-marker[data-kind="@"]'))
    if (direction < 0) hunks.reverse()
    const destination =
      hunks.find((hunk) => (hunk.getBoundingClientRect().top - top) * direction > 5) ?? hunks[0]
    if (destination) scrollToRow(node, destination, 39)
  }
  const quote = (direct: boolean) => {
    if (!citation || !onCite) return
    setExpanded(false)
    setRange(undefined)
    onCite(citation, direct)
  }
  const reviewed = nav.reviewed.has(path)
  const wrapButton = (
    <button
      type="button"
      className="ccf-icon"
      aria-label="自动换行"
      title="自动换行"
      aria-pressed={wrap}
      onClick={() => setWrap((nav.wrap = !wrap))}
    >
      <WrapText size={15} />
    </button>
  )
  const controls = (
    <div className="ccf-actions">
      {snapshot && (
        <>
          <button type="button" aria-pressed={turn} onClick={() => show('turn')}>
            本轮
          </button>
          <button type="button" aria-pressed={!turn} onClick={() => show('diff')}>
            工作区
          </button>
        </>
      )}
      {!split && !liveFile && wrapButton}
      {diff && wide && (
        <>
          <button
            type="button"
            aria-pressed={split}
            title={split ? '切换至统一差异' : '切换至并排差异'}
            onClick={() => setSideBySide((nav.split = !split))}
          >
            {split ? <List size={14} /> : <Columns2 size={14} />} {split ? '统一' : '并排'}
          </button>
          <button
            type="button"
            aria-pressed={ignoreSpace}
            onClick={() => {
              setRange(undefined)
              setIgnoreSpace((nav.ignoreSpace = !ignoreSpace))
            }}
          >
            忽略空白
          </button>
        </>
      )}
      {diff && (
        <>
          <span className="ccf-spacer" />
          {blocks.some((b) => b.lines.some((l) => l.kind === '@')) && (
            <>
              <IconButton title="上一处改动" onClick={() => move(-1)}>
                <ArrowUp size={15} />
              </IconButton>
              <IconButton title="下一处改动" onClick={() => move(1)}>
                <ArrowDown size={15} />
              </IconButton>
            </>
          )}
          {!turn && diff.sections.length > 0 && (
            <button
              type="button"
              aria-pressed={reviewed}
              title={reviewed ? '取消已阅' : '标为已阅'}
              onClick={() => onRead(path, diff.revision ?? '')}
            >
              <BookOpenCheck size={15} />
              已阅
            </button>
          )}
        </>
      )}
    </div>
  )
  const inner = (
    <div
      className="ccf-stack ccf-preview"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && (range || expanded)) {
          e.stopPropagation()
          e.preventDefault()
          if (range) setRange(undefined)
          else setExpanded(false)
        }
      }}
    >
      <div className="ccf-tools">
        {!expanded && (
          <IconButton title="返回列表" onClick={onBack}>
            <ArrowLeft size={16} />
          </IconButton>
        )}
        <span className="ccf-filename" title={path}>
          <bdi>{path}</bdi>
        </span>
        {file?.kind === 'text' && wrapButton}
        {content && (
          <IconButton
            title={truncated ? '复制已显示内容' : '复制内容'}
            onClick={() => {
              const shown =
                diff && (truncated || hideSpace)
                  ? blocks
                      .map((block) =>
                        block.lines
                          .map((l) => (l.kind === '@' || l.kind === '=' ? '' : l.kind) + l.text)
                          .join('\n'),
                      )
                      .join('\n')
                  : content
              void copy(shown, truncated ? '已复制当前预览片段' : '已复制内容')
            }}
          >
            <Copy size={15} />
          </IconButton>
        )}
        {file && (
          <IconButton
            title="引用文件"
            onClick={() => {
              setExpanded(false)
              onAttach(path)
            }}
          >
            <Plus size={17} />
          </IconButton>
        )}
        <IconButton title={expanded ? '退出专注阅读' : '专注阅读'} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </IconButton>
      </div>
      {fromTurn && !snapshot && (
        <div className="ccf-note">本轮没有可用快照。此处显示当前工作区，可能包含其他改动。</div>
      )}
      {(diff || snapshot) && controls}
      {truncated && (
        <div className="ccf-alert" role="status">
          仅预览部分 · 复制范围限已显示内容
        </div>
      )}
      {stale && (
        <div className="ccf-alert" role="status">
          {request.error ? '无法确认当前文件状态' : '文件已更新'}
          <button
            type="button"
            onClick={() => {
              setRange(undefined)
              setKept(request.data)
            }}
          >
            刷新预览
          </button>
        </div>
      )}
      {notice && (
        <div className="ccf-note" role="status">
          {notice}
        </div>
      )}
      <div
        className="ccf-view"
        tabIndex={0}
        aria-label={'预览 ' + path}
        aria-description="按回车选择当前行，再用上下方向键移动，按住 Shift 可多选"
        ref={view}
        data-wrap={wrap || split || undefined}
        data-split={split || undefined}
        onKeyDown={(event) => {
          const node = event.currentTarget
          const entry = event.key === 'Enter' && event.target === node
          const moving =
            event.target instanceof HTMLElement &&
            event.target.matches('.ccf-gutter') &&
            ['ArrowUp', 'ArrowDown'].includes(event.key)
          if (!entry && !moving) return
          event.preventDefault()
          const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('.ccf-gutter'))
          const top = node.getBoundingClientRect().top + (diff ? 39 : 0)
          const button = entry
            ? (node.querySelector<HTMLButtonElement>('[data-target] .ccf-gutter') ??
              buttons.find((b) => b.getBoundingClientRect().top >= top))
            : buttons[buttons.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowUp' ? -1 : 1)]
          const row = button?.closest<HTMLElement>('[data-row]')
          if (row?.dataset.row) {
            button?.focus({ preventScroll: true })
            row.scrollIntoView({ block: 'nearest' })
            pick(row.dataset.row, event.shiftKey, row.dataset.lane as Lane)
          }
        }}
        onScroll={(event) => {
          if (data && event.currentTarget.clientHeight)
            nav.positions.set(positionKey, readPosition(event.currentTarget))
        }}
      >
        {!data && <Waiting error={request.error} />}
        {diff && !diff.sections.length && (
          <div className="ccf-empty">
            <GitCompare />
            没有可显示的工作区差异
            <button type="button" onClick={() => show('file')}>
              查看当前文件
            </button>
          </div>
        )}
        {file?.kind === 'image' && <img className="ccf-image" src={file.content} alt={path} />}
        {file?.kind === 'binary' && <Empty icon={<Binary />} text="二进制文件无法预览" />}
        {file?.kind === 'text' && !file.content && <Empty icon={<FileText />} text="空文件" />}
        {blocks.map((block) => (
          <Lines
            key={block.source}
            block={block}
            split={split}
            html={syntax}
            selected={selected}
            target={line}
            onPick={pick}
          />
        ))}
      </div>
      {citation ? (
        <div className="ccf-selection">
          <div>
            <span>{citation.location}</span>
            <IconButton title="取消选区" onClick={() => setRange(undefined)}>
              <X size={14} />
            </IconButton>
          </div>
          <div>
            <button
              type="button"
              onClick={() =>
                copy(
                  lines
                    .filter((l) =>
                      range?.lane === 'old'
                        ? l.before
                        : range?.lane === 'new'
                          ? l.after
                          : !!(l.before || l.after),
                    )
                    .map((l) => l.text)
                    .join('\n'),
                  '已复制所选行',
                )
              }
            >
              <Copy size={14} />
              复制
            </button>
            {onCite && (
              <>
                <button type="button" onClick={() => quote(true)}>
                  <Quote size={14} />
                  引用这几行
                </button>
                <button type="button" onClick={() => quote(false)}>
                  <MessageSquarePlus size={14} />
                  添加批注
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        !expanded &&
        file && (
          <div className="ccf-caption">
            {file.size < 1024 ? file.size + ' B' : (file.size / 1024).toFixed(1) + ' KB'}
            {file.kind === 'text' && content && ' · 选择文字或点击行号可引用'}
          </div>
        )
      )}
    </div>
  )
  return expanded ? (
    <dialog
      className="ccf-dialog"
      aria-label="文件预览"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        setExpanded(false)
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setExpanded(false)
      }}
    >
      {inner}
    </dialog>
  ) : (
    inner
  )
}

// Keep annotations out of browser storage and segregated by project + thread.
const queues = new Map<string, Citation[]>()
async function currentVersion(project: string, path: string) {
  const res = await fetch('/api/files/version?' + new URLSearchParams({ project, path }))
  if (!res.ok) throw new Error('文件不可访问')
  const result: { revision: string } = await res.json()
  return result.revision
}

function Reviews({
  scope,
  project,
  onReview,
  register,
}: {
  scope: string
  project: string
  onReview: (text: string) => void
  register: React.RefObject<((citation: Citation, direct: boolean) => void) | null>
}) {
  const [items, setItems] = useState(() => queues.get(scope) ?? [])
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [warning, setWarning] = useState('')
  const requestId = useRef(0)
  function update(next: Citation[]) {
    requestId.current++
    setWarning('')
    setChecking(false)
    setItems(next)
    if (next.length) queues.set(scope, next)
    else queues.delete(scope)
  }
  async function insert(entries: Citation[], direct = false) {
    const id = ++requestId.current
    setChecking(true)
    const versions = new Map<string, Promise<string | undefined>>()
    const changed = await Promise.all(
      entries.map(async (citation) => {
        if (!citation.revision) return false
        if (!versions.has(citation.path))
          versions.set(
            citation.path,
            currentVersion(project, citation.path).catch(() => undefined),
          )
        return (await versions.get(citation.path)) !== citation.revision
      }),
    )
    if (requestId.current !== id) return
    setChecking(false)
    if (changed.some(Boolean)) {
      if (direct) update([...items, ...entries])
      setOpen(true)
      setWarning('文件已变化或无法核验，请确认仍要引用之前的片段。')
      return
    }
    if (!direct) update([])
    onReview(reviewText(entries))
  }
  useLayoutEffect(() => {
    register.current = (citation, direct) => {
      if (direct) void insert([citation], true)
      else {
        update([...items, citation])
        setOpen(true)
      }
    }
    return () => {
      register.current = null
    }
  })
  useLayoutEffect(
    () => () => {
      requestId.current++
    },
    [scope],
  )
  if (!items.length) return checking ? <div className="ccf-note">核对文件版本…</div> : null
  return (
    <div className="ccf-reviews">
      <div>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={15} />
          批注 · {items.length} 处
        </button>
        <button
          type="button"
          disabled={checking}
          onClick={() => {
            if (warning) {
              update([])
              onReview(reviewText(items))
            } else void insert(items)
          }}
        >
          {checking ? '正在核对…' : warning ? '确认插入草稿' : '插入对话草稿'}
        </button>
      </div>
      {warning && (
        <div role="alert" className="ccf-alert">
          {warning}
        </div>
      )}
      {open && (
        <section>
          {items.map((item, i) => (
            <article key={i}>
              <div>
                <span className="ccf-filename" title={item.path}>
                  <bdi>{item.path}</bdi>
                </span>
                <IconButton
                  title={'移除第 ' + (i + 1) + ' 处批注'}
                  onClick={() => update(items.filter((_, j) => j !== i))}
                >
                  <X size={14} />
                </IconButton>
              </div>
              <details>
                <summary>{item.location}</summary>
                <pre>{item.excerpt}</pre>
              </details>
              <textarea
                rows={2}
                aria-label={'第 ' + (i + 1) + ' 处批注'}
                autoFocus={i === items.length - 1}
                placeholder="写下修改建议…"
                value={item.comment}
                onChange={(e) =>
                  update(items.map((entry, j) => (i === j ? { ...entry, comment: e.target.value } : entry)))
                }
              />
            </article>
          ))}
        </section>
      )}
    </div>
  )
}

let preferredWidth = 0
function ResizeHandle() {
  const handle = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [limit, setLimit] = useState(0)
  const start = useRef(0)
  useLayoutEffect(() => {
    const panel = handle.current!.closest<HTMLElement>('.files-panel')
    const workspace = panel?.closest('.desk')?.querySelector('.workspace')
    if (!panel || !workspace) return
    const observer = new ResizeObserver(() => {
      if (window.innerWidth <= 1080) {
        panel.style.removeProperty('width')
        return
      }
      const max = Math.max(320, Math.floor(panel.offsetWidth + workspace.clientWidth - 640))
      setLimit(max)
      const value = Math.min(
        max,
        Math.max(320, preferredWidth || Math.min(445, Math.max(330, Math.round(window.innerWidth * 0.28)))),
      )
      panel.style.width = value + 'px'
      setWidth(value)
    })
    observer.observe(panel)
    observer.observe(workspace)
    return () => {
      observer.disconnect()
      panel.style.removeProperty('width')
    }
  }, [])
  function resize(value: number) {
    preferredWidth = Math.max(320, Math.min(limit, Math.round(value)))
    const panel = handle.current?.closest<HTMLElement>('.files-panel')
    if (panel) panel.style.width = preferredWidth + 'px'
    setWidth(preferredWidth)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="调整工作区宽度"
      aria-valuemin={320}
      aria-valuemax={limit}
      aria-valuenow={width}
      className="ccf-resize"
      ref={handle}
      tabIndex={0}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = width + event.clientX
        event.preventDefault()
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(start.current - event.clientX)
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          resize(width + (event.key === 'ArrowLeft' ? 24 : -24))
        }
      }}
    />
  )
}

function WorkspacePanel({
  project,
  thread,
  git,
  tab,
  onTab,
  onAttach,
  onClose,
  preview,
  onRefresh,
  onBranches,
  onReview,
}: Props) {
  const nav = useMemo(() => forProject(JSON.stringify([project, git?.branch])), [project, git?.branch])
  const [target, setTarget] = useState(preview ?? nav.targets[tab])
  const [tick, manual] = useState(0)
  const [, repaint] = useState(0)
  const scope = JSON.stringify([project, git?.branch, thread])
  const register = useRef<((citation: Citation, direct: boolean) => void) | null>(null)
  const refresh = useMemo(() => ({ git, tick }), [git, tick])
  function open(value?: FileTarget) {
    nav.targets[tab] = value
    if (value) nav.selected[tab] = value.path
    setTarget(value)
  }
  useLayoutEffect(() => {
    open(preview ?? nav.targets[tab])
  }, [tab, preview, nav])
  useEffect(() => {
    if (!git) return
    let cancelled = false
    for (const [path, revision] of nav.reviewed) {
      if (!git.changes.some((item) => item.path === path)) {
        nav.reviewed.delete(path)
        repaint((v) => v + 1)
      } else if (revision) {
        currentVersion(project, path)
          .catch(() => '')
          .then((now) => {
            if (!cancelled && now !== revision && nav.reviewed.get(path) === revision) {
              nav.reviewed.delete(path)
              repaint((v) => v + 1)
            }
          })
      }
    }
    return () => {
      cancelled = true
    }
  }, [git, nav, project])
  const browser = { project, nav, tab, git, refresh, onOpen: (path: string) => open({ path }), onAttach }
  return (
    <div
      className="ccf-panel ccf-stack"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          if (target) open()
          else onClose()
        }
      }}
    >
      <ResizeHandle />
      <div className="ccf-head">
        <button
          type="button"
          aria-pressed={tab === 'files'}
          onClick={() => (tab === 'files' ? open() : onTab('files'))}
        >
          <FilesIcon size={16} />
          文件
        </button>
        <button
          type="button"
          aria-pressed={tab === 'git'}
          onClick={() => (tab === 'git' ? open() : onTab('git'))}
        >
          <GitCompare size={16} />
          改动
        </button>
        <div />
        <IconButton
          title="刷新"
          onClick={() => {
            manual((n) => n + 1)
            onRefresh?.()
          }}
        >
          <RefreshCw key={tick} className={tick ? 'ccf-rotate' : ''} size={15} />
        </IconButton>
        <IconButton title="关闭工作区" onClick={onClose}>
          <X size={17} />
        </IconButton>
      </div>
      {!target ? (
        tab === 'files' ? (
          <Browser {...browser} />
        ) : (
          <Git {...browser} onBranches={onBranches} />
        )
      ) : (
        <Preview
          key={JSON.stringify([target.path, target.snapshot, target.line, tab])}
          project={project}
          nav={nav}
          target={target}
          refresh={refresh}
          tab={tab}
          onBack={() => open()}
          onAttach={onAttach}
          onRead={(path, revision) => {
            if (nav.reviewed.has(path)) nav.reviewed.delete(path)
            else nav.reviewed.set(path, revision)
            repaint((v) => v + 1)
          }}
          onCite={onReview ? (item, direct) => register.current?.(item, direct) : undefined}
        />
      )}
      {onReview && (
        <Reviews key={scope} register={register} scope={scope} project={project} onReview={onReview} />
      )}
    </div>
  )
}

export default function Files(props: Props) {
  return <WorkspacePanel key={JSON.stringify([props.project, props.git?.branch])} {...props} />
}
