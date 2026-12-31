import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from 'react'
import { AlertCircle, Check, ChevronDown, LoaderCircle, Puzzle, RefreshCw, Search, X } from 'lucide-react'
import { Tabs } from 'radix-ui'
import { api, errorMessage, Icon, Menu, Modal } from './ui'
import type { Capabilities } from '../shared/claude'
import type { Project } from '../shared/workspace'

export type ManagerProps = {
  project: Project
  nativePicker: boolean
  caps?: Capabilities
  problem: string
  refreshing: boolean
  busy: boolean
  refresh: (snapshot?: Capabilities) => void
  plugins: (name?: string) => void
  insert: (name: string) => void
  guide: () => void
  close: () => void
  toast: (message: string) => void
}

// Keep local inventory independent of CLI startup and online catalog availability.
export function useInventory<T>(kind: 'skills' | 'mcp', props: ManagerProps) {
  const [items, set] = useState<T>()
  const [error, fail] = useState('')
  const [loading, load] = useState(false)
  const [pending, wait] = useState('')
  const ticket = useRef(0)
  const lock = useRef(false)
  const request = <R,>(action: string, body: object = {}, signal?: AbortSignal) =>
    api<R>(kind + '/' + action, { ...body, project: props.project.id }, 'POST', signal)
  async function list() {
    const seq = ++ticket.current
    load(true)
    fail('')
    try {
      const result = await request<T>('list')
      if (seq === ticket.current) set(result)
    } catch (e) {
      if (seq === ticket.current) fail(errorMessage(e))
    } finally {
      if (seq === ticket.current) load(false)
    }
  }
  useEffect(() => {
    void list()
    return () => {
      ticket.current++
    }
  }, [])
  async function run(label: string, task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    fail('')
    wait(label)
    try {
      await task()
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      lock.current = false
      wait('')
    }
  }
  function changed(text: string, snapshot?: Capabilities) {
    props.toast(text + (props.busy ? ' · 当前对话下轮生效' : ''))
    void list()
    props.refresh(snapshot)
  }
  return {
    items,
    error,
    fail,
    pending,
    run,
    loading,
    request,
    changed,
    refresh: () => {
      void list()
      props.refresh()
    },
  }
}

export function ManagerModal({
  manager,
  root,
  title,
  back,
  action,
  children,
  state,
  notice,
}: {
  manager: ManagerProps
  root: string
  title?: string
  back: () => void
  action: ReactNode
  children: ReactNode
  notice?: string
  state: { loading: boolean; pending: string; error: string; refresh: () => void; fail: (s: string) => void }
}) {
  const issue = state.error || (!title && (manager.problem || notice))
  const refreshing = state.loading || manager.refreshing
  return (
    <Modal
      className="extensions"
      close={manager.close}
      title={title || root}
      back={
        title
          ? () => {
              if (!state.pending) {
                state.fail('')
                back()
              }
            }
          : undefined
      }
      headerAction={
        !title && (
          <div className="ext-actions">
            <Icon label="刷新配置" onClick={state.refresh} disabled={refreshing || !!state.pending}>
              <RefreshCw className={refreshing ? 'spin' : ''} />
            </Icon>
            <button className="ext-link" onClick={() => manager.plugins()} disabled={!!state.pending}>
              <Puzzle size={15} />
              插件
            </button>
            {action}
          </div>
        )
      }
    >
      {state.pending ? (
        <div role="status" className="ext-notice">
          <LoaderCircle size={15} className="spin" />
          {state.pending}
        </div>
      ) : issue ? (
        <div className="ext-notice warn" role="alert">
          <AlertCircle size={16} />
          <span>{issue}</span>
          {state.error ? (
            <Icon label="忽略提示" onClick={() => state.fail('')}>
              <X />
            </Icon>
          ) : (
            <button onClick={state.refresh}>重试</button>
          )}
        </div>
      ) : null}
      <div className="ext-panel" inert={!!state.pending}>
        {children}
      </div>
    </Modal>
  )
}

export function Navigation({
  labels,
  value,
  change,
  children,
}: {
  labels: string[]
  value: string
  change: (v: string) => void
  children?: ReactNode
}) {
  return (
    <div className="ext-nav">
      <Tabs.Root value={value} onValueChange={change}>
        <Tabs.List aria-label="管理视图">
          {labels.map((v) => (
            <Tabs.Trigger value={v} key={v}>
              {v}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      {children}
    </div>
  )
}

export function Filter({
  label,
  value,
  change,
  submit,
}: {
  label: string
  value: string
  change: (v: string) => void
  submit?: (s: string) => void
}) {
  const [index, select] = useState(-1)
  const input = useRef<HTMLInputElement>(null)
  function rows() {
    return [
      ...(input.current
        ?.closest('.ext-library')
        ?.querySelectorAll<HTMLButtonElement>('.ext-scroll button[data-result]:enabled') ?? []),
    ]
  }
  function mark(i: number) {
    const list = rows()
    list.forEach((b, n) => b.toggleAttribute('data-focused', n === i))
    select(i)
    if (i >= 0) list[i]?.scrollIntoView({ block: 'nearest' })
  }
  function press(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (index < 0 && submit) submit(value)
      else rows()[Math.max(0, index)]?.click()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const count = rows().length
      if (count) {
        e.preventDefault()
        mark(e.key === 'ArrowDown' ? (index + 1) % count : (index <= 0 ? count : index) - 1)
      }
    }
  }
  return (
    <div className="ext-filter">
      <label>
        <Search size={16} />
        <input
          ref={input}
          value={value}
          aria-label={label}
          placeholder={label}
          onBlur={() => mark(-1)}
          onChange={(e) => {
            mark(-1)
            change(e.target.value)
          }}
          onKeyDown={press}
        />
      </label>
      {value && (
        <Icon
          label="清空搜索"
          onClick={() => {
            change('')
            input.current?.focus()
          }}
        >
          <X />
        </Icon>
      )}
      {submit && (
        <button className="ext-search" disabled={!value.trim()} onClick={() => submit(value)}>
          搜索
        </button>
      )}
    </div>
  )
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: Record<T, string>
  value: T
  onChange: (v: T) => void
}) {
  return (
    <Menu
      label={label}
      align="end"
      className="ext-menu"
      button={
        <button className="ext-choice" aria-label={label + ' · ' + options[value]}>
          {options[value]}
          <ChevronDown size={14} />
        </button>
      }
    >
      {(close) =>
        (Object.keys(options) as T[]).map((key) => (
          <button
            key={key}
            className="menu-item"
            aria-pressed={value === key}
            onClick={() => {
              onChange(key)
              close()
            }}
          >
            <span>{options[key]}</span>
            {value === key && <Check className="tick" />}
          </button>
        ))
      }
    </Menu>
  )
}

export function Section({ label, count }: { label: string; count?: number }) {
  return (
    <div className="ext-section">
      {label}
      {count != null && <span>{count}</span>}
    </div>
  )
}

export function Facts({ data }: { data: Record<string, ReactNode> }) {
  return (
    <dl className="ext-facts">
      {Object.entries(data).map(
        ([name, value]) =>
          value != null &&
          value !== '' && (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}

export function Warnings({ items }: { items: string[] }) {
  return items.length ? (
    <div className="ext-warnings">
      {items.map((s, i) => (
        <p key={i}>{s}</p>
      ))}
    </div>
  ) : null
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="ext-empty">{children}</div>
}

export function Discover({
  provider,
  samples,
  search,
  children,
}: {
  provider: string
  samples: string[]
  search: (q: string) => void
  children: ReactNode
}) {
  return (
    <div className="ext-discover">
      <p>在 {provider} 搜索</p>
      <div className="ext-samples">
        {samples.map((q) => (
          <button key={q} onClick={() => search(q)}>
            <Search size={13} />
            {q}
          </button>
        ))}
      </div>
      {children}
    </div>
  )
}
