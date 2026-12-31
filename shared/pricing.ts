// Prices are expressed in the selected currency per one million tokens.
export type Currency = 'CNY' | 'USD'
export type PriceRate = {
  model: string
  // Unscoped overrides remain valid across all connections.
  providerId?: string
  currency: Currency
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cacheWrite1h?: number
}
export type PricingSettingsValue = {
  currency: 'auto' | Currency
  usdToCny?: number
  overrides: PriceRate[]
}
export const defaultPricing: PricingSettingsValue = { currency: 'auto', overrides: [] }

// cacheWrite1h is a subset of cacheWrite. input excludes all cache tokens.
export type Tokens = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cacheWrite1h: number
}
export type ModelUsage = Tokens & {
  model: string
  // 'local' is reserved for the CLI. Older transcripts have no known source.
  providerId?: string
  canonical?: string
  costUSD?: number
  basis?: 'list' | 'managed' | 'published'
  peak?: Tokens
  periodUnknown?: boolean
}
export type Billing = {
  turn: ModelUsage[]
  total: ModelUsage[]
}

export function tokenSum(items: Tokens[]): Tokens {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }
  for (const row of items) {
    sum.input += row.input
    sum.output += row.output
    sum.cacheRead += row.cacheRead
    sum.cacheWrite += row.cacheWrite
    sum.cacheWrite1h += row.cacheWrite1h
  }
  return sum
}
export function totalInput(row: Tokens) {
  return row.input + row.cacheRead + row.cacheWrite
}

// Official regional price lists, per 1M tokens, checked 2026-12-31.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// https://api-docs.deepseek.com/quick_start/pricing/
// A provider's account currency selects a tariff, not a live FX conversion.
const deepSeek = {
  flash: {
    CNY: { input: 1, output: 4, cacheRead: 0.02 },
    USD: { input: 0.15, output: 0.6, cacheRead: 0.003 },
  },
  pro: {
    CNY: { input: 4.5, output: 13.5, cacheRead: 0.15 },
    USD: { input: 0.66, output: 1.98, cacheRead: 0.022 },
  },
}
export const modelKey = (model: string) =>
  model
    .trim()
    .toLowerCase()
    .replace(/\[1m\]$/, '')
function deepSeekTier(model: string) {
  const id = modelKey(model).replace(/^deepseek\//, '')
  if (/^deepseek-(?:flash|v4-flash(?:-vision-exp)?|v4\.1-flash(?:-1214)?)$/.test(id)) return 'flash'
  if (/^deepseek-v4-pro(?:-0813)?$/.test(id)) return 'pro'
}

export const peakMultiplier = 2
export function deepSeekRate(model: string, currency: Currency) {
  const tier = deepSeekTier(model)
  if (!tier) return
  const base = deepSeek[tier][currency]
  return { ...base, cacheWrite: base.input }
}

// Historical messages have per-call usage but lack the SDK's live cost basis.
// Standard Claude API rates per million tokens, reviewed 2026-12-31.
// https://platform.claude.com/docs/en/about-claude/pricing
function claudeInput(model: string, input: number): [number, number] | undefined {
  const id = modelKey(model).replace(/-\d{8}$/, '')
  if (/^claude-(fable|mythos)-5-2$/.test(id)) return [8, 0.025]
  if (/^claude-(fable|mythos)-5-1$/.test(id)) return [10, 0.025]
  if (/^claude-(fable|mythos)-5$/.test(id)) return [10, 0.1]
  if (/^claude-opus-5-[56]$/.test(id)) return [4, 0.05]
  if (/^claude-opus-(5|4-[5-8])$/.test(id)) return [5, 0.1]
  if (/^claude-opus-4(-1)?$/.test(id)) return [15, 0.1]
  if (/^claude-sonnet-5-[56]$/.test(id)) return [2, 0.05]
  if (id === 'claude-sonnet-5') return [2, 0.1]
  if (/^claude-sonnet-4(-[56])?$/.test(id)) return [3, 0.1]
  if (id === 'claude-haiku-4-5') return [1, 0.1]
  if (id === 'claude-haiku-5-5') return [input > 100000 ? 0.5 : 0.1, 0.1]
}

export function claudeRate(model: string, input: number) {
  const prices = claudeInput(model, input)
  if (!prices) return
  const [base, read] = prices
  return {
    input: base,
    output: base * 5,
    cacheRead: base * read,
    cacheWrite: base * 1.25,
    cacheWrite1h: base * 2,
  }
}

export function tokenCost(usage: Tokens, rate: Omit<PriceRate, 'model' | 'currency'>) {
  return (
    (usage.input * rate.input +
      usage.output * rate.output +
      usage.cacheRead * rate.cacheRead +
      (usage.cacheWrite - usage.cacheWrite1h) * rate.cacheWrite +
      usage.cacheWrite1h * (rate.cacheWrite1h ?? rate.cacheWrite)) /
    1_000_000
  )
}

export function overrideFor(rates: PriceRate[], model: string, providerId?: string, canonical?: string) {
  const find = (id: string, scope?: string) =>
    rates.find((r) => r.providerId === scope && modelKey(r.model) === modelKey(id))
  const match = (scope?: string) => find(model, scope) ?? (canonical ? find(canonical, scope) : undefined)
  return match(providerId) ?? (providerId ? match() : undefined)
}

type LinePrice = { amount: number; currency: Currency; source: string; approximatePeriod?: boolean }
function quote(usage: ModelUsage, settings: PricingSettingsValue): LinePrice | undefined {
  const custom = overrideFor(settings.overrides, usage.model, usage.providerId, usage.canonical)
  if (custom)
    return {
      currency: custom.currency,
      amount: tokenCost(usage, custom),
      source: '自定义费率',
    }
  // A managed price row represents a negotiated contract. It takes priority
  // over public prices, but an explicit local override always wins.
  if (usage.basis === 'managed' && usage.costUSD != null)
    return { currency: 'USD', amount: usage.costUSD, source: '组织费率' }
  const currency = settings.currency === 'auto' ? 'CNY' : settings.currency
  const rate =
    deepSeekRate(usage.model, currency) ?? (usage.canonical && deepSeekRate(usage.canonical, currency))
  if (rate) {
    const offPeak = tokenCost(usage, rate)
    // Peak prices are exactly twice the off-peak prices.
    const extra = usage.peak ? tokenCost(usage.peak, rate) : 0
    const period = !extra ? '空闲' : extra === offPeak ? '高峰' : '分时'
    return {
      currency,
      amount: offPeak + extra * (peakMultiplier - 1),
      source: 'DeepSeek 公开价 · ' + period,
      approximatePeriod: usage.periodUnknown,
    }
  }
  if (usage.basis === 'published' && usage.costUSD != null)
    return { currency: 'USD', amount: usage.costUSD, source: 'Claude 公开价' }
  if (usage.basis === 'list' && usage.costUSD != null)
    return { currency: 'USD', amount: usage.costUSD, source: 'Claude Code 目录价' }
}

export function formatMoney(amount: number, currency: Currency) {
  const symbol = currency === 'CNY' ? '¥' : '$'
  if (amount > 0 && amount < 0.000001) return '<' + symbol + '0.000001'
  return (
    symbol +
    amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: amount < 0.01 ? 6 : 4 })
  )
}

export function estimate(rows: ModelUsage[], settings: PricingSettingsValue) {
  const amounts = new Map<Currency, number>()
  const sources = new Set<string>()
  const unknown = new Set<string>()
  let needsRate = false
  let converted = false
  let approximatePeriod = false
  for (const row of rows) {
    const price = quote(row, settings)
    if (!price || !Number.isFinite(price.amount) || price.amount < 0) {
      unknown.add(row.model)
      continue
    }
    sources.add(price.source)
    if (price.approximatePeriod) approximatePeriod = true
    let { amount, currency } = price
    if (settings.currency !== 'auto' && currency !== settings.currency) {
      const fx = settings.usdToCny
      if (fx && fx > 0 && Number.isFinite(fx)) {
        amount = currency === 'USD' ? amount * fx : amount / fx
        currency = settings.currency
        converted = true
      } else needsRate = true
    }
    amounts.set(currency, (amounts.get(currency) ?? 0) + amount)
  }
  // Never pass off a subtotal as the full price of a multi-model turn.
  const known = [...amounts].map(([unit, value]) => formatMoney(value, unit)).join(' + ')
  const text = unknown.size ? '费率未知' : known || '—'
  const subtotal = unknown.size && known ? known : undefined
  return {
    text,
    subtotal,
    unknown: [...unknown],
    sources: [...sources],
    needsRate,
    converted,
    approximatePeriod,
  }
}
