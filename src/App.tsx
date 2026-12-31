import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCompare,
  Maximize,
  Minimize,
  Moon,
  PanelLeft,
  PanelRight,
  Plug,
  Search,
  Settings,
  Shapes,
  SquarePen,
  Sun,
} from 'lucide-react'
import { name as appName } from '../package.json'
import {
  api,
  Drawer,
  modifier,
  CommandLine,
  defaults,
  errorMessage,
  hotkeys,
  Icon,
  Menu,
  Modal,
  useMedia,
  usePreference,
  useToast,
  Waiting,
  type Overlay,
  type Panel,
  type Preferences,
  type SetPrefs,
} from './ui'
import type { WorkspaceInfo, Project, Recent } from '../shared/workspace'
import type { Capabilities, SessionSummary } from '../shared/claude'
import { defaultPricing, type PricingSettingsValue } from '../shared/pricing'
import { useNativeDefaults } from './useNativeSettings'
import { WorkbenchSettings } from './WorkbenchSettings'
import { ClientStatus } from './ClientStatus'
import { PricingSettings } from './PricingSettings'
import type { GitSummary, FileTarget } from '../shared/files'
import { BranchPicker } from './GitBranches'
import type { Editor } from './Composer'
import type { BranchPoint } from './claudeRuntime'
import { ModelManager } from './ModelSettings'
import { modelControls } from './models'
import { useNativeModel } from './useNativeModel'
import { Preview, useBodySearch } from './HistoryTools'
import { drafts, useDraftShelf } from './drafts'
import { MessageWorkspace } from './Messages'
import { useModelRouting } from './ModelDialogs'
import { useProviders, ModelSources } from './useProviders'
import { ThreadListPrimitive } from '@assistant-ui/react'
import Chat, { ClaudeProvider } from './Chat'
import { useThreadList, RecentList, RenameForm, ThreadMenu, ThreadResults } from './Threads'
const ExtensionManager = lazy(() => import('./ExtensionManager'))
const Files = lazy(() => import('./Files'))
type View = { key: number; draft?: string; initial?: string; fork: boolean; focusPoint?: BranchPoint }
const searchScopes = { all: '全部对话', project: '当前项目', pinned: '已置顶', body: '项目正文' }
type SearchScope = keyof typeof searchScopes
const names = {
  branches: '切换分支',
  search: '搜索对话',
  drafts: '未发送的草稿',
  preview: '查看对话',
  skills: '技能与命令',
  plugins: '插件管理',
  mcp: 'MCP 服务',
  cli: 'Claude Code 命令',
  agents: '选择智能体',
  settings: '设置',
  pricing: '模型费率',
  models: '模型管理',
  shortcuts: '键盘快捷键',
  project: '打开项目',
  archive: '已归档的对话',
  rename: '重命名对话',
}
export default function App() {
  const [info, setInfo] = useState<WorkspaceInfo>()
  const [failure, fail] = useState('')
  const [project, setProject] = useState<Project>()
  const [sessions, setSessions] = useState<Recent[]>([])
  const [pinned, pin] = usePreference<string[]>('pinned', [])
  const [prefs, save] = usePreference<Preferences>('settings', defaults)
  const providers = useProviders()
  const [pricing, savePricing] = usePreference<PricingSettingsValue>('pricing', defaultPricing)
  const [pricingProvider, setPricingProvider] = useState<string>()
  const [pricingModel, setPricingModel] = useState<string>()
  const [returnModel, setReturnModel] = useState<string>()
  const [fromSettings, setFromSettings] = useState(false)
  // Project defaults are per-chat overrides. Manual permission changes keep
  // their existing behavior without persisting a project's mode globally.
  const [manualMode, setManualMode] = useState(false)
  const settingsGuard = useRef<((onDiscard: () => void) => boolean) | null>(null)
  const native = useNativeDefaults(project?.id)
  const change: SetPrefs = (patch) => {
    if (patch.mode) setManualMode(true)
    save((current) => ({ ...current, ...patch }))
  }
  const sysDark = useMedia('(prefers-color-scheme: dark)')
  const theme = prefs.theme === 'system' ? (sysDark ? 'dark' : 'light') : prefs.theme
  const compact = useMedia('(max-width: 840px)')
  const floating = useMedia('(max-width: 1080px)')
  const [collapsed, collapse] = usePreference('collapsed', false)
  const [historyFolded, setHistoryFolded] = useState({ project: false, all: false })
  const [drawer, show] = useState(false)
  const closeDrawer = useCallback(() => show(false), [])
  const [immersive, setImmersive] = useState(false)
  const [panel, switchPanel] = useState<Panel>(null)
  const constrained = useMedia('(max-width: 1249px)')
  const [manual, setManual] = useState(false)
  const temporary = panel && !floating && constrained && !manual
  const sidebar = !immersive && (compact ? drawer : !collapsed && !temporary)
  const toggleSide = () => {
    if (immersive) setImmersive(false)
    if (temporary) {
      setManual(true)
      collapse(false)
      return
    }
    if (compact) {
      if (panel) setPanel(null)
      show(immersive || !drawer)
    } else collapse(!immersive && !collapsed)
  }
  const [preview, setPreview] = useState<FileTarget>()
  const panelSource = useRef<HTMLElement | null>(null)
  function setPanel(next: Panel, file?: string) {
    if (next) {
      if (!panel) panelSource.current = document.activeElement as HTMLElement | null
      show(false)
      setImmersive(false)
    } else {
      setManual(false)
      if (!floating) panelSource.current?.focus({ preventScroll: true })
    }
    setPreview(file ? { path: file } : undefined)
    switchPanel(next)
  }
  function toggleImmersive() {
    show(false)
    setImmersive((v) => !v)
  }
  const [cli, setCli] = useState<{ command: string; sessionId?: string }>()
  const [caps, setCaps] = useState<Capabilities>()
  const [capsError, setCapsError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const capabilityRequest = useRef(0)
  const [git, setGit] = useState<GitSummary>()
  const [view, setView] = useState<View>({ key: 0, fork: false })
  const [active, setActive] = useState<Recent>()
  const [busy, setBusy] = useState(false)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [query, setQuery] = useState('')
  const [path, setPath] = useState('')
  const [picked, setPicked] = useState<Recent>()
  const [problem, issue] = useState('')
  const [selectedAgent, setAgent] = useState<string>()
  const agent = !caps || caps.agents.some((a) => a.name === selectedAgent) ? selectedAgent : undefined
  const projectDefaults = project && prefs.projectDefaults?.[project.id]
  const legacyMode = !view.initial && projectDefaults?.mode
  const initialMode = !manualMode && (legacyMode || native.defaults?.mode)
  const initialAgent = projectDefaults?.agent ?? native.defaults?.agent
  useLayoutEffect(() => {
    if (!view.initial && !view.draft && !active && !busy) setAgent(initialAgent)
  }, [view.key, project?.id, initialAgent])
  const [message, toast] = useToast()
  const nativeModel = useNativeModel(project?.id, prefs, change, toast, (id) => {
    // A discovery made while using a provider resolves every alias to its
    // pinned model. Drop those names immediately when reverting to the CLI.
    setCaps((old) => old && { ...old, models: old.models.map((m) => ({ ...m, resolvedModel: undefined })) })
    void getCapabilities(id, true)
  })
  const acceptNativeDefaults = useCallback(
    (defaults: Parameters<typeof native.accept>[0]) => {
      native.accept(defaults)
      void nativeModel.reload()
    },
    [native.accept, nativeModel.reload],
  )
  const [signal, setSignal] = useState('')
  const [archived, setArchived] = useState<Recent>()
  const [openingProject, setOpeningProject] = useState(false)
  const requestProject = useRef<AbortController | null>(null)
  const capture = useRef<(() => boolean) | null>(null)
  const syncId = useRef(0)
  const bootId = useRef(0)
  const limit = useRef(150)
  const [searchScope, searchIn] = useState<SearchScope>('all')
  const searchField = useRef<HTMLInputElement>(null)
  const body = searchScope === 'body'
  const [cursor, highlight] = useState(0)
  const [links, setLinks] = useState<Record<string, BranchPoint>>({})
  const [previousOverlay, setPreviousOverlay] = useState<Overlay>(null)
  const [savedKey, selectDraft] = useState<string>()
  const [storageWarning, storageFailed] = useState(false)
  useDraftShelf()
  const separateDraft = view.draft?.startsWith('queued-') && view.initial === active?.id
  const draftKey =
    (project?.id ?? '') +
    ':' +
    (active && !separateDraft && (!view.fork || active.id !== view.initial)
      ? active.id
      : (view.draft ?? 'new-' + view.key))
  const routing = useModelRouting(project?.id, active?.id, busy, fresh, toast)
  const results = useBodySearch(overlay === 'search' && body ? project?.id : undefined, query, sessions)
  const panelScroll = useRef(0)
  useEffect(() => {
    function failed() {
      storageFailed(true)
      toast('浏览器无法保存偏好，仅本次有效')
    }
    window.addEventListener('cc:storage-error', failed)
    return () => window.removeEventListener('cc:storage-error', failed)
  }, [])
  useEffect(() => {
    function notify() {
      const alert = ['失败', '待确认', '已完成'].includes(signal)
      document.title =
        (signal && (!alert || document.hidden) ? '[' + signal + '] ' : '') +
        (active?.title ? active.title + ' · ' : '') +
        appName
      if (!document.hidden && alert && signal !== '待确认') setSignal('')
    }
    notify()
    if (
      document.hidden &&
      prefs.notify &&
      ['待确认', '已完成', '失败'].includes(signal) &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification(appName + ' · ' + signal, { tag: 'ccdesk-run', silent: true })
      } catch {
        /* Title remains available. */
      }
    }
    document.addEventListener('visibilitychange', notify)
    return () => document.removeEventListener('visibilitychange', notify)
  }, [signal, active?.id, prefs.notify])
  useEffect(() => {
    if (!archived) return
    const timer = setTimeout(() => setArchived(undefined), 8000)
    return () => clearTimeout(timer)
  }, [archived])
  useLayoutEffect(() => {
    if (overlay === 'settings') {
      const list = document.querySelector('.dialog-settings .results')
      if (list) list.scrollTop = panelScroll.current
    }
  }, [overlay])
  useLayoutEffect(() => {
    const items = document.querySelectorAll<HTMLElement>(
      '.dialog:is(.dialog-agents,.dialog-search) .results button.menu-item',
    )
    items.forEach((item, i) => item.toggleAttribute('data-highlighted', cursor === i))
    items[cursor]?.scrollIntoView({ block: 'nearest' })
  }, [overlay, cursor, query, searchScope, caps, results.matches])
  const editor = useRef<Editor>(null)
  const current = useRef('')
  const id = project?.id
  const selected = useRef({ active, busy, view, overlay })
  useLayoutEffect(() => {
    selected.current = { active, busy, view, overlay }
  }, [active, busy, view, overlay])
  const start = async (refresh = false) => {
    try {
      const seq = ++bootId.current
      const params = new URLSearchParams()
      if (refresh) params.set('refresh', '1')
      if (limit.current > 150) params.set('limit', String(limit.current))
      if (pinned.length) params.set('pinned', pinned.join(','))
      const result = await api<WorkspaceInfo>('bootstrap' + (params.size ? '?' + params : ''))
      if (seq !== bootId.current) return
      setInfo(result)
      setProject((p) => p || result.project)
      fail('')
    } catch (e) {
      fail(errorMessage(e))
    }
  }
  async function getCapabilities(projectId: string, refresh = false) {
    const request = ++capabilityRequest.current
    const isLatest = () => current.current === projectId && capabilityRequest.current === request
    setCapsError('')
    setRefreshing(true)
    if (!refresh) setCaps(undefined)
    try {
      const c = await api<Capabilities>(
        'claude/capabilities?project=' + projectId + (refresh ? '&refresh=1' : ''),
      )
      if (isLatest())
        setCaps((previous) => (c.mcpError && previous && refresh ? { ...c, mcp: previous.mcp } : c))
    } catch (e) {
      if (isLatest()) setCapsError(errorMessage(e))
    } finally {
      if (isLatest()) setRefreshing(false)
    }
  }
  async function sync(p: Project) {
    if (p.id !== current.current) return
    const seq = ++syncId.current
    api<GitSummary>('files/git?project=' + p.id)
      .then((g) => {
        if (seq === syncId.current && p.id === current.current) setGit(g)
      })
      .catch(() => {})
    try {
      const data = await api<{ sessions: SessionSummary[] }>('claude/sessions?project=' + p.id)
      if (seq === syncId.current && p.id === current.current)
        setSessions(data.sessions.map((s) => ({ ...s, project: p })))
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  useEffect(() => {
    void start()
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    if (!project) return
    current.current = project.id
    setGit(undefined)
    setSessions([])
    void sync(project)
    void getCapabilities(project.id)
    const update = () => void sync(project)
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [id])
  function invalidateProject() {
    requestProject.current?.abort()
    requestProject.current = null
    setOpeningProject(false)
  }
  const open = (value: Overlay) => {
    if (overlay === 'settings' && settingsGuard.current?.(() => open(value)) === false) return
    invalidateProject()
    if (overlay === 'settings')
      panelScroll.current = document.querySelector('.dialog-settings .results')?.scrollTop || 0
    // The archive and its read-only preview are nested inside search.
    const keepSearch =
      value === 'archive' || (overlay === 'archive' && (value === 'search' || value === 'preview'))
    if (!keepSearch) {
      if (value === 'search') searchIn('all')
      highlight(0)
      setQuery('')
    }
    if (value === 'settings' && !['shortcuts', 'pricing', 'models'].includes(overlay || ''))
      panelScroll.current = 0
    setPreviousOverlay(overlay)
    selectDraft(undefined)
    show(false)
    issue('')
    setPath('')
    setPicked(undefined)
    if (value === 'models' && overlay !== 'pricing') {
      setFromSettings(overlay === 'settings')
      setReturnModel(undefined)
    }
    setOverlay(value)
    if (value === 'mcp' && id && !refreshing && caps?.mcp.some((m) => m.status === 'pending'))
      void getCapabilities(id, true)
  }
  const close = () => open(null)
  function editPricing(model?: string, returnTo?: string, providerId?: string) {
    setPricingProvider(providerId)
    setReturnModel(returnTo)
    setPricingModel(model)
    open('pricing')
  }
  const reset = (
    session?: Recent,
    fork = false,
    key?: string,
    alreadyCaptured = false,
    focusPoint?: BranchPoint,
  ) => {
    if (!alreadyCaptured && capture.current?.() === false) return false
    setSignal('')
    setAgent(undefined)
    setManualMode(false)
    setActive(session)
    setView((v) => ({ key: v.key + 1, initial: session?.id, fork, draft: key, focusPoint }))
    close()
    if (floating) setPanel(null)
  }
  function canLeave() {
    if (busy) {
      toast('任务运行中，可只读查看本项目其他对话')
      return false
    }
    return true
  }
  function fresh() {
    if (!canLeave() || reset() === false) return false
    requestAnimationFrame(() => editor.current?.focus())
  }
  function readOnly(session: Recent) {
    open('preview')
    setPicked(session)
  }
  function confirmProject(p: Project, session?: Recent) {
    if (busy && session && p.id === id && session.id !== active?.id) return readOnly(session)
    if (!canLeave()) return
    if (p.id === id) {
      if (session && session.id !== active?.id) reset(session)
      else close()
      return
    }
    open('project')
    setPath(p.path)
    setPicked(session)
  }
  async function choose(pick = false) {
    if (requestProject.current || !canLeave()) return
    const controller = new AbortController()
    requestProject.current = controller
    setOpeningProject(true)
    issue('')
    try {
      const { project: p } = await api<{ project?: Project }>(
        'project',
        pick ? { pick } : { path },
        'POST',
        controller.signal,
      )
      if (
        !p ||
        controller.signal.aborted ||
        selected.current.overlay !== 'project' ||
        selected.current.view.key !== view.key ||
        selected.current.busy
      )
        return
      if (capture.current?.() === false) return
      change({ mode: 'default' })
      if (p.id !== id) setHistoryFolded((state) => ({ ...state, project: false }))
      setProject(p)
      setPreview(undefined)
      setInfo((info) => info && { ...info, projects: [p, ...info.projects.filter((v) => v.id !== p.id)] })
      const draft = savedKey && drafts.get(savedKey)
      const match = picked?.project.path === p.path ? picked : undefined
      reset(
        match,
        !!match && !!draft && draft.project.id === p.id && draft.fork,
        draft && draft.project.id === p.id ? savedKey?.slice(p.id.length + 1) : undefined,
        true,
      )
    } catch (e) {
      if (!controller.signal.aborted) issue(errorMessage(e))
    } finally {
      if (requestProject.current === controller) invalidateProject()
    }
  }
  async function modify(session: Recent, patch: { title?: string; archived?: boolean }) {
    try {
      await api('claude/sessions/' + session.id, { project: session.project.id, ...patch }, 'PATCH')
      // An old PATCH may finish after a switch, a fork, or a new send.
      const latest = selected.current
      if (session.id === latest.active?.id && latest.view.key === view.key && patch.archived && !latest.busy)
        reset()
      else setActive((s) => (s?.id === session.id ? { ...s, ...patch } : s))
      if (project && project.id === current.current) void sync(project)
      void start()
      if (patch.title && latest.overlay === 'rename' && latest.view.key === view.key) close()
      if (patch.archived != null) setArchived(patch.archived ? session : undefined)
      toast(patch.title ? '已重命名' : patch.archived ? '已归档' : '已恢复')
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  function showCliCommand(command: string, sessionId?: string) {
    setCli({ command, sessionId })
    open('cli')
  }
  function togglePanel(tab: Panel) {
    setPanel(panel === tab ? null : tab)
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (overlay || document.querySelector('.dialog,[role=alertdialog],dialog:modal')) return
      if (e.key === 'Escape' && document.querySelector('[role=dialog],[role=menu],.popover,.matches')) return
      if (e.key === 'Escape' && e.target instanceof Element && e.target.closest('.ccf-panel,.approval')) return
      if (e.key === 'Escape') {
        if (immersive) setImmersive(false)
        else if (drawer) show(false)
        else if (panel) setPanel(null)
        else return
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (!e.metaKey && !e.ctrlKey) return
      const act: Record<string, () => void> = {
        k: () => open('search'),
        b: toggleSide,
        ',': () => open('settings'),
      }
      if (active) act.f = () => window.dispatchEvent(new Event('cc:find'))
      if (e.shiftKey) {
        act.o = fresh
        act.f = toggleImmersive
      }
      const handler = act[e.key.toLowerCase()]
      if (handler) {
        e.preventDefault()
        handler()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  const recent = info?.recent
  const combinedSessions = useMemo(
    () => [...sessions, ...(recent?.filter((s) => s.project.id !== id) ?? [])],
    [sessions, recent, id],
  )
  const list = useThreadList({
    selection: view.key,
    active,
    pinned,
    fresh,
    patch: modify,
    select: (s) => confirmProject(s.project, s),
    sessions: combinedSessions,
  })
  if (!info || !project)
    return (
      <div className="startup">
        {failure ? (
          <>
            <p>{failure}</p>
            <button className="secondary" onClick={() => location.reload()}>
              重新连接
            </button>
          </>
        ) : (
          <Waiting text="正在连接本地工作区…" />
        )}
      </div>
    )
  const currentSession = active && (list.regular.find((s) => s.id === active.id) ?? active)
  const models = modelControls(prefs, caps, change, providers.providers, routing.guard, nativeModel)
  const selectedModel = models.active.raw
  const backFromPricing = returnModel
    ? () => open('models')
    : pricingModel == null
      ? () => open('settings')
      : undefined
  const rowsByGroup = {
    project: list.regular.filter((s) => s.project.id === id),
    all: list.regular,
  }
  // Bootstrap already has recent timestamps while the project list is loading.
  const lastActivity = (sessions.length ? sessions : info.recent).reduce(
    (latest, s) => (s.project.id === id && !s.archived ? Math.max(latest, s.updatedAt) : latest),
    0,
  )
  const find = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const filtered =
    overlay !== 'search'
      ? []
      : body
        ? rowsByGroup.project
            .filter((s) => results.matches[s.id])
            .map((s) => ({ ...s, snippet: results.matches[s.id] }))
        : (searchScope === 'project' ? rowsByGroup.project : list.regular).filter(
            (s) =>
              (searchScope !== 'pinned' || pinned.includes(s.id)) &&
              find([s.title, s.project.name, s.id, s.branch].join(' ')),
          )
  const more =
    info.more && limit.current < 5000
      ? () => {
          limit.current += 150
          void start()
        }
      : undefined
  const opening = project
  const archiveUndo = archived && (
    <div className="undo-archive">
      <span>已归档 · {archived.title}</span>
      <button onClick={() => modify(archived, { archived: false })}>撤销</button>
    </div>
  )
  function backToParent(row: Recent) {
    const link = links[row.id]
    const parent = list.regular.find((s) => s.id === link.from)
    if (!parent) return toast('来源会话不可用，请检查当前项目归档')
    if (canLeave()) reset(parent, false, undefined, false, link)
  }
  const menu = (s: Recent) => ({
    find: () => window.dispatchEvent(new Event('cc:find')),
    copy: async () => {
      try {
        await navigator.clipboard.writeText(s.id)
        toast('已复制会话 ID')
      } catch {
        window.prompt('请手动复制会话 ID', s.id)
      }
    },
    parent: links[s.id] ? { title: links[s.id].title, back: () => backToParent(s) } : undefined,
    draft: drafts.has(s.project.id + ':' + s.id),
    signal: s.id === active?.id ? signal : undefined,
    pinned: pinned.includes(s.id),
    current: s.project.id === id,
    disabled: busy,
    onPin: () => pin((p) => (p.includes(s.id) ? p.filter((v) => v !== s.id) : [s.id, ...p])),
    onRename: () => {
      open('rename')
      setPicked(s)
      setQuery(s.title)
    },
    onFork: () => {
      if (canLeave()) reset(s, true)
    },
    onProject: () => confirmProject(s.project, s),
  })
  const historyNotices = drafts.size > 0 && (
    <button className="saved-drafts" onClick={() => open('drafts')}>
      未发送草稿 · {drafts.size}
    </button>
  )
  const reload = () =>
    Promise.all([start(true), getCapabilities(project.id, true), native.reload(), nativeModel.reload()])
  const changeCount = git?.changes.length ? `${git.changes.length}${git.truncated ? '+' : ''}` : ''
  const gitStatus = changeCount ? `${changeCount} 个改动` : '无改动'
  const gitHint = `${panel === 'git' ? '收起' : '查看'} Git 改动 · ${gitStatus}`
  const branchHint = `切换分支 · ${git?.branch}`
  function switched(summary: GitSummary) {
    if (current.current !== opening.id) return
    setPreview(undefined)
    setGit(summary)
    void sync(opening)
    void getCapabilities(opening.id, true)
    void native.reload()
    void nativeModel.reload()
    toast('已切换到 ' + summary.branch)
  }
  const branches = (hide: () => void) => (
    <BranchPicker key={opening.id} project={opening.id} busy={busy} close={hide} onSwitched={switched} />
  )
  return (
    <ModelSources.Provider value={providers.providers}>
      <ClaudeProvider
        onCapture={capture}
        routing={routing}
        draftKey={draftKey}
        draftOrigin={{
          project,
          session: active?.id,
          fork: view.fork && active?.id === view.initial,
          title: active?.title || '新对话',
        }}
        setSignal={setSignal}
        onBranch={(to, point) => setLinks((v) => ({ ...v, [to]: point }))}
        focusPoint={view.focusPoint}
        fresh={fresh}
        checkChanges={() => setPanel('git')}
        reload={() => (active ? reset(active) : fresh())}
        threadList={list.adapter}
        initial={view.initial}
        fork={view.fork}
        project={project.id}
        prefs={initialMode ? { ...prefs, mode: initialMode } : prefs}
        inheritMode={!!initialMode && !legacyMode}
        settingsRevision={native.defaults?.revision}
        models={models}
        providersReady={!providers.loading && !providers.problem}
        pricing={pricing}
        editPricing={editPricing}
        change={change}
        caps={caps}
        editor={editor}
        open={open}
        toast={toast}
        agent={agent}
        setAgent={setAgent}
        busy={setBusy}
        active={(sessionId, title) =>
          setActive((s) =>
            s?.id === sessionId
              ? s
              : (sessions.find((row) => row.id === sessionId) ?? {
                  id: sessionId,
                  title,
                  updatedAt: Date.now(),
                  project: opening,
                }),
          )
        }
        onInit={(event) =>
          setCaps(
            (c) =>
              c && {
                ...c,
                mcp:
                  event.mcp?.map((m) => {
                    const prev = c.mcp.find((item) => item.name === m.name && item.status === m.status)
                    return { ...prev, ...m }
                  }) ?? c.mcp,
                models: c.models.map((model) =>
                  !models.active.provider &&
                  !models.unavailable &&
                  model.value === models.active.id &&
                  !model.resolvedModel &&
                  event.model
                    ? { ...model, resolvedModel: event.model }
                    : model,
                ),
              },
          )
        }
        onFinish={() => {
          void sync(opening)
          void start()
        }}
        openFiles={() => setPanel('files')}
        openChange={(file, snapshot) => {
          setPanel(snapshot || git?.changes.some((entry) => entry.path === file) ? 'git' : 'files')
          setPreview({ path: file, snapshot, fromTurn: true })
        }}
        showCliCommand={showCliCommand}
      >
        <main className="desk" data-immersive={immersive || undefined} data-chat={!!active || undefined}>
          {sidebar && (
            <Drawer floating={compact} label="对话侧栏" close={() => show(false)}>
              <aside className="sidebar">
                <div className="brand">
                  <span>{appName}</span>
                  <div className="space" />
                  <Icon
                    label="搜索对话"
                    title={'搜索对话 · ' + modifier + ' K'}
                    aria-keyshortcuts="Meta+K Control+K"
                    aria-haspopup="dialog"
                    onClick={() => open('search')}
                  >
                    <Search />
                  </Icon>
                  <Icon label="收起侧栏" onClick={toggleSide}>
                    <PanelLeft />
                  </Icon>
                </div>
                <nav>
                  <ThreadListPrimitive.New className="new">
                    <SquarePen />
                    新建对话<kbd>{modifier} ⇧ O</kbd>
                  </ThreadListPrimitive.New>
                  <button onClick={() => open('skills')}>
                    <Shapes />
                    技能
                  </button>
                  <button onClick={() => open('mcp')}>
                    <Plug />
                    MCP 服务
                  </button>
                </nav>
                <div className="history-groups" aria-label="最近对话" role="group">
                  {(['project', 'all'] as const).map((group) => (
                    <RecentList
                      key={project.id + ':' + group}
                      group={group}
                      folded={historyFolded[group]}
                      onToggle={() => setHistoryFolded((state) => ({ ...state, [group]: !state[group] }))}
                      title={searchScopes[group]}
                      rows={rowsByGroup[group]}
                      idOf={list.idOf}
                      activeId={group === 'project' ? active?.id : undefined}
                      menu={menu}
                      onSelect={closeDrawer}
                      more={group === 'all' ? more : undefined}
                      notices={group === 'project' && historyNotices}
                    />
                  ))}
                </div>
                {archiveUndo}
                <div className="sidebar-status">
                  <ClientStatus
                    info={info}
                    project={project}
                    caps={caps}
                    models={models}
                    problem={failure || capsError || providers.problem}
                    loading={refreshing || providers.loading}
                    refresh={() => Promise.all([reload(), providers.refresh()])}
                    open={open}
                  />
                  <Icon label="设置" onClick={() => open('settings')}>
                    <Settings />
                  </Icon>
                </div>
              </aside>
            </Drawer>
          )}
          <div className="workspace">
            <header className="top">
              <div className="top-start">
                {!sidebar && (
                  <Icon label="展开侧栏" onClick={toggleSide}>
                    <PanelLeft />
                  </Icon>
                )}
                <Menu
                  className="projects"
                  portalled={false}
                  label="切换项目"
                  button={
                    <button className="project" title={project.path}>
                      <Folder />
                      <span className="project-copy">
                        {project.name}
                        {currentSession && <small>{currentSession.title}</small>}
                      </span>
                      <ChevronDown />
                    </button>
                  }
                >
                  {(hide) => (
                    <>
                      {git?.branch && (
                        <div className="project-git-group">
                          <button
                            className="menu-item project-git"
                            aria-label={branchHint}
                            title={branchHint}
                            onClick={() => {
                              hide()
                              open('branches')
                            }}
                          >
                            <GitBranch />
                            <span>{git.branch}</span>
                            <small>切换分支</small>
                            <ChevronRight />
                          </button>
                          <button
                            className="menu-item project-changes"
                            title={gitHint}
                            aria-label={gitHint}
                            aria-pressed={panel === 'git'}
                            onClick={() => {
                              hide()
                              togglePanel('git')
                            }}
                          >
                            <GitCompare />
                            <span>查看改动</span>
                            <small>{gitStatus}</small>
                            <ChevronRight />
                          </button>
                          <hr />
                        </div>
                      )}
                      <div className="menu-label">最近项目</div>
                      {[project, ...info.projects.filter((p) => p.id !== id)].map((p) => (
                        <button
                          className="menu-item"
                          key={p.id}
                          onClick={() => {
                            hide()
                            confirmProject(p)
                          }}
                        >
                          <Folder />
                          <span>
                            {p.name}
                            <small>{p.path}</small>
                          </span>
                          {id === p.id && <Check className="tick" />}
                        </button>
                      ))}
                      <hr />
                      <button
                        className="menu-item"
                        onClick={() => {
                          hide()
                          open('project')
                        }}
                      >
                        <FolderPlus />
                        打开其他项目
                      </button>
                    </>
                  )}
                </Menu>
                {git?.branch && (
                  <>
                    <i />
                    <Menu
                      autoFocus
                      label="切换分支"
                      className="branch-menu"
                      button={
                        <button className="branch" title={branchHint} aria-label={branchHint}>
                          <GitBranch />
                          <span>{git.branch}</span>
                          <ChevronDown />
                        </button>
                      }
                    >
                      {branches}
                    </Menu>
                    {changeCount && (
                      <button
                        className="branch-changes"
                        onClick={() => togglePanel('git')}
                        title={gitHint}
                        aria-label={gitHint}
                        aria-pressed={panel === 'git'}
                      >
                        <span className="branch-badge">{changeCount}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
              <div className="top-title">
                {currentSession ? (
                  <>
                    <span title={currentSession.title}>{currentSession.title}</span>
                    <ThreadMenu header actions={menu(currentSession)} />
                  </>
                ) : (
                  immersive && <span>{project.name}</span>
                )}
              </div>
              <div className="top-end">
                <Icon
                  label="项目文件与变更"
                  className={panel ? 'on' : ''}
                  onClick={() => setPanel(panel ? null : 'files')}
                >
                  <PanelRight />
                </Icon>
                <Icon
                  label={immersive ? '退出沉浸模式' : '进入沉浸模式'}
                  className="focus-toggle"
                  onClick={toggleImmersive}
                  aria-pressed={immersive}
                  aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
                >
                  {immersive ? <Minimize /> : <Maximize />}
                </Icon>
                <i className="right-sep" />
                <Icon
                  label={theme === 'dark' ? '切换为浅色' : '切换为深色'}
                  onClick={() => change({ theme: theme === 'dark' ? 'light' : 'dark' })}
                >
                  {theme === 'dark' ? <Sun /> : <Moon />}
                </Icon>
              </div>
            </header>
            {!sidebar && !busy && archiveUndo}
            <MessageWorkspace.Provider
              value={{
                id: project.id,
                path: project.path,
                openFile: (path, line) => {
                  setPanel('files')
                  setPreview({ path, line })
                },
              }}
            >
              <Chat key={view.key} lastActivity={lastActivity} />
            </MessageWorkspace.Provider>
          </div>
          {panel && (
            <Drawer floating={floating && !immersive} label="文件与变更" close={() => setPanel(null)}>
              <div className="files-panel">
                <Suspense fallback={<Waiting />}>
                  <Files
                    project={project.id}
                    tab={panel}
                    preview={preview}
                    git={git}
                    onBranches={() => open('branches')}
                    onRefresh={() => void sync(project)}
                    thread={draftKey}
                    onReview={(text) => {
                      editor.current?.insert('\n' + text + '\n')
                      if (floating) setPanel(null)
                    }}
                    onTab={setPanel}
                    onClose={() => setPanel(null)}
                    onAttach={(path) => {
                      editor.current?.insert('@' + (/\s/.test(path) ? JSON.stringify(path) : path) + ' ')
                      if (floating) setPanel(null)
                    }}
                  />
                </Suspense>
              </div>
            </Drawer>
          )}
          {routing.dialog}
          {(overlay === 'models' || (overlay === 'pricing' && returnModel)) && (
            <ModelManager
              controls={models}
              providers={providers}
              back={fromSettings ? () => open('settings') : undefined}
              initial={returnModel}
              pricing={pricing}
              onPrice={(model) =>
                editPricing(model.raw === 'default' ? '' : model.raw, model.id, model.provider?.id ?? 'local')
              }
              refreshing={refreshing}
              problem={capsError}
              refresh={() => {
                void getCapabilities(project.id, true)
                void nativeModel.reload()
              }}
              close={close}
              busy={busy}
            />
          )}
          {overlay === 'pricing' && (
            <PricingSettings
              close={close}
              providers={providers.providers}
              initialProvider={pricingModel == null ? (models.active.provider?.id ?? 'local') : pricingProvider}
              value={pricing}
              onChange={savePricing}
              initialModel={pricingModel ?? (selectedModel === 'default' ? '' : selectedModel)}
              models={[
                ...new Set(
                  [pricingModel, selectedModel, ...models.list.map((m) => m.raw)].filter(
                    (name): name is string => !!name && name !== 'default',
                  ),
                ),
              ]}
              back={backFromPricing ?? close}
            />
          )}
          {(overlay === 'skills' || overlay === 'mcp' || overlay === 'plugins') && (
            <Suspense
              fallback={
                <Modal title={names[overlay]} close={close}>
                  <Waiting />
                </Modal>
              }
            >
              <ExtensionManager
                key={project.id + overlay}
                mode={overlay}
                project={project}
                nativePicker={info.nativePicker}
                caps={caps}
                problem={capsError}
                refreshing={refreshing}
                close={close}
                toast={toast}
                busy={busy}
                refresh={(snapshot) => {
                  if (current.current !== project.id) return
                  if (snapshot) {
                    capabilityRequest.current++
                    setRefreshing(false)
                    setCapsError('')
                    setCaps(snapshot)
                  } else void getCapabilities(project.id, true)
                }}
                guide={() => showCliCommand('/mcp')}
                insert={(name) => {
                  close()
                  editor.current?.insert('/' + name + ' ')
                }}
              />
            </Suspense>
          )}
          {overlay && !['skills', 'mcp', 'plugins', 'models', 'pricing'].includes(overlay) && (
            <Modal
              title={names[overlay]}
              close={close}
              className={'dialog-' + overlay}
              headerAction={
                overlay === 'search' && (
                  <button type="button" className="archive-link" onClick={() => open('archive')}>
                    <Archive size={15} />
                    当前项目归档
                  </button>
                )
              }
              back={
                overlay === 'archive'
                  ? () => open('search')
                  : overlay === 'cli' && cli?.command === '/mcp'
                    ? () => open('mcp')
                    : overlay === 'preview' && previousOverlay === 'archive'
                      ? () => open('archive')
                      : overlay === 'shortcuts' && previousOverlay === 'settings'
                        ? () => open('settings')
                        : undefined
              }
            >
              {overlay === 'branches' && branches(close)}
              {['search', 'agents'].includes(overlay) && (
                <label className="search">
                  <Search size={18} />
                  <input
                    autoFocus
                    ref={searchField}
                    aria-label={overlay === 'search' ? '搜索对话' : undefined}
                    placeholder={
                      overlay === 'search'
                        ? body
                          ? '搜索当前项目的对话正文…'
                          : '搜索标题、项目或会话 ID…'
                        : '搜索智能体…'
                    }
                    value={query}
                    onChange={(e) => {
                      highlight(0)
                      setQuery(e.target.value)
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      const rows = e.currentTarget
                        .closest('.dialog')
                        ?.querySelectorAll<HTMLButtonElement>('.results button.menu-item')
                      if (!rows?.length) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        rows[cursor]?.click()
                      }
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault()
                        highlight((cursor + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
                      }
                    }}
                  />
                </label>
              )}
              {overlay === 'search' && (
                <>
                  <div className="scope-filter" role="group" aria-label="搜索范围">
                    {(Object.keys(searchScopes) as SearchScope[]).map((k) => (
                      <button
                        key={k}
                        aria-pressed={searchScope === k}
                        onClick={() => {
                          highlight(0)
                          searchIn(k)
                          searchField.current?.focus()
                        }}
                      >
                        {searchScopes[k]}
                      </button>
                    ))}
                  </div>
                  {body && (
                    <div className="search-info">
                      {results.busy ? (
                        '正在本地查找…'
                      ) : results.error ? (
                        <button onClick={results.retry}>正文查找失败，重试</button>
                      ) : results.skipped ? (
                        '部分会话不可读'
                      ) : (
                        '仅查找当前项目的非归档对话'
                      )}
                    </div>
                  )}
                  {searchScope === 'all' && info.more && (
                    <div className="search-info">
                      已载入最近 {limit.current} 条跨项目记录和置顶对话{' '}
                      {more && <button onClick={more}>加载更多</button>}
                    </div>
                  )}
                  {(!body || filtered.length > 0 || (query.trim() && !results.busy && !results.error)) && (
                    <ThreadResults rows={filtered} close={close} />
                  )}
                  {!filtered.length && query.trim() && !results.busy && (
                    <div className="scope-filter">
                      <button
                        onClick={() => {
                          setQuery('')
                          highlight(0)
                          searchField.current?.focus()
                        }}
                      >
                        清空搜索
                      </button>
                    </div>
                  )}
                </>
              )}
              {overlay === 'drafts' && (
                <div className="results">
                  <p className="quiet">草稿只保留在本页内存中，刷新后清除。</p>
                  {Array.from(drafts, ([key, d]) => (
                    <button
                      key={key}
                      className="menu-item"
                      onClick={() => {
                        if (!canLeave()) return
                        const row = d.session
                          ? { id: d.session, title: d.title, updatedAt: Date.now(), project: d.project }
                          : undefined
                        if (d.project.id === id) reset(row, d.fork, key.slice(id!.length + 1))
                        else {
                          confirmProject(d.project, row)
                          selectDraft(key)
                        }
                      }}
                    >
                      <span>
                        {d.title} · {d.project.name}
                        <small>{d.text.slice(0, 80) || d.attachments.length + ' 个附件'}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {overlay === 'preview' && picked && <Preview session={picked} />}
              {overlay === 'archive' && (
                <>
                  <div className="search-info">当前项目 · {project.name}</div>
                  <ThreadResults
                    rows={list.archived.filter((s) => s.project.id === id)}
                    archive
                    preview={readOnly}
                    close={close}
                  />
                </>
              )}
              {overlay === 'rename' && picked && (
                <RenameForm id={list.idOf(picked)} value={query} set={setQuery} />
              )}
              {overlay === 'project' && (
                <form
                  className="padded"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void choose()
                  }}
                >
                  {picked && <p className="trim">继续对话 · {picked.title}</p>}
                  <p>仅打开受信任的项目。Claude Code 会加载该目录的配置、工具和钩子。</p>
                  <input
                    className="field"
                    placeholder="项目文件夹的绝对路径"
                    value={path}
                    onChange={(e) => {
                      invalidateProject()
                      setPicked(undefined)
                      selectDraft(undefined)
                      setPath(e.target.value)
                    }}
                    autoFocus
                  />
                  {problem && <p className="error">{problem}</p>}
                  <div className="actions">
                    {info.nativePicker && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={openingProject}
                        onClick={() => choose(true)}
                      >
                        <FolderOpen size={15} />
                        选择文件夹
                      </button>
                    )}
                    <button className="primary" disabled={!path.trim() || openingProject}>
                      {openingProject ? '正在打开…' : '打开项目'}
                    </button>
                  </div>
                </form>
              )}
              {overlay === 'agents' &&
                !caps &&
                (capsError ? (
                  <div className="padded">
                    <p>{capsError}</p>
                    <button className="secondary" onClick={reload}>
                      重试
                    </button>
                  </div>
                ) : (
                  <Waiting text="正在读取 Claude Code 配置…" />
                ))}
              {overlay === 'agents' && caps && (
                <div className="results">
                  {find('默认智能体') && (
                    <button
                      className="menu-item"
                      onClick={() => {
                        setAgent(undefined)
                        close()
                      }}
                    >
                      <Bot />
                      默认智能体{!agent && <Check className="tick" />}
                    </button>
                  )}
                  {!find('默认智能体') && !caps.agents.some((a) => find(a.name + ' ' + a.description)) && (
                    <p className="quiet">
                      没有匹配的智能体 <button onClick={() => setQuery('')}>清空搜索</button>
                    </p>
                  )}
                  {caps.agents
                    .filter((a) => find(a.name + ' ' + a.description))
                    .map((a) => (
                      <button
                        className="menu-item"
                        key={a.name}
                        onClick={() => {
                          setAgent(a.name)
                          close()
                        }}
                      >
                        <Bot />
                        <span>
                          {a.name}
                          <small>{a.description}</small>
                        </span>
                        {agent === a.name && <Check className="tick" />}
                      </button>
                    ))}
                </div>
              )}
              {overlay === 'cli' && cli && (
                <div className="padded cli-guide">
                  <p>
                    在系统终端进入项目目录，运行以下命令{cli.sessionId ? '继续当前会话' : '启动 Claude Code'}。
                  </p>
                  <CommandLine text={cli.sessionId ? 'claude --resume ' + cli.sessionId : 'claude'} />
                  <p>启动后，在 Claude Code 中输入</p>
                  <CommandLine text={cli.command} />
                </div>
              )}
              {overlay === 'shortcuts' && (
                <div className="results">
                  {hotkeys(prefs).map(([text, keys]) => (
                    <div className="menu-item" key={text}>
                      {text}
                      <kbd>{keys}</kbd>
                    </div>
                  ))}
                </div>
              )}
              {overlay === 'settings' && (
                <WorkbenchSettings
                  guard={settingsGuard}
                  onDefaults={acceptNativeDefaults}
                  prefs={prefs}
                  change={change}
                  project={project}
                  caps={caps}
                  storageWarning={storageWarning}
                  toast={toast}
                  modelName={
                    models.unavailable
                      ? '重新选择模型'
                      : [models.active.provider?.name, models.active.label].filter(Boolean).join(' · ')
                  }
                  rateCount={pricing.overrides.length}
                  manageModels={() => open('models')}
                  managePricing={() => editPricing()}
                  shortcuts={() => open('shortcuts')}
                />
              )}
            </Modal>
          )}
          {message && (sidebar || message !== '已归档' || !archived || busy) && (
            <div role="status" className="toast">
              {message}
            </div>
          )}
        </main>
      </ClaudeProvider>
    </ModelSources.Provider>
  )
}
