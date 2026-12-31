import type { ClaudePreferences, Capabilities, Effort, Mode, Model, SessionOptions } from '../shared/claude'
import type { Preferences } from './ui'
import type { Provider, ProviderModel } from '../shared/providers'
import type { ModelSync, ModelWrite } from './useNativeModel'

export type Inference = { effort?: Effort; thinking?: boolean }
type Profile = Inference & { id: string; custom?: boolean; name?: string; favorite?: boolean }
export type ModelPreferences = Inference & { model: string; modelProfiles?: Profile[] }
export type ModelRoute = Pick<Provider, 'name' | 'baseUrl'> & { id?: string }
export type ModelRouteGuard = (target: ModelRoute | undefined, apply: () => void) => boolean

const aliases = {
  default: '跟随默认',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
  fable: 'Fable',
  mythos: 'Mythos',
}
const fallback = ['default', 'sonnet', 'opus', 'haiku']
const effortLevels: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export function modelLabel(id: string): string {
  if (Object.hasOwn(aliases, id)) return aliases[id as keyof typeof aliases]
  if (/\[1m\]$/i.test(id)) return modelLabel(id.slice(0, -4)) + ' · 1M'
  const claude = /^claude-(sonnet|opus|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(id)
  if (claude) return modelLabel(claude[1].toLowerCase()) + ' ' + claude[2] + (claude[3] ? '.' + claude[3] : '')
  const deepseek = /^deepseek-(v[\d.]+-)?(flash|pro)$/i.exec(id)
  if (deepseek)
    return (
      'DeepSeek ' +
      (deepseek[1] ? deepseek[1].slice(0, -1).toUpperCase() + ' ' : '') +
      (deepseek[2].toLowerCase() === 'flash' ? 'Flash' : 'Pro')
    )
  return id
}

export function validateModel(id: string) {
  if (!id) return '请输入模型 ID'
  if (id.length > 512) return '模型 ID 最多 512 个字符'
  if (id.startsWith('-') || /[\x00-\x1f]/.test(id)) return '模型 ID 不能以短横线开头，也不能包含控制字符'
}

// Local CLI IDs cannot start with a hyphen. Keep this browser-only key out
// of the CLI, the provider request and the pricing lookup.
const providerPrefix = '-provider:'
export function providerModelKey(providerId: string, modelId: string) {
  return providerPrefix + providerId + ':' + modelId
}

type Remote = { provider: Provider; model: ProviderModel }

function getEntry(id: string, profiles: Profile[], discovered: Map<string, Model>, remote?: Remote) {
  const profile = profiles.find((p) => p.id === id)
  const cli = remote ? undefined : discovered.get(id)
  // Selection and inference follow the exact CLI value. Pricing follows
  // the resolved ID. Two aliases may map to one model but have different options.
  const input = remote?.model.id ?? id
  const raw = cli?.resolvedModel?.trim() || input
  const model = remote ? undefined : (cli ?? [...discovered.values()].find((m) => m.resolvedModel === id))
  const efforts =
    model?.supportsEffort === false
      ? []
      : effortLevels.filter((k) => !model?.supportedEffortLevels || model.supportedEffortLevels.includes(k))
  const adaptive = model?.supportsAdaptiveThinking !== false
  const off = model?.supportsThinkingOff !== false
  const effort = profile?.effort && efforts.includes(profile.effort) ? profile.effort : undefined
  const thinking =
    profile?.thinking === true && adaptive ? true : profile?.thinking === false && off ? false : undefined
  const custom = !!profile?.custom && !cli && !remote
  const name = remote?.model.name ?? (custom ? profile?.name : undefined)
  const display = modelLabel(input)
  const title = name || (display === input && cli?.displayName?.trim()) || display
  const label = raw === 'default' ? '默认模型' : raw === input ? title : modelLabel(raw)
  return {
    id,
    raw,
    title,
    label,
    provider: remote?.provider,
    custom,
    favorite: !!profile?.favorite,
    name,
    search: [
      input,
      raw,
      title,
      label,
      cli?.displayName,
      id === 'default' ? '默认模型' : '',
      remote?.provider.name,
      remote?.provider.preset,
    ]
      .join(' ')
      .toLowerCase(),
    efforts,
    adaptive,
    off,
    effortKnown: model?.supportsEffort != null || !!model?.supportedEffortLevels,
    // The CLI can report adaptive and off independently. Check only the selected option.
    thinkingKnown:
      thinking == null
        ? model?.supportsAdaptiveThinking != null && model.supportsThinkingOff != null
        : (thinking ? model?.supportsAdaptiveThinking : model?.supportsThinkingOff) != null,
    effort,
    thinking,
  }
}

export type ModelEntry = ReturnType<typeof getEntry>
export type ModelControls = ReturnType<typeof modelControls>

export function claudeOverrides(prefs: Preferences, project: string) {
  const settings: ClaudePreferences = { ...prefs.claude }
  const instructions = prefs.projectDefaults?.[project]?.instructions?.trim()
  if (instructions) settings.instructions = instructions
  if (settings.autoCompactEnabled === false) delete settings.autoCompactWindow
  return Object.values(settings).some((value) => value !== undefined) ? settings : undefined
}

export function sessionOptions(
  project: string,
  active: ModelEntry,
  mode: Mode,
  agent?: string,
  claude?: ClaudePreferences,
  inheritMode?: boolean,
): SessionOptions {
  return {
    project,
    model: active.provider ? active.raw : active.id,
    providerId: active.provider?.id,
    providerRevision: active.provider?.revision,
    effort: active.effort,
    thinking: active.thinking,
    mode,
    agent,
    ...(claude && { claude }),
    ...(inheritMode && { inheritMode }),
  }
}

export function modelControls(
  prefs: ModelPreferences,
  caps: Capabilities | undefined,
  change: (patch: ModelPreferences) => void,
  providers: Provider[] = [],
  guard?: ModelRouteGuard,
  native?: ModelSync,
) {
  const discovered = new Map(
    caps?.models
      .filter((m) => m.value && !m.value.startsWith(providerPrefix))
      .map((m) => [m.value, native?.data?.effective.providerId ? { ...m, resolvedModel: undefined } : m]),
  )
  const builtin = new Set(discovered.size ? ['default', ...discovered.keys()] : fallback)
  const current = native?.current || prefs.model || 'default'
  // Older versions saved the active model's options at the top level.
  let profiles = prefs.modelProfiles ?? []
  const external = current.startsWith(providerPrefix)
  const unlisted = !external && !builtin.has(current) && !fallback.includes(current)
  if (!prefs.modelProfiles && (prefs.effort || prefs.thinking != null || unlisted))
    profiles = [{ id: current, custom: unlisted, effort: prefs.effort, thinking: prefs.thinking }]
  const ids = new Set([
    ...builtin,
    ...profiles.filter((p) => p.custom && !p.id.startsWith(providerPrefix)).map((p) => p.id),
  ])
  if (!external) ids.add(current)
  const list = [...ids].map((id) => getEntry(id, profiles, discovered))
  for (const provider of providers) {
    for (const model of provider.models) {
      const key = providerModelKey(provider.id, model.id)
      list.push(getEntry(key, profiles, discovered, { provider, model }))
    }
  }
  const selected = list.find((m) => m.id === current)
  // A provider may still be loading, or may have been removed in another
  // tab. Never turn its key into a local custom model or silently send to CLI.
  const unavailable = !selected || !!native?.data?.effective.changed
  const active = selected ?? list[0]
  function confirmRoute(target: ModelRoute | undefined, apply: () => void) {
    const same =
      !!selected &&
      (!target
        ? !selected.provider
        : !!target.id && target.id === selected.provider?.id && target.baseUrl === selected.provider.baseUrl)
    return !same && !!guard?.(target, apply)
  }
  function commit(
    model: string,
    modelProfiles: Profile[],
    use = model !== current,
    next?: Provider,
    editing = false,
  ) {
    const patch = { model, modelProfiles, effort: undefined, thinking: undefined }
    if (!native) return change(patch)
    if (!use) return native.update(patch)
    const provider = model.startsWith(providerPrefix)
      ? (next ?? list.find((m) => m.id === model)?.provider)
      : undefined
    const scope = editing ? (native.data?.effective.scope ?? native.scope) : native.scope
    void native.sync(patch, [{ scope, id: model, provider }])
  }
  function update(id: string, patch: Inference & { favorite?: boolean }) {
    const item = profiles.find((p) => p.id === id)
    const entry = { ...item, id, ...patch }
    return commit(current, item ? profiles.map((p) => (p === item ? entry : p)) : [...profiles, entry])
  }
  function select(value: string) {
    const id = value.trim()
    if (id.startsWith(providerPrefix)) {
      const target = list.find((m) => m.id === id)?.provider
      if (!target) return '所选厂商或模型不可用，请重新选择'
      const apply = () => commit(id, profiles, true, target)
      if (!(native?.scope === 'global' && native.data?.project.providerId) && confirmRoute(target, apply))
        return '请确认是否切换连接'
      if (native || id !== current) apply()
      return
    }
    const error = validateModel(id)
    if (error) return error
    if (!native && id === current) return
    const add = !ids.has(id) && !fallback.includes(id) && !profiles.some((p) => p.id === id)
    const apply = () => commit(id, add ? [...profiles, { id, custom: true }] : profiles, true)
    const inherit = id === 'default' && native?.scope === 'project' ? native.data?.global.providerId : undefined
    if (
      !(native?.scope === 'global' && native.data?.project.providerId) &&
      confirmRoute(
        providers.find((p) => p.id === inherit),
        apply,
      )
    )
      return '请确认是否切换连接'
    apply()
  }
  function selectById(value: string) {
    const id = value.trim()
    const error = validateModel(id)
    if (error) return error
    const matches = list.filter((m) => m.provider && m.raw === id)
    const sameProvider = matches.find((m) => m.provider === active.provider)
    if (sameProvider) return select(sameProvider.id)
    const alias = builtin.has(id) && Object.hasOwn(aliases, id.replace(/\[1m\]$/i, ''))
    if (fallback.includes(id) || alias || (!external && ids.has(id))) return select(id)
    if (matches.length > 1) return '多个厂商提供此模型，请在模型列表中选择厂商'
    if (matches.length === 1) return select(matches[0].id)
    if (external) return '找不到此模型，请在模型管理中添加，或手动切换到 Claude Code'
    return select(id)
  }
  function replaceProvider(
    oldId: string | undefined,
    next?: Provider,
    activateModelId?: string,
    rename?: { from: string; to: string },
  ) {
    const prefix = oldId && providerModelKey(oldId, '')
    const nextIds = new Set(next?.models.map((m) => m.id))
    function remap(id: string) {
      if (!prefix || !id.startsWith(prefix)) return id
      const before = id.slice(prefix.length)
      const after = rename?.from === before ? rename.to : before
      if (next && nextIds.has(after)) return providerModelKey(next.id, after)
    }
    const updated = profiles.flatMap((p) => {
      const id = remap(p.id)
      return id ? [{ ...p, id }] : []
    })
    // If a different tab already removed the selected ID, editing an
    // unrelated field must not implicitly authorize a fallback to the CLI.
    const keep = remap(current) ?? (unavailable && next ? current : 'default')
    const activate = next && activateModelId && nextIds.has(activateModelId)
    const old = providers.find((p) => p.id === oldId)
    const routeChanged = !!old && (next?.baseUrl !== old.baseUrl || next.auth !== old.auth)
    // Renaming or removing a catalog entry can invalidate a selection even
    // when a project override hides it. Only update scopes that reference it.
    if (native?.data && oldId && !activate) {
      const writes: ModelWrite[] = []
      for (const scope of ['project', 'global'] as const) {
        const layer = native.data[scope]
        if (layer.providerId !== oldId || !layer.model || layer.changed) continue
        const before = providerModelKey(oldId, layer.model)
        const id = remap(before)
        if (id !== before || routeChanged)
          writes.push({ scope, id: id ?? 'default', provider: id ? next : undefined })
      }
      if (writes.length) {
        void native.sync(
          { model: keep, modelProfiles: updated, effort: undefined, thinking: undefined },
          writes,
        )
        return
      }
    }
    commit(
      activate ? providerModelKey(next.id, activateModelId) : keep,
      updated,
      !!activate || keep !== current || (oldId === selected?.provider?.id && routeChanged),
      next,
      !activate,
    )
  }
  function saveCustom(value: string, name: string, previous: string | undefined, activate: boolean) {
    const id = value.trim()
    const error = validateModel(id)
    if (error) return error
    if (previous !== id && ids.has(id)) return '该模型 ID 已存在，请在列表中选择'
    const old = profiles.find((p) => p.id === previous)
    const entry = { ...old, id, name: name.trim(), custom: true }
    const others = profiles.filter((p) => p.id !== previous && p.id !== id)
    const use = activate || (current === previous && previous !== id)
    commit(use ? id : current, [...others, entry], use, undefined, !activate)
  }
  function remove(id: string) {
    if (!list.some((m) => m.id === id && m.custom)) return
    commit(
      id === current ? 'default' : current,
      profiles.filter((p) => p.id !== id),
      id === current,
      undefined,
      true,
    )
  }
  return {
    native,
    list,
    active,
    unavailable,
    select,
    selectById,
    update,
    saveCustom,
    remove,
    replaceProvider,
    confirmRoute,
  }
}
