import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ChevronRight, PencilLine, Plus, RotateCcw, Trash2 } from 'lucide-react'
import {
  claudeRate,
  deepSeekRate,
  peakMultiplier,
  modelKey,
  overrideFor,
  type Currency,
  type PricingSettingsValue,
  type PriceRate,
} from '../shared/pricing'
import type { Provider } from '../shared/providers'
import { Modal } from './ui'
import { rateSource } from './useProviders'
import { DiscardChanges } from './ModelDialogs'
import './pricingSettings.css'

type Props = {
  value: PricingSettingsValue
  onChange: (next: PricingSettingsValue) => void
  models: string[]
  initialModel: string
  initialProvider?: string
  providers: Provider[]
  close: () => void
  back: () => void
}

type Prices = Omit<PriceRate, 'currency' | 'model' | 'providerId'>
type Tariff = {
  currency: Currency
  tiers: { label: string; prices: Prices }[]
  mode?: '分时' | '分档'
  note?: string
}

const fields = [
  ['input', '普通输入'],
  ['output', '输出'],
  ['cacheRead', '缓存命中'],
  ['cacheWrite', '缓存写入'],
  ['cacheWrite1h', '缓存写入（1 小时，可选）'],
] as const

function decimal(text: string) {
  const n = Number(text)
  return /^(?:\d+\.?\d*|\.\d+)$/.test(text.trim()) && Number.isFinite(n) ? n : NaN
}

// The reference table and the editor share the same source and tier boundaries.
function referenceFor(model: string, display: PricingSettingsValue['currency']): Tariff | undefined {
  const currency = display === 'USD' ? 'USD' : 'CNY'
  const ds = deepSeekRate(model, currency)
  if (ds) {
    const peak = {
      input: ds.input * peakMultiplier,
      output: ds.output * peakMultiplier,
      cacheRead: ds.cacheRead * peakMultiplier,
      cacheWrite: ds.cacheWrite * peakMultiplier,
    }
    return {
      currency,
      mode: '分时',
      tiers: [
        { label: '空闲', prices: ds },
        { label: '高峰', prices: peak },
      ],
      note: '北京时间周一至周五 9–12 点、14–18 点为高峰，法定节假日除外。',
    }
  }
  const base = claudeRate(model, 0)
  if (!base) return
  const long = claudeRate(model, 100001)
  if (long && long.input !== base.input)
    return {
      currency: 'USD',
      mode: '分档',
      tiers: [
        { label: '≤ 10 万', prices: base },
        { label: '> 10 万', prices: long },
      ],
      note: '按单次请求的输入量分档，含缓存读取和写入。',
    }
  return { currency: 'USD', tiers: [{ label: '标准', prices: base }] }
}

function price(amount: number, currency: Currency) {
  return (currency === 'CNY' ? '¥' : '$') + amount.toLocaleString('zh-CN', { maximumSignificantDigits: 12 })
}

function PriceTable({ tariff }: { tariff: Tariff }) {
  const { currency, tiers, note } = tariff
  return (
    <>
      <table className="price-table">
        <thead>
          <tr>
            <th>每百万 tokens</th>
            {tiers.map(({ label }) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map(
            ([key, label]) =>
              tiers[0].prices[key] != null && (
                <tr key={key}>
                  <th scope="row">{key === 'cacheWrite1h' ? '写入（1 小时）' : label}</th>
                  {tiers.map(({ label, prices }) => (
                    <td key={label}>{price(prices[key]!, currency)}</td>
                  ))}
                </tr>
              ),
          )}
        </tbody>
      </table>
      {note && <p className="price-note">{note}</p>}
    </>
  )
}

function ModelId({ model }: { model: string }) {
  return (
    <span className="price-model" title={model}>
      {model}
    </span>
  )
}

function CurrentRate({
  model,
  custom,
  scope,
  currency,
  edit,
  reset,
}: {
  model: string
  scope: string
  custom?: PriceRate
  currency: PricingSettingsValue['currency']
  edit: () => void
  reset: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const reference = referenceFor(model, currency)
  return (
    <section className="price-current">
      <p className="price-note price-scope">
        {scope}
        {custom && !custom.providerId && ' · 通用费率'}
      </p>
      {custom ? (
        <>
          <button type="button" className="price-line price-entry" onClick={edit}>
            <ModelId model={model} />
            <small>自定义</small>
            <PencilLine size={15} aria-label="编辑费率" />
          </button>
          <PriceTable tariff={{ currency: custom.currency, tiers: [{ label: '固定单价', prices: custom }] }} />
        </>
      ) : (
        !reference && (
          <>
            <div className="price-line price-entry">
              <ModelId model={model} />
              <small>自动匹配</small>
            </div>
            <p className="price-note">
              没有内置参考价。收到 Claude Code 报价后可估算费用，也可以添加自定义费率。
            </p>
          </>
        )
      )}
      {reference && (
        <details className="price-reference" open={!custom}>
          <summary className="price-line price-entry">
            {custom ? <span>查看公开参考价</span> : <ModelId model={model} />}
            {!custom && <small>自动 · 参考价</small>}
            <ChevronRight size={15} />
          </summary>
          <PriceTable tariff={reference} />
        </details>
      )}
      {custom &&
        (confirm ? (
          <div className="price-reset">
            <p className="price-note" role="alert">
              将移除此项{custom.providerId ? '连接' : '通用'}费率，重新匹配价格。
            </p>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => setConfirm(false)}>
                取消
              </button>
              <button type="button" className="primary" onClick={reset}>
                确认恢复
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="price-add price-reset" onClick={() => setConfirm(true)}>
            <RotateCcw size={14} />
            恢复自动
          </button>
        ))}
    </section>
  )
}

// Preserve partially typed decimals and distinguish empty fields from a free rate.
function amounts(prices?: Prices) {
  return Object.fromEntries(
    fields.map(([key]) => [
      key,
      prices?.[key] == null
        ? ''
        : prices[key].toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 15 }),
    ]),
  )
}

function RateEditor({
  value,
  onChange,
  models,
  initialModel,
  initialProvider,
  providers,
  back,
  index,
  leave,
  modified,
}: Props & { index: number; leave: () => void; modified: RefObject<boolean> }) {
  const item = value.overrides[index]
  const list = useId()
  const [scope, setScope] = useState((item ? item.providerId : initialProvider) ?? '')
  const duplicate = (name: string) =>
    value.overrides.some(
      (rate, i) => i !== index && (rate.providerId ?? '') === scope && modelKey(rate.model) === modelKey(name),
    )
  const [model, setModel] = useState(item?.model ?? (duplicate(initialModel) ? '' : initialModel))
  const [currency, setCurrency] = useState<Currency>(
    () =>
      item?.currency ??
      (value.currency === 'auto' ? (referenceFor(model, 'auto')?.currency ?? 'CNY') : value.currency),
  )
  const [draft, setDraft] = useState(() => amounts(item))
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const reference = referenceFor(model, currency)
  const serialized = JSON.stringify([model, scope, currency, draft])
  const original = useRef(serialized)
  useLayoutEffect(() => {
    modified.current = serialized !== original.current
  }, [serialized, modified])
  function clearNotice() {
    setRemoving(false)
    setError('')
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!modelKey(model)) return setError('请输入模型 ID')
    if (duplicate(model)) return setError('这个模型已有费率，请编辑已有条目')
    const rate: PriceRate = { model: model.trim(), currency, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    if (scope) rate.providerId = scope
    for (const [key, label] of fields) {
      const text = draft[key].trim()
      if (!text && key === 'cacheWrite1h') continue
      const n = decimal(text)
      if (!Number.isFinite(n)) return setError(label + '单价请填写非负数字，免费请填 0')
      rate[key] = n
    }
    const overrides = [...value.overrides]
    overrides[index] = rate
    onChange({ ...value, overrides })
    back()
  }
  function remove() {
    if (!removing) {
      setError('')
      return setRemoving(true)
    }
    onChange({ ...value, overrides: value.overrides.filter((_, i) => i !== index) })
    back()
  }
  return (
    <form className="results pricing-settings" onSubmit={save} onInput={clearNotice}>
      <div className="price-line">
        <strong>
          {item ? '编辑费率' : '添加费率'}
          <small className="price-short-unit">每百万 tokens</small>
        </strong>
        <select
          name="currency"
          aria-label="计价币种"
          value={currency}
          onChange={(e) => setCurrency(e.target.value as Currency)}
        >
          <option value="CNY">人民币 ¥</option>
          <option value="USD">美元 $</option>
        </select>
      </div>
      <label className="price-line price-connection">
        适用连接
        <select value={scope} aria-label="适用连接" onChange={(event) => setScope(event.target.value)}>
          <option value="">所有连接 · 同名模型</option>
          <option value="local">本地 Claude Code</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {scope && scope !== 'local' && !providers.some((p) => p.id === scope) && (
            <option value={scope}>{rateSource(providers, scope)}</option>
          )}
        </select>
      </label>
      <label className="price-field">
        模型 ID
        <input
          className="field"
          name="model"
          list={list}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="选择或输入模型 ID"
          maxLength={512}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
      </label>
      <datalist id={list}>
        {Array.from(new Set(providers.find((p) => p.id === scope)?.models.map((m) => m.id) ?? models))
          .filter((model) => model && !duplicate(model))
          .map((model) => (
            <option key={model} value={model} />
          ))}
      </datalist>
      {reference && (
        <div className="price-presets">
          <span>填入参考价</span>
          {reference.tiers.map(({ label, prices }) => (
            <button
              type="button"
              key={label}
              className="secondary"
              onClick={() => {
                clearNotice()
                setCurrency(reference.currency)
                setDraft(amounts(prices))
              }}
            >
              {label} {reference.currency === 'CNY' ? '¥' : '$'}
            </button>
          ))}
        </div>
      )}
      <p className="price-unit">每百万 tokens 的单价</p>
      <div className="price-grid">
        {fields.map(([key, label]) => (
          <label key={key} className="price-field">
            {label}
            <input
              name={key}
              className="field"
              inputMode="decimal"
              autoComplete="off"
              value={draft[key]}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              placeholder={key === 'cacheWrite1h' ? '留空沿用缓存写入单价' : '0.00'}
            />
          </label>
        ))}
      </div>
      <div className="price-footer">
        <p className="price-note" role={error || removing ? 'alert' : undefined}>
          {error ||
            (removing
              ? '删除后，会重新匹配该范围内的历史费用。'
              : (scope
                  ? '仅重估此连接与模型的历史费用。'
                  : '重估所有未单独定价的同名模型，含来源未知的历史记录。') +
                (reference?.mode ? '固定单价会覆盖' + reference.mode + '计价。' : ''))}
        </p>
        <div className="actions">
          {item && (
            <button type="button" className="price-delete" onClick={remove}>
              <Trash2 size={15} />
              {removing ? '确认删除' : '删除'}
            </button>
          )}
          <button className="secondary" type="button" onClick={leave}>
            取消
          </button>
          <button className="primary" type="submit">
            保存费率
          </button>
        </div>
      </div>
    </form>
  )
}

export function PricingSettings(props: Props) {
  const { value, onChange, back, initialModel, initialProvider, providers, close } = props
  const modified = useRef(false)
  const [discard, setDiscard] = useState<() => void>()
  const [editing, setEditing] = useState<number>()
  const [fx, setFx] = useState(String(value.usdToCny ?? ''))
  const [error, setError] = useState('')
  const rate = decimal(fx)
  const dirty = fx.trim() ? rate !== value.usdToCny : value.usdToCny != null
  const match = overrideFor(value.overrides, initialModel, initialProvider)
  const current = match ? value.overrides.indexOf(match) : -1
  function finishEditing() {
    modified.current = false
    setEditing(undefined)
  }
  function leave(action: () => void, leavingEditor = false) {
    if ((editing != null && modified.current) || (!leavingEditor && dirty)) setDiscard(() => action)
    else action()
  }
  function edit(index: number) {
    leave(() => {
      setFx(String(value.usdToCny ?? ''))
      setError('')
      setEditing(index)
    })
  }
  function goBack() {
    if (editing != null) leave(finishEditing, true)
    else leave(back)
  }
  function applyRate(e?: FormEvent<HTMLFormElement>) {
    e?.preventDefault()
    if (fx.trim() && !(rate > 0)) {
      setError('汇率须为大于 0 的数字')
      return false
    }
    onChange({ ...value, usdToCny: fx.trim() ? rate : undefined })
    setError('')
    return true
  }
  return (
    <Modal title="模型费率" className="dialog-pricing" close={() => leave(close)} back={goBack}>
      {editing !== undefined && (
        <RateEditor {...props} index={editing} back={finishEditing} leave={goBack} modified={modified} />
      )}
      <div className="results pricing-settings" hidden={editing !== undefined}>
        {initialModel && (
          <CurrentRate
            key={initialModel}
            model={initialModel}
            scope={
              initialProvider
                ? rateSource(providers, initialProvider)
                : '历史连接未知 · 仅匹配通用费率和自动报价'
            }
            custom={value.overrides[current]}
            currency={value.currency}
            edit={() => edit(current)}
            reset={() => onChange({ ...value, overrides: value.overrides.filter((_, i) => i !== current) })}
          />
        )}
        <label className="price-line">
          显示币种
          <select
            value={value.currency}
            onChange={(e) => {
              const currency = e.target.value as PricingSettingsValue['currency']
              leave(() => {
                setFx(String(value.usdToCny ?? ''))
                setError('')
                onChange({ ...value, currency })
              })
            }}
          >
            <option value="auto">自动（原币）</option>
            <option value="CNY">人民币 ¥</option>
            <option value="USD">美元 $</option>
          </select>
        </label>
        {value.currency !== 'auto' && (
          <form className="price-line price-fx" onSubmit={applyRate}>
            <label>
              1 美元 ={' '}
              <input
                className="field"
                aria-label="美元兑人民币汇率"
                inputMode="decimal"
                placeholder="手动汇率"
                value={fx}
                onChange={(e) => {
                  setFx(e.target.value)
                  setError('')
                }}
              />{' '}
              元
            </label>
            <button type="submit" className="secondary" disabled={!dirty}>
              应用
            </button>
          </form>
        )}
        {error && value.currency !== 'auto' && (
          <p className="price-note" role="alert">
            {error}
          </p>
        )}
        {value.currency !== 'auto' && (
          <p className="price-note">DeepSeek 公开价按所选币种匹配。其他费率未设汇率时保留原币。</p>
        )}
        <div className="price-line price-heading">
          <strong>{current < 0 ? '自定义费率' : '其他模型费率'}</strong>
          <button className="price-add" type="button" onClick={() => edit(value.overrides.length)}>
            <Plus size={16} />
            添加费率
          </button>
        </div>
        {value.overrides.map(
          (item, i) =>
            i !== current && (
              <button
                type="button"
                className="price-line price-entry"
                key={JSON.stringify([item.providerId, item.model])}
                onClick={() => edit(i)}
              >
                <span>
                  <ModelId model={item.model} />
                  <small>{rateSource(providers, item.providerId)}</small>
                  <small>
                    输入 {price(item.input, item.currency)} · 输出 {price(item.output, item.currency)} / 百万
                    tokens
                  </small>
                </span>
                <ChevronRight size={15} />
              </button>
            ),
        )}
        <p className="price-note">
          优先使用该连接的费率，其次使用通用费率，最后匹配自动报价。历史记录会按新价格重估。
        </p>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (value.currency === 'auto' || !dirty || applyRate()) back()
            }}
          >
            完成
          </button>
        </div>
      </div>
      <DiscardChanges action={discard} clear={() => setDiscard(undefined)} />
    </Modal>
  )
}
