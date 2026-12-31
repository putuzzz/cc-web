import type { SDKPartialAssistantMessage, SDKResultSuccess } from '@anthropic-ai/claude-agent-sdk'
import { mergeUsage } from '../shared/metering.ts'
import { claudeRate, tokenCost, tokenSum, totalInput, type Tokens, type ModelUsage } from '../shared/pricing.ts'
import { deepSeekPeak } from '../shared/pricingHours.ts'

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0

function counters(usage: Record<string, unknown>): Tokens {
  const creation = usage.cache_creation as { ephemeral_1h_input_tokens?: unknown } | null
  const cacheWrite = count(usage.cache_creation_input_tokens)
  return {
    input: count(usage.input_tokens),
    output: count(usage.output_tokens),
    cacheRead: count(usage.cache_read_input_tokens),
    cacheWrite,
    cacheWrite1h: Math.min(cacheWrite, count(creation?.ephemeral_1h_input_tokens)),
  }
}

function callUsage(model: string, usage: Record<string, unknown>, timestamp?: string): ModelUsage {
  const tokens = counters(usage)
  const row: ModelUsage = { model, ...tokens }
  if (/deepseek/i.test(model)) {
    const time = timestamp ? Date.parse(timestamp) : NaN
    if (!Number.isFinite(time)) row.periodUnknown = true
    if (deepSeekPeak(Number.isFinite(time) ? time : Date.now())) row.peak = tokens
  }
  const prices = claudeRate(model, totalInput(tokens))
  if (prices) {
    const fast = usage.speed === 'fast' ? 2 : 1
    const region = usage.inference_geo === 'us' ? 1.1 : 1
    row.basis = 'published'
    row.costUSD = tokenCost(tokens, prices) * fast * region
  }
  return row
}

export class UsageCollector {
  // A streamed block can be emitted before the final cumulative usage delta.
  // Track the main stream and parallel subagent streams independently.
  private streams = new Map<
    string | null,
    { id: string; model: string; usage: Record<string, unknown>; time: string }
  >()
  private finalized = new Set<string>()
  private calls = new Map<string, ModelUsage>()
  stream({ event, parent_tool_use_id: parent }: SDKPartialAssistantMessage) {
    if (event.type === 'message_start' && event.message.id && event.message.model) {
      const { id, model, usage } = event.message
      this.streams.set(parent, { id, model, usage: { ...usage }, time: new Date().toISOString() })
    } else if (event.type === 'message_delta') {
      const current = this.streams.get(parent)
      if (!current) return
      for (const [field, value] of Object.entries(event.usage ?? {})) {
        if (value != null) current.usage[field] = value
      }
      const row = callUsage(current.model, current.usage, current.time)
      if (totalInput(row) || row.output) {
        this.calls.set(current.id, row)
        this.finalized.add(current.id)
      }
    } else if (event.type === 'message_stop') this.streams.delete(parent)
  }
  record(message: { id?: unknown; model?: unknown; usage?: unknown }, timestamp?: string) {
    if (typeof message.id === 'string' && this.finalized.has(message.id)) return
    if (typeof message.model !== 'string' || !message.usage || typeof message.usage !== 'object') return
    const row = callUsage(message.model, message.usage as Record<string, unknown>, timestamp)
    if (!totalInput(row) && !row.output) return
    const key = typeof message.id === 'string' && message.id ? message.id : '#' + this.calls.size
    this.calls.set(key, row)
  }
  rows() {
    return mergeUsage([...this.calls.values()])
  }
  finish(result: SDKResultSuccess, fallback?: string) {
    const snapshot = Object.entries(result.modelUsage ?? {}).flatMap(([model, u]) => {
      const row: ModelUsage = {
        model,
        input: count(u.inputTokens),
        output: count(u.outputTokens),
        cacheRead: count(u.cacheReadInputTokens),
        cacheWrite: count(u.cacheCreationInputTokens),
        cacheWrite1h: Math.min(count(u.cacheCreationInputTokens), count(u.cacheCreationEphemeral1hInputTokens)),
      }
      if (u.canonicalModel && u.canonicalModel !== model) row.canonical = u.canonicalModel
      // A model without a catalog match still gets a plausible-looking
      // fallback dollar amount. Never pass that amount to the client.
      if (
        (u.costBasis === 'managed' ||
          u.costBasis === 'list' ||
          (u.costBasis == null && claudeRate(u.canonicalModel ?? model, totalInput(row)))) &&
        Number.isFinite(u.costUSD) &&
        u.costUSD >= 0
      ) {
        row.costUSD = u.costUSD
        row.basis = u.costBasis ?? 'list'
      }
      return totalInput(row) || row.output || row.costUSD ? [row] : []
    })
    const model = fallback || (snapshot.length === 1 ? snapshot[0].model : '未知模型')
    const main = callUsage(model, result.usage, new Date().toISOString())
    const observed = this.rows()
    const sum = tokenSum(observed)
    // The result is authoritative when a provider only reports final counts.
    const usage = totalInput(sum) >= totalInput(main) && sum.output >= main.output ? observed : [main]
    return { usage, snapshot }
  }
}
