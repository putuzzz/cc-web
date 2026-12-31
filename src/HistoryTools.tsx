import { useEffect, useState } from 'react'
import type { HistoryMessage } from '../shared/claude'
import type { Recent } from '../shared/workspace'
import { api, errorMessage, Waiting } from './ui'

export function Preview({ session }: { session: Recent }) {
  const [rows, setRows] = useState<HistoryMessage[]>()
  const [error, fail] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    api<{ messages: HistoryMessage[] }>(
      'claude/sessions/' + session.id + '?project=' + session.project.id,
      undefined,
      undefined,
      abort.signal,
    )
      .then((data) => setRows(data.messages))
      .catch((e) => {
        if (!abort.signal.aborted) fail(errorMessage(e))
      })
    return () => abort.abort()
  }, [session.id])
  return (
    <div className="results history-preview">
      <div className="menu-label">{session.title} · 只读</div>
      {error ? (
        <div className="quiet">{error}</div>
      ) : !rows ? (
        <Waiting />
      ) : !rows.length ? (
        <p className="quiet">暂无记录</p>
      ) : (
        rows.map((row) => (
          <section key={row.id}>
            <small>{row.role === 'user' ? '提问' : '回复'}</small>
            {row.parts.map((p, i) =>
              p.type === 'text' ? (
                <p key={i}>{p.text}</p>
              ) : p.type === 'tool' ? (
                <details key={i}>
                  <summary>{p.name}</summary>
                  {p.result}
                </details>
              ) : p.type === 'image' ? (
                <img key={i} src={p.dataUrl} alt="会话图片" />
              ) : null,
            )}
          </section>
        ))
      )}
    </div>
  )
}

export function useBodySearch(project: string | undefined, query: string, sessions: Recent[]) {
  const [state, set] = useState<{
    busy?: boolean
    matches: Record<string, string>
    error?: string
    skipped?: number
  }>({ matches: {} })
  const [retry, again] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    if (!query.trim() || !project) {
      set({ matches: {} })
      return
    }
    set({ busy: true, matches: {} })
    const timer = setTimeout(async () => {
      const matches: Record<string, string> = {}
      let skipped = 0
      try {
        for (let i = 0; i < sessions.length; i += 30) {
          const data = await api<{ matches: Record<string, string>; skipped: number }>(
            'claude/search',
            { query, project, ids: sessions.slice(i, i + 30).map((s) => s.id) },
            'POST',
            controller.signal,
          )
          if (controller.signal.aborted) return
          Object.assign(matches, data.matches)
          skipped += data.skipped
          set({ busy: true, matches: { ...matches }, skipped })
        }
        set({ matches, skipped })
      } catch (e) {
        if (!controller.signal.aborted) set({ matches, skipped, error: errorMessage(e) })
      }
    }, 300)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [query, project, sessions, retry])
  return { ...state, retry: () => again((v) => v + 1) }
}
