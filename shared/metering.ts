import { deepSeekRate, tokenSum, totalInput, type ModelUsage, type Tokens } from './pricing.ts'
import { deepSeekPeak } from './pricingHours.ts'

// Claude Code can report several content blocks with the same API message id.
// Group the deduplicated calls by actual model. Keep separate rate sources so
// that a change to an organization's price cannot reprice earlier SDK amounts.
export function mergeUsage(rows: ModelUsage[]) {
  const result = new Map<string, ModelUsage>()
  for (const row of rows) {
    const key = JSON.stringify([row.providerId, row.model, row.canonical, row.basis])
    const old = result.get(key)
    if (!old) {
      result.set(key, row)
      continue
    }
    const combined = { ...row, ...tokenSum([old, row]) }
    if (old.costUSD != null && row.costUSD != null) combined.costUSD = old.costUSD + row.costUSD
    if (old.peak || row.peak) combined.peak = tokenSum([old.peak, row.peak].filter((v): v is Tokens => !!v))
    if (old.periodUnknown) combined.periodUnknown = true
    result.set(key, combined)
  }
  return [...result.values()]
}

const counters = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const

// SDK snapshots include subagents and auxiliary calls. They can inherit an
// unrelated suffix on fork, so only difference adjacent, matching snapshots.
// The caller sums the deltas along the selected branch, never the snapshots.
export function turnUsage(
  observed: ModelUsage[],
  snapshot?: ModelUsage[],
  before?: ModelUsage[],
  receivedAt = Date.now(),
) {
  if (!snapshot?.length || !before) return observed
  const differences: ModelUsage[] = []
  for (const row of snapshot) {
    const prev = before.find((m) => m.model === row.model)
    const delta = { ...row }
    if (prev) {
      for (const k of counters) {
        delta[k] -= prev[k]
        if (delta[k] < 0) return observed
      }
      if (delta.costUSD != null) {
        if (prev.costUSD == null || delta.costUSD < prev.costUSD) return observed
        delta.costUSD -= prev.costUSD
      }
    }
    if (!totalInput(delta) && !delta.output && !delta.costUSD) continue
    const sample = observed.find((m) => m.model === row.model)
    if (sample?.peak) delta.peak = sample.peak
    if (sample?.periodUnknown) delta.periodUnknown = true
    const match = sample && counters.every((k) => delta[k] === sample[k])
    if (match && !delta.basis && sample.basis === 'published') {
      delta.basis = sample.basis
      delta.costUSD = sample.costUSD
    }
    // Snapshot-only calls have no individual timestamps. Preserve any
    // measured periods and estimate just the extra usage at receipt time.
    if (!match && (deepSeekRate(row.model, 'CNY') || (row.canonical && deepSeekRate(row.canonical, 'CNY')))) {
      delta.periodUnknown = true
      if (deepSeekPeak(receivedAt)) {
        const peak = tokenSum([delta])
        for (const k of counters) peak[k] -= (sample?.[k] ?? 0) - (sample?.peak?.[k] ?? 0)
        delta.peak = peak
      }
    }
    differences.push(delta)
  }
  // A reset, partial snapshot or model alias mismatch must not erase the
  // real per-turn counters, or charge the entire conversation to this turn.
  for (const sample of observed) {
    const delta = differences.find((d) => d.model === sample.model)
    if (!delta || counters.some((k) => delta[k] < sample[k])) return observed
  }
  return differences.length ? differences : observed
}
