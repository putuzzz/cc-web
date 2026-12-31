import { useEffect, useRef, useState } from 'react'
import { Check, Cloud, GitBranch, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import type { GitBranch as Branch, GitBranches, GitSummary } from '../shared/files'
import { api, errorMessage, Icon, Waiting } from './ui'
import './gitBranches.css'

type Props = {
  project: string
  busy: boolean
  close: () => void
  onSwitched: (summary: GitSummary) => void
}

export function BranchPicker({ project, busy, close, onSwitched }: Props) {
  const [data, setData] = useState<GitBranches>()
  const [query, search] = useState('')
  const [selection, confirm] = useState<Branch>()
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState(false)
  const [tick, refresh] = useState(0)
  const mounted = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    setLoading(true)
    api<GitBranches>(
      'files/branches?' + new URLSearchParams({ project }),
      undefined,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setData(result)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorMessage(e))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      mounted.current = false
      controller.abort()
    }
  }, [project, tick])

  const term = query.trim().toLowerCase()
  const local = data?.branches.filter((b) => !b.remote) ?? []
  const locals = new Set(local.map((b) => b.name))
  const creates = (b: Branch) => b.remote && !!b.localName && !locals.has(b.localName)
  const targetName = (b: Branch) => (b.remote ? b.localName : b.name)
  const matches = (b: Branch) => b.name.toLowerCase().includes(term)
  const current = local.find((b) => b.name === data?.current)
  const groups = [
    {
      label: '本地分支',
      items: (current ? [current, ...local.filter((b) => b !== current)] : local).filter(matches),
    },
    { label: '远程分支', items: data?.branches.filter((b) => b.remote && matches(b)) ?? [] },
  ]

  async function switchTo(b: Branch) {
    if (!data || busy || loading || switching || b.occupied || b.blocked || !targetName(b)) return
    setSwitching(true)
    fail('')
    try {
      const result = await api<GitSummary>('files/switch-branch', {
        project,
        branch: b.name,
        remote: b.remote,
        expectedHead: data.head,
      })
      onSwitched(result)
      if (mounted.current) close()
    } catch (e) {
      if (!mounted.current) return
      fail(errorMessage(e))
      confirm(undefined)
      setSwitching(false)
      refresh((n) => n + 1)
    }
  }

  function choose(b: Branch) {
    if (!data || switching || busy || loading) return
    fail('')
    if (b.remote || data.dirty || data.subdirectory || !data.current) confirm(b)
    else void switchTo(b)
  }

  if (data && selection)
    return (
      <div className="git-confirm">
        <h3>{creates(selection) ? '创建并切换到本地分支' : '切换到本地分支'}</h3>
        <strong>{targetName(selection)}</strong>
        {selection.remote && (
          <p>
            {creates(selection) ? '新分支将跟踪' : '此分支已跟踪'} <code>{selection.name}</code>
            。此次切换不会拉取更新。
          </p>
        )}
        {data.subdirectory && <p>此项目在仓库子目录中，切换会影响整个工作区。</p>}
        {!data.current && <p>当前为分离的 HEAD，离开前请确保要保留的提交已有分支指向。</p>}
        {data.dirty && <p>未提交的改动会一并保留。如果有文件会被覆盖，Git 将取消切换。</p>}
        {busy && <p>请在当前任务结束后切换分支。</p>}
        <div className="actions">
          <button className="secondary" autoFocus disabled={switching} onClick={() => confirm(undefined)}>
            取消
          </button>
          <button className="primary" disabled={busy || switching} onClick={() => void switchTo(selection)}>
            {switching ? '切换中…' : creates(selection) ? '创建并切换' : '确认切换'}
          </button>
        </div>
      </div>
    )
  return (
    <div className="git-picker" aria-busy={loading || switching}>
      <div className="git-controls">
        <label className="model-search">
          <Search size={15} />
          <input
            ref={input}
            aria-label="搜索分支"
            placeholder="搜索分支…"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
              e.preventDefault()
              if (e.key === 'Enter') {
                if (!term) return
                const matches = Array.from(body.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
                const exact = matches.find((row) => row.title === query.trim())
                if (exact) exact.click()
                else if (matches.length === 1) matches[0].click()
                return
              }
              const rows = body.current?.querySelectorAll<HTMLButtonElement>('button:enabled')
              if (rows?.length) rows[e.key === 'ArrowUp' ? rows.length - 1 : 0].focus()
            }}
          />
          {query && (
            <Icon
              label="清空分支搜索"
              onClick={() => {
                search('')
                input.current?.focus()
              }}
            >
              <X />
            </Icon>
          )}
        </label>
        <Icon
          label="刷新分支"
          disabled={loading || switching}
          onClick={() => {
            fail('')
            refresh((n) => n + 1)
          }}
        >
          {switching ? <LoaderCircle className="spin" /> : <RefreshCw className={loading ? 'spin' : ''} />}
        </Icon>
      </div>
      {error && (
        <p className="git-notice" role="alert">
          {error}
        </p>
      )}
      {busy && <p className="git-notice">任务运行中，结束后可切换分支。</p>}
      {!data && loading && <Waiting text="正在读取分支…" />}
      {data && (
        <div className="git-options" key={term} ref={body}>
          {!data.current && <div className="menu-label">当前处于分离的 HEAD</div>}
          {groups.map(
            ({ label, items }) =>
              !!items.length && (
                <section key={label}>
                  <div className="menu-label">
                    {label}
                    <span>{items.length}</span>
                  </div>
                  {items.map((b) => {
                    const IconType = b.remote ? Cloud : GitBranch
                    const selected = !b.remote && b.name === data.current
                    const reason =
                      b.blocked ||
                      (b.occupied
                        ? '其他工作树正在使用'
                        : b.remote && b.localName === data.current
                          ? '当前分支已跟踪'
                          : '')
                    return (
                      <button
                        key={b.name}
                        className="menu-item"
                        title={b.name}
                        aria-current={selected ? 'true' : undefined}
                        disabled={selected || !!reason || busy || loading || switching || !targetName(b)}
                        onClick={() => choose(b)}
                      >
                        <IconType />
                        <span>
                          {b.name}
                          {reason && <small>{reason}</small>}
                        </span>
                        {selected && <Check className="tick" aria-label="当前分支" />}
                      </button>
                    )
                  })}
                </section>
              ),
          )}
          {!groups.some((g) => g.items.length) && (
            <p className="quiet">{term ? '没有匹配的分支' : '仓库中还没有可切换的分支'}</p>
          )}
        </div>
      )}
    </div>
  )
}
