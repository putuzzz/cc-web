import './modelSettings.css'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Gauge,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react'
import { CopyText, errorMessage, effortNames, Icon, Menu, Modal, useMedia } from './ui'
import { claudeRate, deepSeekRate, overrideFor, type PricingSettingsValue } from '../shared/pricing'
import { providerModelKey, type ModelControls, type ModelEntry } from './models'
import { RadioGroup } from 'radix-ui'
import {
  ProviderEditor,
  ProviderList,
  LinkedProvider,
  ModelIdInput,
  ProviderMark,
  firstPreset,
  providerDraft,
  type EditGuard,
} from './ProviderSettings'
import type { Providers } from './useProviders'

import { SearchModels } from './SearchModels'
import { DiscardChanges } from './ModelDialogs'
import { ScopeButtons } from './ScopeButtons'

type Controls = { controls: ModelControls }
type PickerProps = Controls & { manage: () => void }
type EntryProps = Controls & { model: ModelEntry }

function filtered(controls: ModelControls, query: string) {
  const text = query.trim().toLowerCase()
  return controls.list
    .filter((m) => m.search.includes(text))
    .sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) ||
        Number(!!b.provider) - Number(!!a.provider) ||
        Number(b.custom) - Number(a.custom),
    )
}

function listKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing) return
  const node = event.target as HTMLElement
  const search = node.tagName === 'INPUT'
  if (!search && !node.matches('.model-row')) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-row'))
  if (!rows.length) return
  const target = rows.find((row) => row.dataset.enter === 'true')
  if (search && event.key === 'Enter') {
    event.preventDefault()
    target?.click()
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const index = rows.indexOf((search && target) || (node as HTMLButtonElement))
  const next = event.key === 'ArrowDown' ? index + 1 : index <= 0 ? rows.length - 1 : index - 1
  rows[next % rows.length].focus()
}

function ModelList({
  items,
  selected,
  active,
  onSelect,
  quick = false,
  searching = false,
}: {
  items: ModelEntry[]
  selected: string
  active: string
  onSelect: (id: string) => void
  quick?: boolean
  searching?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const selectedIndex = searching ? 0 : items.findIndex((m) => m.id === selected)
  useEffect(() => {
    // The popover measures available height after the list mounts.
    const frame = requestAnimationFrame(() => {
      root.current?.querySelector('.model-row[data-enter=true]')?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [selected, selectedIndex, searching])
  const group = (m: ModelEntry) =>
    m.favorite ? '常用' : (m.provider?.name ?? (m.custom ? '自定义' : 'Claude Code'))
  const grouped = !quick || items.some((item) => item.favorite || item.custom || item.provider)
  return (
    <div ref={root} className="model-list">
      {!items.length && <p className="model-empty">没有匹配的模型</p>}
      {items.map((m, i) => {
        const second =
          m.provider && m.favorite ? m.provider.name : quick && !m.custom && !m.provider ? m.label : m.raw
        const family = m.title.replace(/ · 1M$/, '')
        const version =
          quick && !m.custom && !m.provider && second !== m.title && second.startsWith(family + ' ')
            ? second.slice(family.length + 1).replace(/ · 1M$/, '')
            : second
        const header = grouped && (!i || group(items[i - 1]) !== group(m))
        return (
          <div key={m.id}>
            {header && <div className="model-section">{group(m)}</div>}
            <button
              className="model-row"
              type="button"
              aria-pressed={m.id === selected}
              data-enter={i === selectedIndex}
              title={
                m.provider ? m.provider.name + ' · ' + m.raw : m.id === m.raw ? m.raw : m.id + ' → ' + m.raw
              }
              onClick={() => onSelect(m.id)}
            >
              <span className="model-identity">
                <span>{m.title}</span>
                {m.raw !== 'default' && m.title.toLowerCase() !== second.toLowerCase() && (
                  <small>{version}</small>
                )}
              </span>
              {m.id === active && <Check aria-label="当前使用" size={16} />}
              {!quick && <ChevronRight className="model-row-arrow" size={16} />}
            </button>
          </div>
        )
      })}
    </div>
  )
}

function ModelScope({ controls, quick, disabled }: Controls & { quick?: boolean; disabled?: boolean }) {
  const { native } = controls
  if (!native) return null
  const { scope, layer, pending, data, error } = native
  const global = scope === 'global'
  const masked = global && data?.effective.scope === 'project'
  const inherited = !global && !layer?.model && data?.effective.scope === 'global'
  const model = controls.list.find((item) => item.id === native.selected)
  const name = model?.title ?? layer?.model
  const source = model?.provider?.name
  const label = source && !name?.toLowerCase().startsWith(source.toLowerCase()) ? source + ' · ' + name : name
  const hint =
    error ||
    (native.saving
      ? '正在同步…'
      : pending
        ? '读取中…'
        : layer?.changed
          ? '配置已变化，请重新选择模型'
          : masked
            ? '项目优先 · 全局使用 ' + (label || '默认配置')
            : inherited
              ? '继承全局 · ' + controls.active.label
              : label || '跟随 Claude Code 默认配置')
  const path = global ? 'Claude Code 用户设置' : '.claude/settings.local.json'
  return (
    <div className="native-scope model-scope">
      <strong title={path}>同步到 CLI</strong>
      <ScopeButtons
        scope={scope}
        change={native.setScope}
        disabled={disabled || pending}
        path=".claude/settings.local.json"
      />
      {(!quick || error || masked || layer?.changed || inherited) && (
        <span className="scope-hint" role="status" data-problem={!!error} title={hint}>
          {hint}
        </span>
      )}
      {error ? (
        <button type="button" className="scope-retry" onClick={native.reload}>
          重试
        </button>
      ) : (
        !quick &&
        layer?.managed && (
          <button
            type="button"
            className="scope-restore"
            title="恢复此范围同步前的模型和连接"
            disabled={disabled || pending}
            onClick={() => controls.select('default')}
          >
            <RotateCcw />
            恢复原配置
          </button>
        )
      )}
    </div>
  )
}

function QuickOptions({
  controls,
  manage,
  close,
  mobile,
}: PickerProps & { close: () => void; mobile: boolean }) {
  const [query, setQuery] = useState('')
  const { active: m } = controls
  const showSearch = controls.list.length > 6 || controls.list.some((m) => m.provider)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (mobile) return
    const frame = requestAnimationFrame(() => {
      root.current
        ?.querySelector<HTMLElement>('input, .model-row[aria-pressed=true]')
        ?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [mobile])
  const handleManage = () => {
    close()
    manage()
  }
  const management = (
    <button className="open-models" type="button" onClick={handleManage}>
      <SlidersHorizontal size={15} />
      模型管理
    </button>
  )
  return (
    <div ref={root} className="quick-models" onKeyDown={listKeys}>
      {(!mobile || showSearch) && (
        <div className="quick-heading">
          {showSearch ? <SearchModels query={query} change={setQuery} /> : <strong>切换模型</strong>}
          {!mobile && management}
        </div>
      )}
      <ModelScope controls={controls} quick />
      <ModelList
        searching={!!query.trim()}
        items={filtered(controls, query)}
        active={controls.unavailable ? '' : m.id}
        selected={controls.unavailable ? '' : m.id}
        quick
        onSelect={(id) => {
          controls.select(id)
          close()
        }}
      />
      {mobile && management}
    </div>
  )
}

export function ModelPicker(props: PickerProps) {
  const { active: m } = props.controls
  const mobile = useMedia('(max-width: 640px), (max-height: 480px)')
  const [sheet, setSheet] = useState(false)
  const label = props.controls.unavailable ? '选择模型' : m.label
  const duplicate =
    !props.controls.unavailable &&
    m.provider &&
    props.controls.list.some(
      (other) => other.provider?.id !== m.provider?.id && (other.label === m.label || other.raw === m.raw),
    )
  const source = m.provider
  const shortLabel = !m.name && /^DeepSeek V[0-9.]+ (Flash|Pro)/.test(label)
  const shortId =
    !props.controls.unavailable && source && !m.name && !shortLabel && label.length > 12
      ? (label.split('/').at(-1) ?? label)
      : label
  const peers =
    source &&
    props.controls.list.filter(
      (other) =>
        other.provider &&
        other.provider.preset === source.preset &&
        (other.label === m.label || other.raw === m.raw),
    )
  const sources = [...new Set(peers?.map((other) => other.provider!.id))]
  const badge = source && sources.length > 1 ? sources.indexOf(source.id) + 1 : 0
  const trigger = (
    <button
      type="button"
      className="choice model"
      title={m.provider ? m.provider.name + ' · ' + m.raw : '切换模型 · ' + label}
      aria-label={'切换模型，当前为' + (m.provider ? m.provider.name + ' · ' : '') + label}
      aria-haspopup="dialog"
      onClick={mobile ? () => setSheet(true) : undefined}
    >
      {duplicate && source && (
        <span className="model-origin" aria-hidden>
          {badge || <ProviderMark id={source.preset} />}
        </span>
      )}
      <span className="model-trigger-label">
        {shortLabel ? (
          <>
            <span className="model-brand">DeepSeek </span>
            {label.slice('DeepSeek '.length)}
          </>
        ) : shortId !== label || shortId.length > 12 ? (
          <>
            <span className="model-full">{label}</span>
            <span className="model-short">
              {shortId.length > 12 ? shortId.slice(0, 4) + '…' + shortId.slice(-6) : shortId}
            </span>
          </>
        ) : (
          label
        )}
      </span>
      {!props.controls.unavailable && m.id === 'default' && m.raw !== 'default' && (
        <em className={m.label.length > 10 ? 'model-default long' : 'model-default'}>默认</em>
      )}
      <ChevronDown />
    </button>
  )
  if (mobile)
    return (
      <>
        {trigger}
        {sheet && (
          <Modal title="切换模型" className="model-sheet" close={() => setSheet(false)}>
            <QuickOptions {...props} mobile close={() => setSheet(false)} />
          </Modal>
        )}
      </>
    )
  return (
    <Menu side="top" align="end" className="model-options" button={trigger}>
      {(close) => <QuickOptions {...props} mobile={false} close={close} />}
    </Menu>
  )
}

export function InferencePicker({ controls }: Controls) {
  const { active: m } = controls
  const canAdjust = m.efforts.length > 0
  const canThink = m.adaptive || m.off
  if (controls.unavailable || (!canAdjust && !canThink)) return null

  const effort = m.effort ? effortNames[m.effort] : '默认'
  const thinking = m.thinking === undefined ? '默认' : m.thinking ? '自适应' : '关闭'
  const description = ['推理与思考', canAdjust && '推理强度' + effort, canThink && '扩展思考' + thinking]
    .filter(Boolean)
    .join('，')

  return (
    <Menu
      side="top"
      align="end"
      className="inference-options"
      label="推理与思考"
      collisionPadding={15}
      autoFocus
      button={
        <button type="button" className="choice inference" aria-label={description} title={description}>
          {canAdjust && (
            <span className="inference-value" data-explicit={!!m.effort}>
              <Gauge />
              {effort}
            </span>
          )}
          {canThink && (
            <span className="inference-value" data-explicit={m.thinking != null}>
              <Brain />
              {thinking}
            </span>
          )}
        </button>
      }
    >
      <InferenceOptions model={m} controls={controls} />
    </Menu>
  )
}

type ManagerProps = Controls & {
  initial?: string
  providers: Providers
  back?: () => void
  pricing: PricingSettingsValue
  onPrice: (m: ModelEntry) => void
  close: () => void
  refresh: () => void
  problem: string
  refreshing: boolean
  busy: boolean
}

function priceSummary(model: ModelEntry, pricing: PricingSettingsValue) {
  const rate = overrideFor(pricing.overrides, model.raw, model.provider?.id ?? 'local')
  if (rate) return '自定义 · ' + rate.currency
  if (deepSeekRate(model.raw, 'CNY')) return '分时计价'
  if (claudeRate(model.raw, 0)) return 'Claude 公开价'
  return model.provider ? '设置单价' : '自动匹配'
}

function InferenceOptions({ model: m, controls }: EntryProps) {
  const canThink = m.adaptive || m.off
  const effortRisk = !!m.effort && !m.effortKnown
  const thinkingRisk = m.thinking != null && !m.thinkingKnown
  const risk =
    effortRisk && thinkingRisk ? '这两项设置' : effortRisk ? '推理强度' : thinkingRisk ? '扩展思考' : ''
  const [saveStatus, setSaveStatus] = useState<'saved' | 'failed'>()
  const signature = JSON.stringify([m.favorite, m.effort, m.thinking])
  const previous = useRef(signature)
  useLayoutEffect(() => {
    if (previous.current === signature) return
    previous.current = signature
    // The parent's preference effect runs after layout. A failed write must
    // replace the success message even when the model dialog hides the toast.
    const failed = () => setSaveStatus('failed')
    window.addEventListener('cc:storage-error', failed)
    setSaveStatus('saved')
    const timer = window.setTimeout(() => setSaveStatus(undefined), 2100)
    return () => {
      window.removeEventListener('cc:storage-error', failed)
      clearTimeout(timer)
    }
  }, [signature])
  const notice =
    saveStatus === 'failed'
      ? '保存失败，仅本次有效'
      : risk
        ? risk + '可能不兼容，建议改回默认。'
        : saveStatus === 'saved'
          ? '已保存至此模型'
          : ''
  const update = (patch: Parameters<ModelControls['update']>[1]) => controls.update(m.id, patch)
  return (
    <div className="model-tuning">
      {m.efforts.length > 0 && (
        <>
          <div className="model-caption">
            <Gauge size={16} />
            推理强度
          </div>
          <RadioGroup.Root
            className="model-segments"
            aria-label="推理强度"
            orientation="horizontal"
            value={m.effort ?? 'default'}
            onValueChange={(value) => update({ effort: m.efforts.find((k) => k === value) })}
          >
            <RadioGroup.Item value="default">默认</RadioGroup.Item>
            {m.efforts.map((k) => (
              <RadioGroup.Item key={k} value={k} title={k}>
                {effortNames[k]}
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
        </>
      )}
      {canThink && (
        <>
          <div className="model-caption">
            <Brain size={16} />
            扩展思考
          </div>
          <RadioGroup.Root
            className="model-segments"
            aria-label="扩展思考"
            orientation="horizontal"
            value={m.thinking === undefined ? 'default' : m.thinking ? 'adaptive' : 'off'}
            onValueChange={(value) =>
              update({ thinking: value === 'default' ? undefined : value === 'adaptive' })
            }
          >
            <RadioGroup.Item value="default">默认</RadioGroup.Item>
            {m.adaptive && <RadioGroup.Item value="adaptive">自适应</RadioGroup.Item>}
            {m.off && <RadioGroup.Item value="off">关闭</RadioGroup.Item>}
          </RadioGroup.Root>
        </>
      )}
      <div className="tuning-notice" role="status">
        {notice && <Info size={14} aria-hidden="true" />}
        {notice}
      </div>
    </div>
  )
}

type EditProps = Controls & {
  model?: ModelEntry
  cancel: () => void
  done: (id: string) => void
  initialId: string
  initialProvider?: string
  providers: Providers
  guard: EditGuard
  connect: () => void
}

function ModelEditor({
  model,
  controls,
  cancel,
  done,
  initialId,
  initialProvider,
  providers,
  guard,
  connect,
}: EditProps) {
  const [id, setId] = useState(model?.raw ?? initialId)
  const [name, setName] = useState(model?.name ?? '')
  const [extra, setExtra] = useState<string[]>([])
  const [source, setSource] = useState(model?.provider?.id ?? initialProvider ?? '')
  const provider = providers.providers.find((p) => p.id === source)
  const [error, fail] = useState('')
  const [removing, setRemoving] = useState(false)
  const inUse = model?.id === controls.active.id && !controls.unavailable
  async function save(use: boolean, remove = false, confirmed = false) {
    if (guard.saving) return
    const raw = id.trim()
    if (source && !provider) return fail('服务商不可用，请重新选择。')
    if (
      !confirmed &&
      (use || (remove && inUse)) &&
      controls.confirmRoute(remove ? undefined : provider, () => void save(use, remove, true))
    )
      return
    if (!provider) {
      if (remove && model) {
        controls.remove(model.id)
        return done(inUse ? 'default' : controls.active.id)
      }
      const result = controls.saveCustom(raw, name, model?.id, use)
      if (result) return fail(result)
      return done(raw)
    }
    guard.pending(true)
    const entry = { id: raw, name: name.trim() || undefined }
    const items = model
      ? provider.models.flatMap((m) => (m.id === model.raw ? (remove ? [] : [entry]) : [m]))
      : [...provider.models, entry, ...extra.filter((id) => id !== raw).map((id) => ({ id }))]
    try {
      const next = await providers.save({ ...providerDraft(provider), models: items })
      controls.replaceProvider(
        provider.id,
        next,
        use ? raw : undefined,
        model && !remove ? { from: model.raw, to: raw } : undefined,
      )
      done(remove ? (inUse ? 'default' : controls.active.id) : providerModelKey(provider.id, raw))
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      guard.pending(false)
    }
  }
  const changed = () => {
    fail('')
    setRemoving(false)
    guard.dirty(true)
  }
  return (
    <form
      className="model-custom"
      onSubmit={(e) => {
        e.preventDefault()
        if (!removing) void save(!model)
      }}
      onChange={changed}
    >
      <h3>{model ? '编辑模型' : '添加模型'}</h3>
      {!model ? (
        <div>
          <div className="provider-model-label">
            <label htmlFor="model-provider">服务商</label>
            <button type="button" onClick={connect}>
              <Plus size={14} />
              添加服务商
            </button>
          </div>
          <select
            id="model-provider"
            className="field"
            disabled={guard.saving}
            value={source}
            onChange={(e) => {
              setSource(e.target.value)
              setExtra([])
            }}
          >
            <option value="">本地 Claude Code</option>
            {providers.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <p>
        {provider
          ? provider.name + ' · ' + provider.baseUrl
          : '使用本地 Claude Code 连接，此模型仅保存在当前浏览器。'}
      </p>
      <ModelIdInput
        draft={provider ? providerDraft(provider) : undefined}
        value={id}
        extra={extra}
        batch={model ? undefined : setExtra}
        currentId={model?.raw}
        choose={(value) => {
          setId(value)
          changed()
        }}
        disabled={guard.saving}
        focus
      />
      <label>
        显示名称 <span>可选</span>
        <input
          className="field"
          value={name}
          maxLength={64}
          placeholder="方便你识别的短名称"
          autoComplete="off"
          disabled={guard.saving}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {error && (
        <p className="model-error" role="alert">
          {error}
        </p>
      )}
      {model && id.trim() !== model.raw && <p>更改 ID 后，原 ID 的自定义费率会保留，不会迁移到新 ID。</p>}
      {removing && (
        <p className="model-error" role="alert">
          将移除此模型和它的推理设置，保留历史对话和费率。{inUse ? '当前选择会切回默认模型。' : ''}
        </p>
      )}
      <div className="model-footer">
        {model && (
          <button
            className="model-remove"
            type="button"
            disabled={guard.saving}
            onClick={() => {
              if (!removing) return setRemoving(true)
              void save(false, true)
            }}
          >
            <Trash2 size={14} />
            {removing ? '确认删除' : '删除'}
          </button>
        )}
        <button className="secondary" type="button" disabled={guard.saving} onClick={cancel}>
          取消
        </button>
        {!model && (
          <button
            className="secondary"
            type="button"
            disabled={!id.trim() || guard.saving}
            onClick={() => void save(false)}
          >
            仅保存
          </button>
        )}
        <button className="primary" type="submit" disabled={!id.trim() || removing || guard.saving}>
          {model ? '保存修改' : '保存并使用'}
        </button>
      </div>
    </form>
  )
}

type Panel =
  | { kind: 'detail'; id: string }
  | { kind: 'edit'; model?: ModelEntry; providerId?: string; fromProvider?: boolean }
  | { kind: 'provider'; id: string }

export function ModelManager({
  controls,
  initial,
  pricing,
  onPrice,
  close,
  back,
  refresh,
  refreshing,
  problem,
  busy,
  providers,
}: ManagerProps) {
  const { active, unavailable } = controls
  const [query, setQuery] = useState('')
  const [panel, setPanel] = useState<Panel>({ kind: 'detail', id: initial ?? active.id })
  const [details, showDetails] = useState(!!initial)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [discard, setDiscard] = useState<() => void>()
  const mobile = useMedia('(max-width: 680px)')
  const guard = {
    dirty: (value: boolean) => {
      if (value) showDetails(true)
      setDirty(value)
    },
    pending: setSaving,
    saving,
  }
  const isProvider = panel.kind === 'provider'
  const selected = panel.kind === 'detail' ? panel.id : panel.kind === 'edit' ? panel.model?.id : undefined
  const model = controls.list.find((m) => m.id === selected) ?? active
  const isActive = !unavailable && active.id === model.id
  const applyHere =
    isActive &&
    model.id !== 'default' &&
    controls.native &&
    (controls.native.selected !== model.id || !controls.native.layer?.managed)
  const canTune = model.efforts.length > 0 || model.adaptive || model.off
  const items = filtered(controls, query)
  function leave(action: () => void) {
    if (saving) return
    if (dirty)
      setDiscard(() => () => {
        setDirty(false)
        action()
      })
    else action()
  }
  function view(next: Panel, detail = true) {
    setDirty(false)
    setPanel(next)
    showDetails(detail)
  }
  function show(id: string) {
    setQuery('')
    view({ kind: 'detail', id })
  }
  const main = () => view({ kind: 'detail', id: active.id }, false)
  const services = (id?: string) =>
    view(
      { kind: 'provider', id: id ?? active.provider?.id ?? providers.providers[0]?.id ?? firstPreset },
      false,
    )
  const goBack =
    panel.kind === 'edit'
      ? () =>
          panel.model
            ? show(panel.model.id)
            : panel.providerId && panel.fromProvider
              ? view({ kind: 'provider', id: panel.providerId })
              : main()
      : mobile && details
        ? () => showDetails(false)
        : back
  const providerPick = (id: string) => {
    if (isProvider && panel.id === id) return showDetails(true)
    leave(() => view({ kind: 'provider', id }))
  }
  return (
    <Modal
      title="模型管理"
      className="dialog-models"
      close={() => leave(close)}
      back={goBack ? () => leave(goBack) : undefined}
    >
      <ModelScope controls={controls} disabled={saving || dirty} />
      <div className="model-manager" data-details={details}>
        <div className="model-master" onKeyDown={listKeys}>
          <div className="library-tabs" role="group" aria-label="管理内容">
            <button
              type="button"
              aria-pressed={!isProvider}
              onClick={() => {
                if (isProvider) leave(main)
              }}
            >
              模型列表
            </button>
            <button
              type="button"
              aria-pressed={isProvider}
              onClick={() => {
                if (!isProvider) leave(() => services())
              }}
            >
              服务商
            </button>
          </div>
          {providers.problem && (
            <p className="model-error" role="alert">
              {providers.problem} <button onClick={() => void providers.refresh()}>重试</button>
            </p>
          )}
          {isProvider ? (
            <ProviderList items={providers.providers} selected={panel.id} select={providerPick} />
          ) : (
            <>
              <div className="model-find">
                <SearchModels query={query} change={setQuery} />
                <Icon
                  label="刷新模型列表"
                  disabled={refreshing || providers.loading || saving}
                  onClick={() =>
                    leave(() => {
                      main()
                      refresh()
                      void providers.refresh()
                    })
                  }
                >
                  <RefreshCw className={refreshing || providers.loading ? 'spin' : ''} />
                </Icon>
              </div>
              {problem && (
                <p className="model-error" role="alert">
                  无法刷新本地模型。{problem}
                </p>
              )}
              {unavailable && !providers.loading && !controls.native?.layer?.changed && (
                <p className="model-error" role="alert">
                  原模型不可用，请重新选择。
                </p>
              )}
              <ModelList
                searching={!!query.trim()}
                items={items}
                selected={selected ?? ''}
                active={unavailable ? '' : active.id}
                onSelect={(id) => leave(() => view({ kind: 'detail', id }))}
              />
              <button
                className="add-model"
                type="button"
                onClick={() => {
                  if (panel.kind !== 'edit' || panel.model)
                    leave(() => view({ kind: 'edit', providerId: model.provider?.id }))
                }}
              >
                <Plus size={16} />
                添加模型
              </button>
            </>
          )}
        </div>
        <section
          className="model-detail"
          key={isProvider ? panel.id : panel.kind === 'edit' ? 'edit' : model.id}
        >
          {mobile && !details ? null : isProvider ? (
            <ProviderEditor
              selection={panel.id}
              providers={providers}
              controls={controls}
              guard={guard}
              done={show}
              removed={main}
              addModel={(id) => leave(() => view({ kind: 'edit', providerId: id, fromProvider: true }))}
            />
          ) : panel.kind === 'edit' ? (
            <ModelEditor
              initialProvider={panel.providerId}
              model={panel.model}
              controls={controls}
              providers={providers}
              guard={guard}
              connect={() => leave(() => services(firstPreset))}
              cancel={() => leave(goBack ?? main)}
              initialId={items.length ? '' : query.trim()}
              done={show}
            />
          ) : (
            <>
              <div className="model-overview">
                {model.provider ? (
                  <ProviderMark id={model.provider.preset} />
                ) : (
                  <span className="model-symbol">
                    <Box size={21} />
                  </span>
                )}
                <div className="model-caption-text">
                  <h3 title={model.title}>{model.title}</h3>
                  {isActive ? (
                    <small className="model-current">
                      <i />
                      当前使用
                    </small>
                  ) : (
                    <small>{model.provider?.name ?? (model.custom ? '自定义模型' : 'Claude Code')}</small>
                  )}
                </div>
                {(model.custom || model.provider) && (
                  <Icon label="编辑模型" onClick={() => view({ kind: 'edit', model })}>
                    <Pencil />
                  </Icon>
                )}
                <Icon
                  label={model.favorite ? '取消收藏' : '收藏模型'}
                  aria-pressed={model.favorite}
                  className="model-star"
                  onClick={() => controls.update(model.id, { favorite: !model.favorite })}
                >
                  <Star fill={model.favorite ? 'currentColor' : 'none'} />
                </Icon>
              </div>
              <div className="model-resolved">
                {model.raw === 'default' ? (
                  <span>使用 Claude Code 默认模型</span>
                ) : (
                  <>
                    <code dir="auto">{model.raw}</code>
                    <CopyText text={model.raw} />
                  </>
                )}
              </div>
              <LinkedProvider
                providers={providers}
                model={model}
                open={() => (model.provider ? providerPick(model.provider.id) : services())}
              />
              {canTune && <InferenceOptions model={model} controls={controls} />}
              <button
                type="button"
                className="model-price"
                aria-label="模型费率"
                onClick={() => onPrice(model)}
              >
                <Coins size={16} />
                模型费率<small>{priceSummary(model, pricing)}</small>
                <ChevronRight size={15} />
              </button>
              <p className="model-hint">
                {busy
                  ? '当前任务继续使用原配置，修改从下次发送起生效。'
                  : model.provider
                    ? '下次发送时，所选服务商会收到对话上下文。'
                    : null}
              </p>
              <div className="model-footer">
                {canTune && (
                  <button
                    type="button"
                    className="model-reset"
                    disabled={!model.effort && model.thinking == null}
                    onClick={() => controls.update(model.id, { thinking: undefined, effort: undefined })}
                  >
                    <RotateCcw size={14} />
                    重置参数
                  </button>
                )}
                {isActive && !applyHere ? (
                  <button
                    className="secondary"
                    type="button"
                    disabled={controls.native?.pending}
                    onClick={close}
                  >
                    完成
                  </button>
                ) : (
                  <button
                    className="primary"
                    type="button"
                    disabled={controls.native?.pending || !!controls.native?.error}
                    onClick={() => {
                      controls.select(model.id)
                      close()
                    }}
                  >
                    {applyHere
                      ? controls.native?.scope === 'global'
                        ? '应用到全局'
                        : '应用到当前项目'
                      : '使用此模型'}
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
      <DiscardChanges action={discard} clear={() => setDiscard(undefined)} />
    </Modal>
  )
}
