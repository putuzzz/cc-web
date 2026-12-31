import { useState, useRef, useEffect, useCallback, useLayoutEffect, type RefObject } from 'react'
import type {
  NativeDefaults,
  NativeScope,
  NativeKey,
  NativeValues,
  NativeSettings,
  NativePatch,
} from '../shared/nativeSettings'
import { api, errorMessage, type Preferences, type SetPrefs } from './ui'

const endpoint = 'claude/settings'
const path = (project: string) => endpoint + '?project=' + encodeURIComponent(project)

export function useNativeDefaults(project?: string) {
  const [loaded, setLoaded] = useState<{ project: string; data: NativeDefaults }>()
  const sequence = useRef(0)
  const accept = useCallback(
    (data: NativeDefaults) => {
      if (!project || !data?.revision) return
      sequence.current++
      setLoaded({ project, data })
    },
    [project],
  )
  const reload = useCallback(async () => {
    if (!project) return
    const token = ++sequence.current
    try {
      const data = await api<NativeDefaults>(path(project) + '&defaults=1')
      if (token === sequence.current) accept(data)
    } catch {
      /* Opening settings shows detailed file errors. */
    }
  }, [project, accept])
  useEffect(() => {
    void reload()
    window.addEventListener('focus', reload)
    return () => {
      sequence.current++
      window.removeEventListener('focus', reload)
    }
  }, [reload])
  return { defaults: loaded && loaded.project === project ? loaded.data : undefined, accept, reload }
}

export type NativeEditorProps = {
  guard: RefObject<((onDiscard: () => void) => boolean) | null>
  onDefaults: (data: NativeDefaults) => void
  prefs: Preferences
  change: SetPrefs
}

export const chatKeys: NativeKey[] = [
  'language',
  'outputStyle',
  'instructions',
  'autoMemoryEnabled',
  'autoCompactEnabled',
  'autoCompactWindow',
]
export const executionKeys: NativeKey[] = [
  'mode',
  'agent',
  'includeGitInstructions',
  'hideCommitAttribution',
  'hidePrAttribution',
  'disallowedTools',
]
const keys = [...chatKeys, ...executionKeys]

export function useNativeSettings(project: string, { prefs, change, guard, onDefaults }: NativeEditorProps) {
  const [data, setData] = useState<NativeSettings>()
  const [scope, setScope] = useState<NativeScope>('global')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [draft, setDraft] = useState<NativeValues>({})
  const [migrate, setMigrate] = useState(false)
  const [confirm, setConfirm] = useState<'reset' | 'discard' | 'reload' | null>(null)
  const apply = useCallback(
    (result: NativeSettings, target: NativeScope) => {
      setDraft(result[target].values)
      setData(result)
      onDefaults(result.defaults)
      setError('')
      setMigrate(false)
      setConfirm(null)
    },
    [onDefaults],
  )
  const read = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      setSaved(false)
      try {
        const result = await api<NativeSettings>(path(project), undefined, 'GET', signal)
        if (!signal?.aborted) apply(result, scope)
      } catch (e) {
        if (!signal?.aborted) setError(errorMessage(e))
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [project, scope, apply],
  )
  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal)
    return () => controller.abort()
  }, [read])

  const layer = data?.[scope]
  const original = layer?.values ?? {}
  const locked = (key: NativeKey) => !!layer?.protected.includes(key)
  const changes: NativePatch = Object.fromEntries(
    keys
      .filter((key) => !locked(key) && JSON.stringify(original[key]) !== JSON.stringify(draft[key]))
      .map((key) => [key, draft[key] ?? null]),
  )
  const legacySource: NativeValues =
    (scope === 'global' ? prefs.claude : prefs.projectDefaults?.[project]) ?? {}
  const legacy: NativeValues = Object.fromEntries(
    keys.filter((key) => legacySource[key] !== undefined).map((key) => [key, legacySource[key]]),
  )
  const globalLegacy = keys.filter((key) => (prefs.claude as NativeValues | undefined)?.[key] !== undefined)
  const hasLegacy = !!Object.keys(legacy).length
  const afterDiscard = useRef<(() => void) | null>(null)
  const dirty = !!layer && (migrate || !!Object.keys(changes).length)
  const canLeave = (onDiscard: () => void) => {
    if (saving) return false
    if (dirty) {
      afterDiscard.current = onDiscard
      setConfirm('discard')
      return false
    }
    return true
  }
  useLayoutEffect(() => {
    guard.current = canLeave
    return () => {
      guard.current = null
    }
  })
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function update(patch: NativeValues) {
    setDraft((current) => ({ ...current, ...patch }))
    setConfirm(null)
    setSaved(false)
  }
  function importOld() {
    const allowed = Object.entries(legacy).filter(
      ([key, v]) => !locked(key as NativeKey) && !(scope === 'project' && key === 'mode' && v === 'auto'),
    )
    const imported: NativeValues = Object.fromEntries(allowed)
    // An existing deny rule should survive a migration even if it wasn't
    // selected in the older browser-only control.
    if (imported.disallowedTools)
      imported.disallowedTools = [
        ...new Set([...(original.disallowedTools ?? []), ...imported.disallowedTools]),
      ]
    update(imported)
    setMigrate(true)
  }
  function reset(list: NativeKey[]) {
    update(Object.fromEntries(list.filter((key) => !locked(key)).map((key) => [key, undefined])))
  }
  function discard() {
    setDraft(original)
    setMigrate(false)
    setError('')
    setConfirm(null)
    if (confirm === 'discard') {
      guard.current = null
      afterDiscard.current?.()
    }
    afterDiscard.current = null
  }
  function activateScope(next: NativeScope) {
    setScope(next)
    setSaved(false)
    setData(undefined)
    setDraft({})
    setLoading(true)
  }
  async function save() {
    if (!layer || layer.error || !dirty || saving || loading) return
    setSaving(true)
    setConfirm(null)
    try {
      const result = Object.keys(changes).length
        ? await api<NativeSettings>(
            endpoint,
            { project, scope, revision: layer.revision, patch: changes },
            'PATCH',
          )
        : await api<NativeSettings>(path(project))
      // Browser-only settings from older versions remain untouched until
      // the user explicitly accepts the migration in the corresponding scope.
      if (hasLegacy && migrate) {
        if (scope === 'global')
          change({ claude: { maxBudgetUsd: prefs.claude?.maxBudgetUsd, maxTurns: prefs.claude?.maxTurns } })
        else {
          const next = { ...prefs.projectDefaults }
          delete next[project]
          change({ projectDefaults: next })
        }
      }
      apply(result, scope)
      setSaved(true)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return {
    data,
    scope,
    layer,
    locked,
    loading,
    saving,
    error,
    saved,
    dirty,
    draft,
    update,
    confirm,
    setConfirm,
    reset,
    discard,
    save,
    hasLegacy,
    globalLegacy,
    legacyKeys: Object.keys(legacy) as NativeKey[],
    migrate,
    importOld,
    skipOld: () => setMigrate(true),
    switchScope: (next: NativeScope) => {
      if (scope !== next && canLeave(() => activateScope(next))) activateScope(next)
    },
    canLeave,
    refresh: () => {
      if (dirty && confirm !== 'reload') setConfirm('reload')
      else {
        setConfirm(null)
        void read()
      }
    },
  }
}
