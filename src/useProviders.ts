import { createContext, useEffect, useRef, useState } from 'react'
import type { Provider, ProviderDraft } from '../shared/providers'
import { api, errorMessage } from './ui'

export const ModelSources = createContext<Provider[]>([])
export type ConnectionCheck = { ok: boolean; at: number; model: string }
const checkCache = 'ccdesk.connection-checks'
type CheckRecord = ConnectionCheck & Pick<Provider, 'id' | 'revision'>
function previousChecks(): CheckRecord[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(checkCache) ?? '[]')
    return Array.isArray(saved) ? saved.filter((v) => v && Number.isFinite(v.at)) : []
  } catch {
    return []
  }
}

type Result = { providers: Provider[] }
export type Providers = ReturnType<typeof useProviders>

export function useProviders() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [problem, fail] = useState('')
  const [loading, load] = useState(true)
  // A successful probe is only evidence for one saved revision and one model.
  // Never persist the draft URL, key, response or error.
  const [checks, setChecks] = useState(previousChecks)
  useEffect(() => {
    try {
      sessionStorage.setItem(checkCache, JSON.stringify(checks))
    } catch {
      /* Tab storage is optional. */
    }
  }, [checks])
  function remember(provider: Provider, result: ConnectionCheck) {
    setChecks((previous) =>
      [
        { ...result, id: provider.id, revision: provider.revision },
        ...previous.filter(
          (it) => it.id !== provider.id || (it.revision === provider.revision && it.model !== result.model),
        ),
      ].slice(0, 100),
    )
  }
  function checked(provider: Provider, model: string) {
    return checks.find((it) => it.id === provider.id && it.revision === provider.revision && it.model === model)
  }
  const version = useRef(0)
  // A refresh started before a save must not replace the latest revision.
  async function refresh() {
    const request = ++version.current
    load(true)
    try {
      const result = await api<Result>('providers')
      if (request !== version.current) return
      setProviders(result.providers)
      fail('')
    } catch (e) {
      if (request === version.current) fail(errorMessage(e))
    } finally {
      if (request === version.current) load(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  function replace(data: Result) {
    version.current++
    setProviders(data.providers)
    load(false)
    fail('')
  }
  async function save(draft: ProviderDraft) {
    const data = await api<Result>('providers', draft)
    const provider = data.providers.find((p) => (draft.id ? p.id === draft.id : p.name === draft.name.trim()))
    if (!provider) throw Error('保存失败，请刷新后重试。')
    replace(data)
    return provider
  }
  async function remove(p: Provider) {
    replace(await api<Result>('providers/' + p.id, { revision: p.revision }, 'DELETE'))
  }
  return { providers, problem, loading, refresh, save, remove, remember, checked }
}

export function rateSource(providers: Provider[], id?: string) {
  if (!id) return '所有连接'
  if (id === 'local') return '本地 Claude Code'
  return providers.find((p) => p.id === id)?.name ?? '原连接 · ' + id.slice(0, 8)
}
