import {
  Fragment,
  useState,
  useEffect,
  useRef,
  type ReactNode,
  type ReactElement,
  type ButtonHTMLAttributes,
} from 'react'
import { Dialog, Popover } from 'radix-ui'
import { ArrowLeft, Check, Copy, LoaderCircle, X } from 'lucide-react'
import type { Mode, Effort, ClaudePreferences } from '../shared/claude'
import type { ModelPreferences } from './models'

export function usePreference<T>(name: string, fallback: T) {
  const key = 'ccdesk.' + name
  const [value, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || '') ?? fallback
    } catch {
      return fallback
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      window.dispatchEvent(new Event('cc:storage-error'))
    }
  }, [key, value])
  return [value, set] as const
}
export function useMedia(query: string) {
  const [matches, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const m = matchMedia(query)
    const update = () => set(m.matches)
    m.addEventListener('change', update)
    return () => m.removeEventListener('change', update)
  }, [query])
  return matches
}
export function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
export async function response(path: string, body?: unknown, method = 'POST', signal?: AbortSignal) {
  const r = await fetch(
    '/api/' + path,
    body
      ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }
      : { signal },
  )
  if (!r.ok)
    throw Object.assign(Error((await r.json().catch(() => null))?.error || '请求失败 · ' + r.status), {
      status: r.status,
    })
  return r
}
export async function api<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal): Promise<T> {
  return (await response(path, body, method, signal)).json()
}
export function Icon({
  label,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" title={label} aria-label={label} className={'icon-btn ' + className} {...props} />
  )
}
export function CopyText({ text }: { text: string }) {
  const [done, set] = useState(false)
  return (
    <Icon
      label={done ? '已复制' : '复制'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set(true)
          setTimeout(() => set(false), 1600)
        } catch {
          window.prompt('剪贴板不可用，请手动复制', text)
        }
      }}
    >
      {done ? <Check /> : <Copy />}
    </Icon>
  )
}
export function CommandLine({ text }: { text: string }) {
  return (
    <div className="cli-line">
      <code>{text}</code>
      <CopyText key={text} text={text} />
    </div>
  )
}
export function Menu({
  button,
  children,
  align = 'start',
  side = 'bottom',
  className = '',
  label,
  collisionPadding = 12,
  autoFocus = false,
  portalled = true,
}: {
  button: ReactElement
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'start' | 'end' | 'center'
  side?: 'top' | 'bottom' | 'left' | 'right'
  className?: string
  label?: string
  collisionPadding?: number
  autoFocus?: boolean
  portalled?: boolean
}) {
  // Inline menus can share their trigger's CSS container queries.
  const Portal = portalled ? Popover.Portal : Fragment
  const [open, set] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const keyboard = useRef(false)
  return (
    <Popover.Root open={open} onOpenChange={set}>
      <Popover.Trigger
        ref={trigger}
        asChild
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            keyboard.current = true
            set(true)
          }
        }}
        onClick={(e) => {
          keyboard.current = e.detail === 0
        }}
      >
        {button}
      </Popover.Trigger>
      <Portal>
        <Popover.Content
          side={side}
          align={align}
          className={'popover ' + className}
          aria-label={label}
          sideOffset={7}
          collisionPadding={collisionPadding}
          onOpenAutoFocus={
            autoFocus
              ? undefined
              : (e) => {
                  e.preventDefault()
                  if (keyboard.current)
                    (e.target as HTMLElement)
                      .querySelector<HTMLElement>('button:has(.tick):not(:disabled),[aria-checked=true]')
                      ?.focus()
                  if (keyboard.current && !(e.target as HTMLElement).contains(document.activeElement))
                    (e.target as HTMLElement).querySelector<HTMLElement>('input,button:not(:disabled)')?.focus()
                }
          }
          onKeyDown={(e) => {
            if (
              e.defaultPrevented ||
              e.nativeEvent.isComposing ||
              !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) ||
              (e.target as HTMLElement).matches('input,textarea,select')
            )
              return
            const btns = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),[role=radio]'),
            ).filter((b) => b.offsetWidth)
            if (!btns.length) return
            e.preventDefault()
            const i = btns.indexOf(document.activeElement as HTMLElement)
            btns[
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? btns.length - 1
                  : (i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length
            ].focus()
          }}
          onEscapeKeyDown={() => {
            keyboard.current = true
          }}
          onCloseAutoFocus={
            autoFocus
              ? undefined
              : (e) => {
                  e.preventDefault()
                  // Radix restores focus after unmount. A neighboring menu may already own it.
                  if (
                    keyboard.current &&
                    document.activeElement === document.body &&
                    !document.querySelector('.dialog')
                  )
                    trigger.current?.focus({ preventScroll: true })
                }
          }
        >
          {typeof children === 'function' ? children(() => set(false)) : children}
        </Popover.Content>
      </Portal>
    </Popover.Root>
  )
}
// Keep desktop columns non-modal. On small screens Radix owns focus,
// outside interaction, scroll locking and Escape for the visible drawer.
export function Drawer({
  floating,
  label,
  close,
  children,
}: {
  floating: boolean
  label: string
  close: () => void
  children: ReactElement
}) {
  const source = useRef(document.activeElement as HTMLElement | null)
  if (!floating) return children
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Overlay className="scrim" />
      <Dialog.Content
        onEscapeKeyDown={(e) => {
          if (
            document.querySelector('dialog:modal') ||
            e.isComposing ||
            e.keyCode === 229 ||
            (e.target instanceof Element && e.target.closest('.ccf-panel'))
          )
            e.preventDefault()
        }}
        aria-describedby={undefined}
        aria-label={label}
        asChild
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (!document.querySelector('.dialog,.scrim')) source.current?.focus({ preventScroll: true })
        }}
      >
        {children}
      </Dialog.Content>
    </Dialog.Root>
  )
}
export function Modal({
  title,
  children,
  close,
  back,
  headerAction,
  className = '',
}: {
  title: string
  children: ReactNode
  close: () => void
  back?: () => void
  headerAction?: ReactNode
  className?: string
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          onEscapeKeyDown={(e) => {
            if (e.isComposing || e.keyCode === 229) e.preventDefault()
          }}
          aria-describedby={undefined}
          className={'dialog ' + className}
        >
          <div className="dialog-heading">
            {back && (
              <Icon className="dialog-back" label="返回" onClick={back}>
                <ArrowLeft />
              </Icon>
            )}
            <Dialog.Title>{title}</Dialog.Title>
            {headerAction}
            <Icon label="关闭" onClick={close}>
              <X />
            </Icon>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Waiting({ text = '正在加载…' }: { text?: string }) {
  return (
    <div className="waiting">
      <LoaderCircle className="spin" size={16} />
      {text}
    </div>
  )
}
export function useToast() {
  const [message, set] = useState('')
  const timer = useRef<number>(0)
  function show(message: string) {
    set(message)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => set(''), 4000)
  }
  return [message, show] as const
}
export type Preferences = ModelPreferences & {
  claude?: Omit<ClaudePreferences, 'instructions'>
  projectDefaults?: Record<string, { mode?: Mode; agent?: string; instructions?: string }>
  greetingName?: string
  mode: Mode
  sendKey: 'enter' | 'ctrlEnter'
  showStats: boolean
  notify?: boolean
  planShortcut?: 'shiftTab' | 'altP'
  theme: 'light' | 'dark' | 'system'
}
export const defaults: Preferences = {
  mode: 'default',
  model: 'default',
  sendKey: 'enter',
  showStats: true,
  theme: 'light',
}
export type SetPrefs = (patch: Partial<Preferences>) => void
export type Overlay =
  | 'branches'
  | 'search'
  | 'drafts'
  | 'preview'
  | 'skills'
  | 'plugins'
  | 'mcp'
  | 'cli'
  | 'agents'
  | 'settings'
  | 'models'
  | 'pricing'
  | 'shortcuts'
  | 'project'
  | 'archive'
  | 'rename'
  | null
export type Panel = 'files' | 'git' | null
export type AddFile = { name: string; dataUrl?: string; text?: string }
export const modes: Record<Mode, [string, string]> = {
  default: ['默认权限', '使用 Claude Code 的默认审批规则'],
  plan: ['计划模式', '先分析并拟定计划，暂不改动文件'],
  acceptEdits: ['自动接受编辑', '允许 Claude 直接修改项目文件'],
  auto: ['自动模式', '由 Claude Code 评估并批准操作'],
  dontAsk: ['拒绝未授权操作', '自动拒绝原本需要询问的操作'],
}
export const effortNames: Record<Effort, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
}
export const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
export const hotkeys = (prefs: Preferences) => [
  ['新建对话', modifier + ' ⇧ O'],
  ['搜索对话', modifier + ' K'],
  ['本对话查找', modifier + ' F'],
  ['展开或收起侧栏', modifier + ' B'],
  ['进入或退出沉浸模式', modifier + ' ⇧ F'],
  ...(prefs.planShortcut ? [['进入计划模式', prefs.planShortcut === 'shiftTab' ? 'Shift Tab' : 'Alt P']] : []),
  ['打开设置', modifier + ' ,'],
  ['发送消息', prefs.sendKey === 'enter' ? 'Enter' : modifier + ' Enter'],
  ['插入换行', prefs.sendKey === 'enter' ? 'Shift Enter' : 'Enter'],
  ['关闭最上层窗口或停止生成', 'Esc'],
]
export function isLocal(raw: string) {
  const key = /^\/(\S+)/.exec(raw.trim())?.[1]
  return (
    !!key &&
    (Object.hasOwn(interactiveCommands, key) ||
      [
        'new',
        'clear',
        'resume',
        'mcp',
        'agents',
        'skills',
        'plugin',
        'plugins',
        'model',
        'help',
        'config',
        'plan',
      ].includes(key))
  )
}
export const interactiveCommands: Record<string, string> = {
  permissions: '管理工具权限',
  rewind: '回退会话或文件改动',
  memory: '管理 Claude 记忆',
  doctor: '检查 CLI 环境',
  status: '查看 CLI 状态',
  login: '登录账号',
  logout: '退出登录',
  theme: '更换 CLI 主题',
  voice: '语音模式',
  vim: 'Vim 编辑模式',
}
export const shortcuts = [
  { name: 'new', description: '新建对话' },
  { name: 'config', description: '打开设置' },
  { name: 'clear', description: '新建对话，保留历史记录' },
  { name: 'resume', description: '搜索并继续之前的对话' },
  { name: 'model', description: '打开模型管理，或输入 /model 模型ID 切换' },
  { name: 'agents', description: '选择智能体' },
  { name: 'skills', description: '浏览已安装的技能与命令' },
  { name: 'mcp', description: '管理 MCP 服务' },
  { name: 'plugin', description: '管理插件与市场' },
  { name: 'plugins', description: '查看可用插件' },
  { name: 'help', description: '查看快捷键' },
  { name: 'plan', description: '进入计划模式' },
  { name: 'context', description: '查看当前上下文占用' },
  { name: 'compact', description: '压缩当前上下文' },
  { name: 'cost', description: '查看用量和费用' },
  ...Object.entries(interactiveCommands).map(([name, description]) => ({
    name,
    description: description + ' · 复制 CLI 命令',
  })),
]
export function relativeTime(t: number) {
  const mins = Math.floor((Date.now() - t) / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return mins + ' 分钟'
  if (mins < 1440) return Math.floor(mins / 60) + ' 小时'
  if (mins < 1440 * 7) return Math.floor(mins / 1440) + ' 天'
  const date = new Date(t)
  return date.getMonth() + 1 + '/' + date.getDate()
}
