import { useCallback, useEffect, useRef, useState } from 'react'
import type { NativeScope } from '../shared/nativeSettings'
import type { NativeModels } from '../shared/nativeModel'
import type { Provider } from '../shared/providers'
import { api, errorMessage, type SetPrefs } from './ui'
import { providerModelKey, type ModelPreferences } from './models'

export type ModelWrite = { scope: NativeScope; id: string; provider?: Provider }
export type ModelSync = ReturnType<typeof useNativeModel>
const endpoint = 'claude/model'
const selection = ({ model, providerId }: NativeModels['effective']) =>
  model && providerId ? providerModelKey(providerId, model) : model

export function useNativeModel(
  project: string | undefined,
  prefs: ModelPreferences,
  change: SetPrefs,
  toast: (message: string) => void,
  refreshAliases: (id: string) => void,
) {
  const [loaded, setLoaded] = useState<{ project: string; data?: NativeModels; error?: string }>()
  const [target, setTarget] = useState<{ project: string; scope: NativeScope }>()
  const [saving, setSaving] = useState(false)
  const writing = useRef(false)
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    if (!project || writing.current) return
    const token = ++sequence.current
    try {
      const data = await api<NativeModels>(endpoint + '?project=' + encodeURIComponent(project))
      if (!data?.effective || !data.global || !data.project) throw Error('无法读取模型配置')
      if (token === sequence.current) setLoaded({ project, data })
    } catch (e) {
      if (token === sequence.current)
        setLoaded((last) => ({
          project,
          data: last?.project === project ? last.data : undefined,
          error: errorMessage(e),
        }))
    }
  }, [project])
  const latest = useRef(reload)
  useEffect(() => {
    latest.current = reload
    void reload()
    window.addEventListener('focus', reload)
    return () => {
      sequence.current++
      window.removeEventListener('focus', reload)
    }
  }, [reload])

  const snapshot = project && loaded?.project === project ? loaded : undefined
  const data = snapshot?.data
  const scope = project && target?.project === project ? target.scope : 'project'
  const layer = data?.[scope]
  const error = snapshot?.error || layer?.error
  const active = data && selection(data.effective)
  // Old browser-only selections remain usable until the first explicit switch.
  // Never write one project's native selection into another project's fallback.
  const current = active || prefs.model
  const pending = saving || (!!project && !snapshot)
  const selected = layer && selection(layer)

  async function sync(patch: ModelPreferences, writes: ModelWrite[]) {
    if (writing.current) return toast('正在保存模型配置，请稍候')
    if (!project || !data || snapshot?.error) return toast(snapshot?.error || '请先重新读取模型配置')
    const token = ++sequence.current
    writing.current = true
    setSaving(true)
    let result = data
    try {
      for (const { scope, id, provider } of writes) {
        const target = data[scope]
        if (!target.revision) throw Error(target.error || '请先重新读取模型配置')
        const model = provider
          ? provider.models.find((m) => providerModelKey(provider.id, m.id) === id)?.id
          : id
        if (!model || model.startsWith('-')) throw Error('模型或服务商已更改，请重新选择')
        result = await api<NativeModels>(
          endpoint,
          {
            project,
            scope,
            revision: target.revision,
            model: model === 'default' ? null : model,
            providerId: provider?.id,
            providerRevision: provider?.revision,
          },
          'PATCH',
        )
      }
      const { scope: destination, id: model } = writes[0]
      if (token !== sequence.current) return
      setLoaded({ project, data: result })
      change({ ...patch, model: 'default' })
      if (!result.effective.providerId && (data?.effective.providerId || model === 'default'))
        refreshAliases(project)
      if (writes.length > 1) toast('已更新全局和当前项目中的服务商配置')
      else if (destination === 'global' && result.effective.scope === 'project')
        toast('全局配置已保存，当前项目仍使用项目配置')
      else if (model === 'default') toast('已恢复' + (destination === 'global' ? '全局' : '项目') + '原有配置')
      else toast('已同步至 Claude Code · ' + (destination === 'global' ? '全局' : '当前项目'))
    } catch (e) {
      toast((result === data ? '模型未同步 · ' : '部分配置未同步 · ') + errorMessage(e))
      sequence.current++
    } finally {
      writing.current = false
      setSaving(false)
      if (token !== sequence.current) void latest.current()
    }
  }
  function setScope(scope: NativeScope) {
    if (project && !writing.current) setTarget({ project, scope })
  }
  return {
    data,
    scope,
    layer,
    selected,
    pending,
    saving,
    current,
    error,
    reload,
    setScope,
    sync,
    update: (patch: ModelPreferences) => change({ ...patch, model: prefs.model }),
  }
}
