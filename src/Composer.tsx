import {
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useImperativeHandle,
  type Ref,
  type KeyboardEvent,
} from 'react'
import {
  AttachmentPrimitive,
  ComposerPrimitive,
  useAui,
  useAuiEvent,
  useAuiState,
  type Attachment,
  type DirectiveFormatter,
  type TriggerAdapter,
  type TriggerItem,
} from '@assistant-ui/react'
import { ContextRing } from './TurnSummary'
import type { CompactAction } from './claudeRuntime'
import { attachmentLimit, rejectedFiles } from './attachments'
import './composer.css'
import {
  ArrowUp,
  AtSign,
  Bot,
  Check,
  ChevronDown,
  File,
  FileText,
  FolderOpen,
  ImagePlus,
  ListChecks,
  Mic,
  MicOff,
  Plus,
  ShieldCheck,
  ShieldX,
  Shield,
  FilePenLine,
  ListPlus,
  Slash,
  Square,
  X,
} from 'lucide-react'
import {
  api,
  Icon,
  Modal,
  isLocal,
  useMedia,
  Menu,
  modes,
  shortcuts,
  type Preferences,
  type SetPrefs,
  type Overlay,
} from './ui'
import type { Capabilities, ContextUsage, Mode } from '../shared/claude'
import type { FileSearch } from '../shared/files'

import { InferencePicker, ModelPicker } from './ModelSettings'
import { claudeOverrides, sessionOptions, type ModelControls } from './models'

export type Editor = {
  insert: (value: string, replace?: boolean) => void
  focus: () => void
}
type Props = {
  editor: Ref<Editor>
  models: ModelControls
  prefs: Preferences
  inheritMode?: boolean
  change: SetPrefs
  project: string
  caps?: Capabilities
  agent?: string
  setAgent: (name?: string) => void
  open: (k: Overlay) => void
  toast: (text: string) => void
  openFiles: () => void
  blocked?: boolean
  home: boolean
  usage?: ContextUsage
  compact: CompactAction
}

// Claude Code expects literal /commands and @paths in the submitted text.
const claudeFormatter: DirectiveFormatter = {
  serialize({ type, label }) {
    if (type === 'command') return '/' + label
    return '@' + (/\s/.test(label) ? JSON.stringify(label) : label)
  },
  parse(text) {
    return [{ kind: 'text', text }]
  },
}

const flatResults = { categories: () => [], categoryItems: () => [] }

function TriggerItems({
  onQuery,
  notice,
  retry,
}: {
  onQuery?: (query: string | null) => void
  notice?: string
  retry?: () => void
}) {
  const { open, query, highlightedItemId, isLoading } =
    ComposerPrimitive.unstable_useTriggerPopoverScopeContext()
  useEffect(() => {
    onQuery?.(open ? query : null)
  }, [open, query, onQuery])
  useEffect(() => {
    if (highlightedItemId) document.getElementById(highlightedItemId)?.scrollIntoView({ block: 'nearest' })
  }, [highlightedItemId])
  return (
    <>
      {notice && (
        <div className="match-notice" role="status">
          {notice}
          {retry && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={retry}>
              重试
            </button>
          )}
        </div>
      )}
      <ComposerPrimitive.TriggerPopoverItems>
        {(items) =>
          items.length ? (
            items.map((item, index) => (
              <ComposerPrimitive.TriggerPopoverItem
                key={item.id}
                item={item}
                index={index}
                data-command={item.type === 'command' ? '/' + item.label : undefined}
              >
                {item.type === 'file' ? <File size={15} /> : <Slash size={14} />}
                {item.type === 'file' ? (
                  <span className="file-match" title={item.label}>
                    <b>{item.label.split('/').at(-1)}</b>
                    <small dir="rtl">
                      {item.label.slice(0, item.label.lastIndexOf('/') + 1) || '项目根目录'}
                    </small>
                  </span>
                ) : (
                  <>
                    <b>{item.label}</b>
                    <span>{item.description}</span>
                  </>
                )}
              </ComposerPrimitive.TriggerPopoverItem>
            ))
          ) : notice ? null : (
            <span className="empty-matches" role="status">
              {isLoading ? '正在查找…' : '无匹配 · 按 Esc 退出'}
            </span>
          )
        }
      </ComposerPrimitive.TriggerPopoverItems>
    </>
  )
}

function Triggers({ project, caps, focused }: { project: string; caps?: Capabilities; focused: boolean }) {
  const [query, setQuery] = useState<string | null>(null)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{
    query: string
    items: TriggerItem[]
    error?: string
    partial?: boolean
  }>()
  useEffect(() => {
    if (query === null) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { files, truncated } = await api<FileSearch>(
          'files/search?project=' + project + '&q=' + encodeURIComponent(query),
          undefined,
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        )
        if (controller.signal.aborted) return
        setResult({
          query,
          partial: truncated,
          items: files.map((label) => ({ type: 'file', label, id: encodeURIComponent(label) })),
        })
      } catch (e) {
        if (!controller.signal.aborted)
          setResult({
            query,
            items: [],
            error: e instanceof Error && e.name === 'TimeoutError' ? '查找超时' : '文件查找失败',
          })
      }
    }, 70)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, project, attempt])
  const files = useMemo<TriggerAdapter>(
    () => ({ ...flatResults, search: (q) => (result?.query === q ? result.items : []) }),
    [result],
  )
  const commands = useMemo<TriggerAdapter>(() => {
    const items = [
      ...shortcuts,
      ...(caps?.commands.filter((c) => !shortcuts.some((a) => a.name === c.name)) || []),
    ].map(({ name, description }) => ({ id: name, type: 'command', label: name, description }))
    return {
      ...flatResults,
      search: (q) => {
        const match = q.toLowerCase()
        return items
          .filter((c) => c.label.toLowerCase().includes(match))
          .sort((a, b) => Number(!a.label.startsWith(match)) - Number(!b.label.startsWith(match)))
      },
    }
  }, [caps?.commands])
  return (
    <>
      <ComposerPrimitive.TriggerPopover
        char="@"
        aria-label="引用项目文件"
        className="matches popover"
        adapter={focused ? files : undefined}
        isLoading={result?.query !== query}
      >
        <ComposerPrimitive.TriggerPopover.Directive formatter={claudeFormatter} />
        <TriggerItems
          onQuery={setQuery}
          notice={
            result?.query === query
              ? result.error || (result.partial ? '仅查找了部分文件，可输入子目录缩小范围' : undefined)
              : undefined
          }
          retry={
            result?.error
              ? () => {
                  setResult(undefined)
                  retry((v) => v + 1)
                }
              : undefined
          }
        />
      </ComposerPrimitive.TriggerPopover>
      <ComposerPrimitive.TriggerPopover
        char="/"
        aria-label="斜杠命令"
        className="matches popover"
        adapter={focused ? commands : undefined}
      >
        <ComposerPrimitive.TriggerPopover.Directive formatter={claudeFormatter} />
        <TriggerItems />
      </ComposerPrimitive.TriggerPopover>
    </>
  )
}

export function DraftQuote() {
  return (
    <ComposerPrimitive.Quote className="quote-draft">
      <ComposerPrimitive.QuoteText />
      <ComposerPrimitive.QuoteDismiss type="button" className="icon-btn" aria-label="移除引用">
        <X size={14} />
      </ComposerPrimitive.QuoteDismiss>
    </ComposerPrimitive.Quote>
  )
}

export function DraftAttachment({ removed }: { removed?: (item: Attachment) => void }) {
  const [preview, show] = useState(false)
  const attachment = useAuiState((s) => s.attachment)
  const { file, content, name, type } = useAuiState((s) => s.attachment)
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!file || type !== 'image') return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file, type])
  const image = content?.find((part) => part.type === 'image')?.image || src
  return (
    <AttachmentPrimitive.Root className="draft-file">
      <button type="button" title={'预览 ' + name} onClick={() => show(true)}>
        {image ? <img src={image} alt="" /> : <FileText size={15} />}
        <span>
          <AttachmentPrimitive.Name />
        </span>
      </button>
      <AttachmentPrimitive.Remove
        title={'移除 ' + name}
        aria-label={'移除 ' + name}
        onClick={(e) => {
          removed?.(attachment)
          const form = e.currentTarget.closest('form')
          requestAnimationFrame(() => form?.querySelector<HTMLElement>('.draft-file button,textarea')?.focus())
        }}
      >
        <X size={13} />
      </AttachmentPrimitive.Remove>
      {preview && (
        <Modal title={name} close={() => show(false)} className="preview-attachment">
          <div className="padded">
            {image ? (
              <img src={image} alt={name} />
            ) : (
              <pre>{content?.find((p) => p.type === 'text')?.text || '空文本'}</pre>
            )}
          </div>
        </Modal>
      )}
    </AttachmentPrimitive.Root>
  )
}
const shortMode: Record<Mode, string> = {
  default: '默认',
  auto: '自动',
  plan: '计划',
  acceptEdits: '编辑',
  dontAsk: '拒绝',
}
const modeIcon = {
  default: Shield,
  auto: ShieldCheck,
  plan: ListChecks,
  acceptEdits: FilePenLine,
  dontAsk: ShieldX,
}
function references(text: string) {
  return [...text.matchAll(/(?:^|\s)(@(?:"(?:\\.|[^"\\])+"|[^\s"]+))/g)].map((m) => ({
    text: m[1],
    at: m.index! + m[0].length - m[1].length,
  }))
}

export function Composer({
  editor,
  models,
  prefs,
  change,
  project,
  caps,
  agent,
  setAgent,
  inheritMode,
  open,
  toast,
  openFiles,
  home,
  blocked,
  usage,
  compact,
}: Props) {
  const aui = useAui()
  const field = useRef<HTMLTextAreaElement>(null)
  const uploader = useRef<HTMLButtonElement>(null)
  const [focused, focus] = useState(false)
  const [context, showContext] = useState(false)
  const [errors, report] = useState<string[]>([])
  const [removed, undo] = useState<Attachment>()
  const [fallbackUndo, saveUndo] = useState<{ text: string; start: number; end: number; next: string }>()
  const narrow = useMedia('(max-width: 460px)')
  const short = useMedia('(max-height:510px)')
  const text = useAuiState((s) => s.composer.text)
  const quote = useAuiState((s) => s.composer.quote)
  const canSend = useAuiState((s) => s.composer.canSend)
  const busy = useAuiState((s) => s.thread.isRunning)
  const refs = useMemo(() => references(text), [text])
  const ModeIcon = modeIcon[prefs.mode]
  const attachments = useAuiState((s) => s.composer.attachments)
  // Prepare only a blank session. Further keystrokes don't restart the timer
  // or send draft content, and submitting never waits for this optional hint.
  const claude = claudeOverrides(prefs, project)
  const preparing =
    !claude?.instructions &&
    !claude?.maxBudgetUsd &&
    home &&
    focused &&
    !busy &&
    !blocked &&
    !models.unavailable &&
    !models.native?.pending &&
    /^\s*[^\s/]/.test(text)
  const launch = preparing
    ? JSON.stringify(sessionOptions(project, models.active, prefs.mode, agent, claude, inheritMode))
    : ''
  useEffect(() => {
    if (!launch) return
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible') void api('claude/prepare', JSON.parse(launch)).catch(() => {})
    }, 180)
    return () => clearTimeout(timer)
  }, [launch])
  const canCancel = useAuiState((s) => s.composer.canCancel)
  const canDictate = useAuiState((s) => s.thread.capabilities.dictation)
  const dictating = useAuiState((s) => !!s.composer.dictation)
  // A permission form or session switch can unmount the input mid-dictation.
  useEffect(() => {
    if (!dictating) return
    if (blocked) {
      aui.composer.stopDictation()
      return
    }
    const stop = aui.composer.stopDictation
    return () => stop()
  }, [aui, dictating, blocked])
  const voiceError = useAuiState((s) => s.composer.lastDictationEnd?.error)
  useEffect(() => {
    if (voiceError) toast('语音识别失败，请检查麦克风权限与浏览器识别服务')
  }, [voiceError])
  useAuiEvent('composer.attachmentAddError', ({ message }) => report((prev) => [...prev, message]))
  useAuiEvent('composer.send', () => undo(undefined))
  useAuiEvent('composer.attachmentAdd', () => {
    if (!blocked) field.current?.focus({ preventScroll: true })
  })
  const limit = attachmentLimit(attachments)
  useLayoutEffect(() => {
    if (!limit) return
    const rejected = rejectedFiles(attachments)
    report((prev) => [...prev, ...rejected.map((row) => row.error)])
    for (const { id } of rejected) void aui.composer.attachment({ id }).remove()
  }, [attachments, aui])
  useEffect(() => {
    if (!removed) return
    const timer = setTimeout(() => undo(undefined), 6000)
    return () => clearTimeout(timer)
  }, [removed])
  useLayoutEffect(() => {
    const root = field.current?.form
    if (!root || !focused) return
    function position() {
      if (!root) return
      const rect = root.getBoundingClientRect(),
        v = window.visualViewport
      const availableTop = root.closest('.home')?.getBoundingClientRect().top ?? 0
      const above = rect.top - Math.max(availableTop, v?.offsetTop ?? 0) - 12,
        below = (v?.height ?? innerHeight) + (v?.offsetTop ?? 0) - rect.bottom - 12
      root.dataset.matches = below > above ? 'below' : 'above'
      root.style.setProperty('--match-height', Math.max(64, above, below) + 'px')
    }
    const observer = new ResizeObserver(position)
    observer.observe(root)
    window.visualViewport?.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    position()
    return () => {
      observer.disconnect()
      window.visualViewport?.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [focused])
  function insert(value: string, replace = false) {
    const current = aui.composer.getState().text,
      input = field.current
    const start = replace ? 0 : (input?.selectionStart ?? current.length)
    const end = replace ? current.length : (input?.selectionEnd ?? current.length)
    const before = current.slice(0, start),
      after = current.slice(end)
    const slash = value.startsWith('/')
    const prefix =
      replace || !before ? '' : slash ? (/\n$/.test(before) ? '' : '\n') : /\s$/.test(before) ? '' : ' '
    const suffix = after && !/^\s/.test(after) && !/\s$/.test(value) ? ' ' : ''
    const next = before + prefix + value + suffix + after
    const cursor = (before + prefix + value).length
    saveUndo({ text: current, start, end, next })
    aui.composer.setText(next)
    if (blocked) toast('已加入草稿，审批结束后可查看')
    requestAnimationFrame(() => {
      if (!blocked) input?.focus({ preventScroll: true })
      input?.setSelectionRange(cursor, cursor)
    })
  }
  useImperativeHandle(editor, () => ({ insert, focus: () => field.current?.focus() }))
  function keys(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const input = e.currentTarget
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === 'z' &&
      !e.shiftKey &&
      fallbackUndo?.next === input.value
    ) {
      e.preventDefault()
      const { text, start, end } = fallbackUndo
      aui.composer.setText(text)
      saveUndo(undefined)
      requestAnimationFrame(() => input.setSelectionRange(start, end))
      return
    }
    if (
      (e.key === 'Tab' && e.shiftKey && prefs.planShortcut === 'shiftTab') ||
      (e.altKey && e.code === 'KeyP' && prefs.planShortcut === 'altP')
    ) {
      if (prefs.mode === 'default' || prefs.mode === 'auto' || prefs.mode === 'acceptEdits') {
        e.preventDefault()
        change({ mode: 'plan' })
        toast('已切换到计划模式')
      }
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    const popover = document.getElementById(input.getAttribute('aria-controls') || '')
    const option = document.getElementById(input.getAttribute('aria-activedescendant') || '')
    if (
      popover?.getAttribute('aria-label') === '引用项目文件' ||
      input.form?.querySelector('.matches[aria-label="引用项目文件"]')
    ) {
      if (!option || e.ctrlKey || e.metaKey) {
        e.preventDefault()
        if (option) option.click()
      }
      return
    }
    if (
      popover &&
      (prefs.sendKey === 'enter' || e.metaKey || e.ctrlKey) &&
      (!option || e.ctrlKey || e.metaKey || input.value === option.dataset.command)
    ) {
      e.preventDefault()
      input.form?.requestSubmit()
    }
  }
  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.Root
        className={'composer' + (home ? ' welcome-box' : '')}
        onSubmit={(e) => {
          if (limit || blocked) e.preventDefault()
          if (busy && isLocal(text)) {
            e.preventDefault()
            toast('请在本轮结束后执行本地命令')
          }
        }}
      >
        <Triggers project={project} caps={caps} focused={focused} />
        {isLocal(text) && (attachments.length > 0 || quote) && (
          <div className="queue-note">
            <span>本地命令不会发送附件或引用</span>
            <button type="button" onClick={() => insert('请讨论以下文字：\\n' + text, true)}>
              改成普通文本
            </button>
          </div>
        )}
        {errors.length > 0 && (
          <details className="draft-errors">
            <summary>
              已加入 {attachments.length} 个附件 · {errors.length} 个未加入
            </summary>
            {errors.map((msg, i) => (
              <div key={i}>{msg}</div>
            ))}
            <button
              type="button"
              onClick={() => {
                report([])
                uploader.current?.click()
              }}
            >
              重新选择
            </button>
            <button type="button" onClick={() => report([])}>
              知道了
            </button>
          </details>
        )}
        {removed && (
          <div className="queue-note">
            <span>已移除 {removed.name}</span>
            <button
              type="button"
              onClick={() => {
                const item = removed.content
                  ? {
                      name: removed.name,
                      type: removed.type,
                      content: removed.content,
                      contentType: removed.contentType,
                    }
                  : removed.file
                if (item) void aui.composer.addAttachment(item).catch(() => toast('请重新添加 ' + removed.name))
                undo(undefined)
              }}
            >
              撤销
            </button>
          </div>
        )}
        {(refs.length > 0 || attachments.length >= 3 || quote) && (
          <button type="button" className="context-check" onClick={() => showContext(true)}>
            {[
              refs.length && refs.length + ' 个路径',
              attachments.length && attachments.length + ' 个附件',
              quote && '引用消息',
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            <ChevronDown size={13} />
          </button>
        )}
        {context && (
          <Modal title="检查发送内容" close={() => showContext(false)}>
            <div className="results">
              {refs.length > 0 && <div className="menu-label">路径引用 · 工具读取时才获取内容</div>}
              {refs.map((r) => (
                <div className="menu-item" key={r.at}>
                  <span>{r.text}</span>
                  <Icon
                    label={'移除 ' + r.text}
                    onClick={() => aui.composer.setText(text.slice(0, r.at) + text.slice(r.at + r.text.length))}
                  >
                    <X />
                  </Icon>
                </div>
              ))}
              {attachments.length > 0 && (
                <>
                  <div className="menu-label">附带全文或原图</div>
                  <div className="attachments context-list">
                    <ComposerPrimitive.Attachments>
                      {() => <DraftAttachment removed={undo} />}
                    </ComposerPrimitive.Attachments>
                  </div>
                </>
              )}
              {quote && (
                <>
                  <div className="menu-label">引用消息</div>
                  <DraftQuote />
                </>
              )}
              {!quote && !attachments.length && !refs.length && <p className="quiet">已移除所有上下文</p>}
            </div>
          </Modal>
        )}
        {!short && <DraftQuote />}
        <div className="attachments">
          {agent && (
            <div className="draft-file">
              <button type="button" onClick={() => open('agents')}>
                <Bot size={15} />
                <span title={agent}>{agent}</span>
              </button>
              <Icon label="移除智能体" onClick={() => setAgent()}>
                <X size={13} />
              </Icon>
            </div>
          )}
          {dictating && (
            <ComposerPrimitive.StopDictation className="dictate active" title="停止语音输入">
              <MicOff size={15} />
              停止语音输入
            </ComposerPrimitive.StopDictation>
          )}
          {attachments.length < 3 && (
            <ComposerPrimitive.Attachments>
              {() => <DraftAttachment removed={undo} />}
            </ComposerPrimitive.Attachments>
          )}
        </div>
        <ComposerPrimitive.Input
          ref={field}
          cancelOnEscape={false}
          placeholder={narrow ? '描述任务，/ 命令，@ 文件' : '描述任务，输入 / 选择命令，@ 引用文件'}
          aria-label="向 Claude 发送消息"
          autoFocus={false}
          minRows={home ? 2 : 1}
          maxRows={short ? 2 : narrow ? 5 : 8}
          onKeyDown={keys}
          submitMode={prefs.sendKey}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
        />
        {busy && canSend && (
          <button type="submit" className="queue-send">
            <ListPlus size={16} />
            本轮结束后发送
          </button>
        )}
        <div className="composer-tools">
          {/* Stay mounted while the menu closes so assistant-ui keeps the file picker's scope alive. */}
          <ComposerPrimitive.AddAttachment hidden ref={uploader} />
          <Menu
            side="top"
            button={
              <Icon className="add" label="添加附件或上下文">
                <Plus />
              </Icon>
            }
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close()
                    uploader.current?.click()
                  }}
                >
                  <ImagePlus />
                  上传图片或文本
                </button>
                {canDictate && !dictating && (
                  <ComposerPrimitive.Dictate className="menu-item" onClick={close}>
                    <Mic />
                    <span>
                      语音输入 · 浏览器识别<small>音频可能发送到浏览器的语音识别服务</small>
                    </span>
                  </ComposerPrimitive.Dictate>
                )}
                {!canDictate && <div className="menu-label">浏览器不支持听写，可用系统语音输入</div>}
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close()
                    insert('@')
                  }}
                >
                  <AtSign />
                  引用项目文件
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close()
                    openFiles()
                  }}
                >
                  <FolderOpen />
                  浏览项目
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close()
                    open('agents')
                  }}
                >
                  <Bot />
                  选择智能体
                </button>
              </>
            )}
          </Menu>
          <i />
          <Menu
            side="top"
            className="mode-options"
            button={
              <button
                type="button"
                className={'choice mode ' + (prefs.mode === 'default' ? '' : 'changed')}
                aria-label={modes[prefs.mode][0]}
                title={modes[prefs.mode][0]}
              >
                <ModeIcon />
                <span className="full-mode">{modes[prefs.mode][0]}</span>
                <span className="short-mode">{shortMode[prefs.mode]}</span>
                <ChevronDown />
              </button>
            }
          >
            {(close) => (
              <>
                <div className="menu-label">权限模式</div>
                {(Object.keys(modes) as Mode[]).map((mode) => (
                  <button
                    type="button"
                    className="menu-item"
                    key={mode}
                    onClick={() => {
                      change({ mode })
                      close()
                    }}
                  >
                    <span>
                      {modes[mode][0]}
                      <small>{modes[mode][1]}</small>
                    </span>
                    {prefs.mode === mode && <Check className="tick" />}
                  </button>
                ))}
              </>
            )}
          </Menu>
          <div className="space" />
          {!home && <ContextRing usage={usage} compact={compact} />}
          <ModelPicker controls={models} manage={() => open('models')} />
          <InferencePicker controls={models} />
          {canCancel ? (
            <ComposerPrimitive.Cancel aria-label="停止生成" title="停止生成" className="icon-btn send">
              <span>
                <Square className="stop-icon" fill="currentColor" />
              </span>
            </ComposerPrimitive.Cancel>
          ) : (
            <ComposerPrimitive.Send title="发送" aria-label="发送" className="icon-btn send" disabled={!!limit}>
              <span>
                <ArrowUp />
              </span>
            </ComposerPrimitive.Send>
          )}
        </div>
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  )
}
