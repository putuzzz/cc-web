import test from 'node:test'
import assert from 'node:assert/strict'
import type { SDKMessage, SDKResultSuccess, SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import { historyMessages, streamMessages } from '../server/claudeMessages.ts'
import { deepSeekPeak } from '../shared/pricingHours.ts'
import { UsageCollector } from '../server/usage.ts'
import type { RunEvent } from '../shared/claude.ts'
import { mergeUsage, turnUsage } from '../shared/metering.ts'
import {
  defaultPricing,
  estimate,
  tokenSum,
  totalInput,
  type ModelUsage,
  type PricingSettingsValue,
} from '../shared/pricing.ts'
import { recalledTurn, rememberTurn } from '../src/turnData.ts'

const flash = 'deepseek-v4.1-flash'
const sonnet = 'claude-sonnet-4-6'
const million = 1_000_000
const base: ModelUsage = {
  model: flash,
  input: million,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  output: 0,
}
const off = '2026-12-31T08:59:59+08:00'
const peak = '2026-12-31T09:00:00+08:00'

test('DeepSeek uses Beijing time, including the midday break, weekends and public holidays', () => {
  const at = (iso: string) => deepSeekPeak(Date.parse(iso))
  assert.equal(at(off), false)
  assert.equal(at(peak), true)
  assert.equal(at('2026-12-31T04:00Z'), false)
  assert.equal(at('2026-12-31T06:00Z'), true)
  assert.equal(at('2026-12-31T10:00Z'), false)
  assert.equal(at('2026-12-26T08:00Z'), false)
  assert.equal(at('2026-10-01T08:00Z'), false)
  assert.equal(at('2027-01-01T08:00Z'), false)
})

test('history deduplicates API messages and preserves per-call peak weights in both currencies', () => {
  function item(id: string, timestamp: string, output: number): SessionMessage & { timestamp: string } {
    return {
      uuid: crypto.randomUUID(),
      session_id: 'history',
      parent_tool_use_id: null,
      parent_agent_id: null,
      type: 'assistant',
      timestamp,
      message: {
        id,
        model: flash,
        content: 'answer',
        usage: { input_tokens: million, cache_read_input_tokens: million, output_tokens: output },
      },
    }
  }
  const history = historyMessages([item('a', off, 1), item('a', off, million), item('b', peak, million)])
  assert.equal(history.length, 1)
  const usage = history[0].usage!
  assert.equal(usage.length, 1)
  assert.equal(usage[0].output, 2 * million)
  assert.equal(usage[0].peak?.cacheRead, million)
  assert.equal(estimate(usage, defaultPricing).text, '¥15.06')
  assert.equal(estimate(usage, { currency: 'USD', overrides: [] }).text, '$2.259')
  const saved = recalledTurn('history', history[0].id, usage)!
  const next = recalledTurn('history', 'next', [base], saved)!
  assert.equal(estimate(next.billing!.total, defaultPricing).text, '¥16.06')
})

test('custom rates win over managed pricing, never double-count 1h writes and allow zero', () => {
  const sample: ModelUsage = {
    ...base,
    canonical: 'route',
    basis: 'managed',
    costUSD: 99,
    cacheRead: 2 * million,
    cacheWrite: million,
    cacheWrite1h: million / 4,
    output: million / 2,
  }
  const custom: PricingSettingsValue = {
    currency: 'auto',
    overrides: [
      {
        model: ' Route[1m]',
        currency: 'CNY',
        input: 2,
        cacheRead: 0.5,
        output: 4,
        cacheWrite: 4,
        cacheWrite1h: 8,
      },
    ],
  }
  assert.equal(totalInput(sample), 4 * million)
  assert.equal(estimate([sample], defaultPricing).text, '$99.00')
  assert.equal(estimate([sample], custom).text, '¥10.00')
  delete custom.overrides[0].cacheWrite1h
  assert.equal(estimate([sample], custom).text, '¥9.00')
  custom.overrides.push({ model: flash, currency: 'USD', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  assert.equal(estimate([sample], custom).text, '$0.00')
})

test('historical Claude rates include cache reads, 5m and 1h writes, and prompt length tiers', () => {
  const collector = new UsageCollector()
  collector.record({
    model: sonnet,
    usage: {
      input_tokens: million,
      output_tokens: million,
      cache_read_input_tokens: million,
      cache_creation_input_tokens: 2 * million,
      cache_creation: { ephemeral_1h_input_tokens: million },
    },
  })
  assert.equal(estimate(collector.rows(), defaultPricing).text, '$28.05')
  const tiered = new UsageCollector()
  for (const input_tokens of [100000, 200000]) {
    tiered.record({ model: 'claude-haiku-5-5', usage: { input_tokens } })
  }
  assert.equal(estimate(tiered.rows(), defaultPricing).text, '$0.11')
})

test('mixed models keep separate currencies unless an exchange rate is supplied', () => {
  const rows: ModelUsage[] = [base, { ...base, model: sonnet, costUSD: 3, basis: 'list' }]
  assert.equal(estimate(rows, defaultPricing).text, '¥1.00 + $3.00')
  assert.equal(estimate(rows, { currency: 'CNY', overrides: [] }).needsRate, true)
  assert.equal(estimate(rows, { currency: 'CNY', usdToCny: 7, overrides: [] }).text, '¥22.00')
  assert.equal(estimate(rows, { currency: 'USD', overrides: [] }).text, '$3.15')
  const partial = estimate([...rows, { ...base, model: 'unpriced' }], defaultPricing)
  assert.equal(partial.text, '费率未知')
  assert.deepEqual(partial.unknown, ['unpriced'])
})

test('unknown SDK fallback dollars are discarded, known list and organization amounts survive', () => {
  const row = {
    inputTokens: million,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUSD: 49,
  }
  const { snapshot } = new UsageCollector().finish({
    usage: { input_tokens: million },
    modelUsage: {
      [flash]: { ...row, costBasis: 'unknown' },
      mystery: { ...row, costBasis: 'unknown' },
      company: { ...row, costBasis: 'managed' },
      [sonnet]: { ...row, costBasis: 'list' },
    },
  } as unknown as SDKResultSuccess)
  assert.equal(snapshot[0].costUSD, undefined)
  assert.equal(estimate([snapshot[0]], defaultPricing).text, '¥1.00')
  assert.equal(estimate([snapshot[1]], defaultPricing).text, '费率未知')
  assert.equal(estimate([snapshot[2], snapshot[3]], defaultPricing).text, '$98.00')
})

test('final streamed usage is merged by message ID, including interleaved subagent calls', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event))
  const send = (event: unknown) => consume(event as SDKMessage)
  const stream = (event: unknown, parent: string | null = null) =>
    send({ type: 'stream_event', event, parent_tool_use_id: parent })
  const main = {
    id: 'msg1',
    model: sonnet,
    usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 80, cache_creation_input_tokens: 10 },
  }
  const sub = { id: 'msg2', model: 'sub-model', usage: { input_tokens: 50, output_tokens: 1 } }
  stream({ type: 'message_start', message: main })
  stream({ type: 'message_start', message: sub }, 'tool1')
  send({ type: 'assistant', message: { ...main, content: 'answer' } })
  stream({
    type: 'message_delta',
    usage: { input_tokens: null, cache_read_input_tokens: null, output_tokens: 12 },
  })
  stream({ type: 'message_delta', usage: { output_tokens: 17 } }, 'tool1')
  send({ type: 'assistant', message: { ...sub, content: 'partial' }, parent_tool_use_id: 'tool1' })
  stream({ type: 'message_stop' })
  stream({ type: 'message_stop' }, 'tool1')
  send({ type: 'result', subtype: 'success', session_id: 's', usage: { ...main.usage, output_tokens: 12 } })
  const done = events.at(-1)
  assert.ok(done?.type === 'done' && done.usage)
  assert.equal(done.usage.length, 2)
  assert.deepEqual(tokenSum(done.usage), {
    input: 60,
    cacheRead: 80,
    cacheWrite: 10,
    cacheWrite1h: 0,
    output: 29,
  })
})

function completed(sessionId: string, input: number, all: number) {
  const usage = (n: number): ModelUsage => ({
    ...base,
    model: sonnet,
    input: n * million,
    costUSD: n * 3,
    basis: 'list',
  })
  return {
    type: 'done' as const,
    sessionId,
    checkpoint: crypto.randomUUID(),
    turns: 1,
    durationMs: 1,
    inputTokens: input * million,
    outputTokens: 0,
    usage: [usage(input)],
    snapshot: [usage(all)],
  }
}

test('adjacent snapshot deltas capture auxiliary costs, fork and restart exclude unrelated suffixes', () => {
  const one = rememberTurn(completed('session', 1, 1), undefined, undefined, true)
  const child = { ...base, model: 'company', costUSD: 1.25, basis: 'managed' as const }
  const done = completed('session', 2, 3)
  done.snapshot.push(child)
  const two = rememberTurn(done, undefined, one, false)
  assert.equal(estimate(two.billing!.turn, defaultPricing).text, '$7.25')
  assert.equal(estimate(two.billing!.total, defaultPricing).text, '$10.25')
  assert.deepEqual(recalledTurn('session', done.checkpoint, done.usage, one)?.billing, two.billing)
  // The forked CLI inherited all 3 million parent tokens, though we branched at 1 million.
  const fork = rememberTurn(completed('fork', 1, 4), undefined, one, false)
  assert.equal(estimate(fork.billing!.turn, defaultPricing).text, '$3.00')
  assert.equal(estimate(fork.billing!.total, defaultPricing).text, '$6.00')
  const follow = rememberTurn(completed('fork', 2, 6), undefined, fork, false)
  assert.equal(estimate(follow.billing!.total, defaultPricing).text, '$12.00')
  const fresh = rememberTurn(completed('new', 1, 1), undefined, follow, true)
  assert.equal(estimate(fresh.billing!.total, defaultPricing).text, '$3.00')
  const missing = rememberTurn(completed('new', 1, 2), undefined, { ...fresh, snapshot: [] }, false)
  assert.equal(estimate(missing.billing!.total, defaultPricing).text, '$6.00')
})

test('snapshot resets and partial counters fall back to observed calls, and merged totals retain peak data', () => {
  const sample: ModelUsage = { ...base, peak: tokenSum([base]) }
  assert.deepEqual(turnUsage([sample], [base], [{ ...base, input: million * 2 }]), [sample])
  assert.deepEqual(turnUsage([sample], [base], [base]), [sample])
  const current = turnUsage([sample], [{ ...base, input: million * 2 }], [base])
  assert.equal(estimate(mergeUsage([base, ...current]), defaultPricing).text, '¥3.00')
})

test('time estimation is restricted to auxiliary tokens missing a timestamp', () => {
  const usage = turnUsage([base], [{ ...base, input: 2 * million }], [], Date.parse(peak))
  const bill = estimate(usage, defaultPricing)
  assert.equal(bill.approximatePeriod, true)
  assert.equal(bill.text, '¥3.00')
})

test('the same model on different connections keeps independent per-turn and branch prices', () => {
  const row = { ...base, model: 'vendor/shared' }
  const global = {
    model: row.model,
    currency: 'CNY' as const,
    input: 1,
    output: 3,
    cacheRead: 0.2,
    cacheWrite: 2,
  }
  const settings: PricingSettingsValue = {
    currency: 'auto',
    overrides: [
      global,
      { ...global, providerId: 'a', input: 7 },
      { ...global, providerId: 'b', input: 3, currency: 'USD' },
    ],
  }
  const a = { ...row, providerId: 'a' }
  const b = { ...row, providerId: 'b' }
  const aggregate = mergeUsage([a, b, a, row])
  assert.equal(aggregate.length, 3)
  assert.equal(estimate(aggregate, settings).text, '¥15.00 + $3.00')
  assert.equal(estimate([{ ...a, model: 'alias', canonical: row.model }], settings).text, '¥7.00')
  assert.equal(estimate([{ ...row, model: 'vendor/shared[1m]' }], settings).text, '¥1.00')
  const scoped = { ...settings, overrides: settings.overrides.slice(1) }
  assert.equal(estimate([row], scoped).text, '费率未知')
  const mixed = estimate(aggregate, scoped)
  assert.equal(mixed.text, '费率未知')
  assert.equal(mixed.subtotal, '¥14.00 + $3.00')
  const event = {
    type: 'done' as const,
    sessionId: 'scope-test',
    durationMs: 300,
    inputTokens: million,
    outputTokens: 0,
    turns: 1,
    usage: [row],
  }
  const first = rememberTurn({ ...event, checkpoint: 'first' }, undefined, undefined, true, 'a')
  const next = rememberTurn({ ...event, checkpoint: 'next' }, undefined, first, false, 'b')
  assert.equal(estimate(next.billing!.total, settings).text, '¥7.00 + $3.00')
  assert.equal(next.billing!.turn[0].providerId, 'b')
  const legacy = recalledTurn('scope-test', 'history-without-provider', [row])
  assert.equal(legacy?.billing?.turn[0].providerId, undefined)
})
