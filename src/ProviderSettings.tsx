import { useEffect, useRef, useState } from 'react'
import {
  Cable,
  Check,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  List,
  LoaderCircle,
  Plus,
  Trash2,
} from 'lucide-react'
import { providerPresets, type ProviderPreset } from '../shared/providerPresets'
import type { Provider, ProviderAuth, ProviderDraft } from '../shared/providers'
import { api, errorMessage, Icon } from './ui'
import type { ConnectionCheck, Providers } from './useProviders'
import { ModelCatalog } from './ModelCatalog'
import { providerModelKey, type ModelControls } from './models'
import './providerSettings.css'

const custom: ProviderPreset = {
  id: 'custom',
  name: '自定义服务商',
  baseUrl: '',
  auth: 'bearer',
  models: [],
  docs: 'https://code.claude.com/docs/en/llm-gateway-connect',
  note: '支持 Anthropic Messages 协议。填写基础地址，系统会自动拼接 /v1/messages。',
}
const presets = [...providerPresets, custom]
const presetFor = (id: string) => presets.find((p) => p.id === id) ?? custom
export const firstPreset = presets[0].id

export function ProviderMark({ id }: { id: string }) {
  return (
    <span className="provider-mark" data-brand={id} aria-hidden>
      {presetFor(id) === custom ? (
        <Cable size={16} />
      ) : (
        <img alt="" width="18" height="18" src={'/providers/' + id + '.svg'} />
      )}
    </span>
  )
}

export function ProviderList({
  items,
  selected,
  select,
}: {
  items: Provider[]
  selected: string
  select: (key: string) => void
}) {
  return (
    <div className="model-list provider-list">
      {items.length > 0 && <div className="model-section">已配置</div>}
      {items.map((p) => (
        <button
          type="button"
          key={p.id}
          className="model-row"
          aria-pressed={selected === p.id}
          onClick={() => select(p.id)}
        >
          <ProviderMark id={p.preset} />
          <span>{p.name}</span>
          <small>{p.models.length} 个模型</small>
        </button>
      ))}
      <div className="model-section">添加服务商</div>
      {presets.map((p) => (
        <button
          type="button"
          key={p.id}
          className="model-row"
          aria-pressed={selected === p.id}
          onClick={() => select(p.id)}
        >
          <ProviderMark id={p.id} />
          <span>{p.name}</span>
          {p.id === 'openrouter' && <small>GPT · Gemini</small>}
          <Plus size={15} />
        </button>
      ))}
    </div>
  )
}

export function providerDraft(provider: Provider): ProviderDraft {
  const { id, revision, preset, name, baseUrl, auth, models } = provider
  return { id, revision, preset, name, baseUrl, auth, models }
}

export function ModelIdInput({
  draft,
  value,
  choose,
  disabled,
  focus,
  extra = [],
  batch,
  currentId,
}: {
  extra?: string[]
  batch?: (ids: string[]) => void
  currentId?: string
  draft?: ProviderDraft
  value: string
  choose: (value: string) => void
  disabled?: boolean
  focus?: boolean
}) {
  const [options, setOptions] = useState<string[]>()
  const [issue, fail] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    fail('')
    setLoading(false)
    setOptions(undefined)
    return () => request.current?.abort()
  }, [draft?.baseUrl, draft?.auth, draft?.apiKey, draft?.id, draft?.revision])
  async function fetchModels() {
    if (!draft) return
    if (!draft.name.trim() || !draft.baseUrl.trim()) return fail('请先填写服务商名称和 API 地址。')
    if (draft.auth !== 'none' && !draft.id && !draft.apiKey) return fail('获取列表前请先填写 API 密钥。')
    const controller = new AbortController()
    request.current = controller
    fail('')
    setOptions(undefined)
    setLoading(true)
    try {
      const data = await api<{ models?: string[]; error?: string }>(
        'providers/models',
        { provider: { ...draft, models: [] } },
        'POST',
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!data.models?.length) throw Error(data.error || '没有可用的模型，请手动填写 ID。')
      setOptions([...new Set(data.models)])
    } catch (error) {
      if (!controller.signal.aborted) fail(errorMessage(error))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  const examples = draft ? presetFor(draft.preset).models : []
  return (
    <div className="model-id-control">
      <div className="provider-model-label">
        <label htmlFor="edit-model-id">模型 ID</label>
        {draft && (
          <button type="button" disabled={loading || disabled} onClick={() => void fetchModels()}>
            {loading ? <LoaderCircle className="spin" size={13} /> : <List size={14} />}
            {loading ? '正在获取' : '获取模型'}
          </button>
        )}
      </div>
      <input
        id="edit-model-id"
        name="model"
        className="field"
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        value={value}
        disabled={disabled}
        autoFocus={focus}
        placeholder="填写服务商提供的模型 ID"
        onChange={(e) => choose(e.target.value)}
      />
      {issue && (
        <p role="status" className="model-error">
          {issue}
        </p>
      )}
      {options ? (
        <ModelCatalog
          options={options}
          multiple={!!batch}
          existing={new Set(draft?.id ? draft.models.map((m) => m.id).filter((id) => id !== currentId) : [])}
          cancel={() => setOptions(undefined)}
          apply={([first, ...others]) => {
            choose(first)
            batch?.(others)
            setOptions(undefined)
          }}
        />
      ) : (
        examples.length > 0 && (
          <div className="model-suggestions" aria-label="模型 ID 示例">
            {examples.map((id) => (
              <button
                type="button"
                key={id}
                disabled={disabled}
                aria-pressed={value === id}
                onClick={() => choose(id)}
              >
                {id}
              </button>
            ))}
          </div>
        )
      )}
      {!!extra.length && (
        <div className="model-suggestions">
          <small>同时添加</small>
          {extra.map((id) => (
            <button
              key={id}
              type="button"
              aria-label={'移除 ' + id}
              onClick={() => batch?.(extra.filter((other) => other !== id))}
            >
              {id} ×
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export type EditGuard = { dirty: (value: boolean) => void; pending: (value: boolean) => void; saving: boolean }
type Props = {
  selection: string
  providers: Providers
  controls: ModelControls
  guard: EditGuard
  done: (key: string) => void
  removed: () => void
  addModel: (providerId: string) => void
}

export function ProviderEditor({ selection, providers, controls, guard, done, removed, addModel }: Props) {
  const provider = providers.providers.find((p) => p.id === selection)
  const preset = presetFor(provider?.preset ?? selection)
  const isCurrent = provider && controls.active.provider?.id === provider.id
  const [name, setName] = useState(() => {
    if (provider) return provider.name
    if (preset.id === 'custom') return ''
    let label = preset.name
    for (let i = 2; providers.providers.some((p) => p.name.toLowerCase() === label.toLowerCase()); i++)
      label = preset.name + ' ' + i
    return label
  })
  const [baseUrl, setUrl] = useState(provider?.baseUrl ?? preset.baseUrl)
  const [auth, setAuth] = useState<ProviderAuth>(provider?.auth ?? preset.auth)
  const [key, setKey] = useState('')
  const [reveal, show] = useState(false)
  const [model, setModel] = useState(
    (isCurrent ? controls.active.raw : provider?.models[0]?.id) ?? preset.models[0] ?? '',
  )
  const [error, fail] = useState('')
  const [removing, remove] = useState(false)
  const [extra, setExtra] = useState<string[]>([])
  const [result, setResult] = useState<ConnectionCheck>()
  const [status, testStatus] = useState<'idle' | 'testing' | 'ok'>('idle')
  const request = useRef<AbortController | undefined>(undefined)
  const notice = useRef<HTMLParagraphElement>(null)
  const sameUrl = provider && provider.baseUrl === baseUrl.trim().replace(/\/+$/, '')
  const keep = !!provider?.hasKey && sameUrl
  const adding = !provider || !provider.models.length
  const draft: ProviderDraft = {
    id: provider?.id,
    revision: provider?.revision,
    name: name.trim(),
    preset: preset.id,
    baseUrl: baseUrl.trim(),
    auth,
    apiKey: auth === 'none' ? undefined : key.trim() || undefined,
    models: adding ? [...new Set([model.trim(), ...extra])].map((id) => ({ id })) : provider.models,
  }
  const unchanged = provider && sameUrl && auth === provider.auth && !draft.apiKey
  const check = result ?? (unchanged ? providers.checked(provider, model.trim()) : undefined)
  function record(ok: boolean) {
    const test = { ok, at: Date.now(), model: model.trim() }
    setResult(test)
    if (unchanged) providers.remember(provider, test)
  }
  const canSubmit = !ready()
  const waiting = status === 'testing'
  const inactive = guard.saving || waiting
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (error || removing || status !== 'idle') notice.current?.scrollIntoView({ block: 'nearest' })
  }, [error, removing, status])
  function invalidate() {
    request.current?.abort()
    fail('')
    testStatus('idle')
    setResult(undefined)
    remove(false)
  }
  function ready() {
    if (!draft.name) return '请填写服务商名称。'
    if (!draft.baseUrl) return '请填写 API 基础地址。'
    if (auth !== 'none' && !draft.apiKey && !keep)
      return provider?.hasKey ? '修改 API 地址后请重新填写密钥。' : '请填写 API 密钥。'
    if (!model.trim()) return '请填写模型 ID。'
  }
  async function test() {
    invalidate()
    const problem = ready()
    if (problem) return fail(problem)
    const controller = new AbortController()
    request.current = controller
    testStatus('testing')
    try {
      const result = await api<{ ok?: boolean; error?: string }>(
        'providers/test',
        { provider: draft, model: model.trim() },
        'POST',
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!result.ok) throw Error(result.error || '无法验证连接。')
      record(true)
      testStatus('ok')
    } catch (e) {
      if (!controller.signal.aborted) {
        record(false)
        testStatus('idle')
        fail(errorMessage(e))
      }
    }
  }
  async function submit(action: 'delete' | 'save' | 'activate', confirmed = false) {
    if (inactive) return
    if (action !== 'delete') {
      const problem = ready()
      if (problem) return fail(problem)
    }
    if (
      !confirmed &&
      (action === 'activate' || (isCurrent && (action === 'delete' || !sameUrl))) &&
      controls.confirmRoute(action === 'delete' ? undefined : draft, () => void submit(action, true))
    )
      return
    guard.pending(true)
    fail('')
    try {
      if (action === 'delete' && provider) {
        await providers.remove(provider)
        controls.replaceProvider(provider.id)
        removed()
      } else {
        const next = await providers.save(draft)
        if (check) providers.remember(next, check)
        controls.replaceProvider(provider?.id, next, action === 'activate' ? model.trim() : undefined)
        done(providerModelKey(next.id, model.trim()))
      }
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      guard.pending(false)
    }
  }
  return (
    <form
      className="provider-editor"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        if (!removing) void submit(provider ? 'save' : 'activate')
      }}
      onChange={() => {
        invalidate()
        guard.dirty(true)
      }}
    >
      <div className="provider-scroll">
        <div className="provider-head">
          <ProviderMark id={preset.id} />
          <h3>{provider ? '编辑服务商' : preset.name}</h3>
          <a href={preset.docs} target="_blank" rel="noopener noreferrer">
            接入文档 <ExternalLink size={12} />
          </a>
          {provider && (
            <Icon
              label="删除服务商"
              disabled={inactive}
              onClick={() => {
                invalidate()
                remove(true)
              }}
            >
              <Trash2 />
            </Icon>
          )}
        </div>
        {preset.note && <p className="model-hint">{preset.note}</p>}
        <fieldset disabled={guard.saving}>
          <h4 className="provider-step">
            <span>1</span>连接
          </h4>
          <div className="provider-pair">
            <label>
              服务商名称
              <input
                className="field"
                value={name}
                maxLength={64}
                placeholder="例如 团队网关"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              认证方式
              <select
                className="field"
                aria-label="认证方式"
                value={auth}
                onChange={(e) => {
                  setAuth(e.target.value as ProviderAuth)
                  setKey('')
                  show(false)
                }}
              >
                <option value="bearer">Bearer Token</option>
                <option value="apiKey">x-api-key</option>
                <option value="none">免密 · 仅本机</option>
              </select>
            </label>
          </div>
          <label>
            API 地址 <small>需兼容 Anthropic Messages</small>
            <input
              aria-label="API 地址"
              className="field"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={baseUrl}
              inputMode="url"
              placeholder="https://gateway.example.com/anthropic"
              onChange={(e) => {
                setUrl(e.target.value)
                if (key) setKey('')
                show(false)
              }}
            />
          </label>
          {provider?.hasKey && !sameUrl && auth !== 'none' && (
            <p className="model-hint">为避免将原密钥发送到新地址，请重新输入密钥。</p>
          )}
          {auth !== 'none' && (
            <div>
              <label htmlFor="provider-key">
                API 密钥 <small>{keep ? '已保存，留空不变' : '仅保存在本机服务端'}</small>
              </label>
              <div className="provider-secret">
                <input
                  id="provider-key"
                  className="field"
                  aria-label="API 密钥"
                  type={reveal ? 'text' : 'password'}
                  value={key}
                  spellCheck={false}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  placeholder={
                    keep ? '••••••••••••' : provider?.hasKey ? '地址已更改，请重新输入密钥' : '输入 API Key'
                  }
                  onChange={(e) => setKey(e.target.value)}
                />
                <Icon
                  disabled={!key}
                  label={reveal ? '隐藏密钥' : '显示密钥'}
                  aria-pressed={reveal}
                  onClick={() => show(!reveal)}
                >
                  {reveal ? <EyeOff /> : <Eye />}
                </Icon>
              </div>
            </div>
          )}
          <h4 className="provider-step">
            <span>2</span>模型
          </h4>
          {adding ? (
            <ModelIdInput
              draft={draft}
              value={model}
              extra={extra}
              batch={setExtra}
              choose={(id) => {
                setModel(id)
                invalidate()
                guard.dirty(true)
              }}
            />
          ) : (
            <div>
              <div className="provider-model-label">
                <label htmlFor="test-model">测试模型</label>
                <button type="button" onClick={() => addModel(provider.id)}>
                  <Plus size={13} />
                  添加模型
                </button>
              </div>
              <select
                id="test-model"
                className="field"
                value={model}
                onChange={(e) => {
                  e.stopPropagation()
                  invalidate()
                  setModel(e.target.value)
                }}
              >
                {provider.models.map((m) => (
                  <option key={m.id}>{m.id}</option>
                ))}
              </select>
            </div>
          )}
        </fieldset>
        <h4 className="provider-step">
          <span>3</span>验证 <small>可选 · 仅验证所选模型的文本回复</small>
        </h4>
        {!waiting && <CheckStatus result={check} />}
        <p
          ref={notice}
          role={error || removing ? 'alert' : 'status'}
          className={error || removing ? 'model-error' : status === 'ok' ? 'provider-ok' : 'model-hint'}
        >
          {error ||
            (removing
              ? '删除此服务商及其 ' +
                provider!.models.length +
                ' 个模型和密钥？历史对话会保留。' +
                '全局和当前项目中使用它的选择将恢复原配置，其他项目需重新选择。'
              : status === 'ok'
                ? '测试成功，模型已响应。'
                : waiting
                  ? '正在测试模型连接…'
                  : '仅发送简短消息，不带项目或对话内容，可能计费。')}
        </p>
      </div>
      <div className="model-footer">
        {removing ? (
          <>
            <button type="button" className="secondary" disabled={inactive} onClick={invalidate}>
              取消
            </button>
            <button type="button" className="primary" disabled={inactive} onClick={() => void submit('delete')}>
              确认删除
            </button>
          </>
        ) : (
          <>
            <button type="button" className="test-connection" disabled={inactive} onClick={() => void test()}>
              {waiting ? <LoaderCircle className="spin" /> : status === 'ok' ? <Check /> : <Cable />}测试连接
            </button>
            {!provider && (
              <button
                type="button"
                className="secondary"
                disabled={!canSubmit || inactive}
                onClick={() => void submit('save')}
              >
                仅保存
              </button>
            )}
            <button type="submit" className="primary" disabled={!canSubmit || inactive}>
              {guard.saving ? '保存中…' : provider ? '保存修改' : '保存并使用'}
            </button>
          </>
        )}
      </div>
    </form>
  )
}

function CheckStatus({ result }: { result?: ConnectionCheck }) {
  return (
    <small className="provider-check" data-ok={result?.ok}>
      {result ? (
        <>
          {result.ok ? '上次通过' : '上次失败'} ·{' '}
          {new Date(result.at).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}{' '}
          · {result.model}
        </>
      ) : (
        '未测试'
      )}
    </small>
  )
}

export function LinkedProvider({
  providers,
  model,
  open,
}: {
  providers: Providers
  model: ModelControls['active']
  open: () => void
}) {
  return (
    <>
      <button type="button" className="provider-link" onClick={open}>
        <Cable size={16} />
        服务商<span>{model.provider?.name ?? '本地 Claude Code'}</span>
        <ChevronRight size={15} />
      </button>
      {model.provider && <CheckStatus result={providers.checked(model.provider, model.raw)} />}
    </>
  )
}
