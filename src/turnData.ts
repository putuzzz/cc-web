import type { FileChange, RunEvent } from '../shared/claude'
import { mergeUsage, turnUsage } from '../shared/metering'
import { tokenSum, totalInput, type Billing, type ModelUsage } from '../shared/pricing'

type Completed = Extract<RunEvent, { type: 'done' }>
export type Turn = Omit<Completed, 'durationMs' | 'turns' | 'usage'> & {
  durationMs?: number
  turns?: number
  billing?: Billing
  totals?: { count: number; additions?: number; deletions?: number }
  timing?: { setupMs: number; waitMs: number; textMs?: number }
}

function summarize(changes?: FileChange[]): Turn['totals'] {
  if (!changes?.length) return undefined
  let additions = 0,
    deletions = 0
  for (const change of changes) {
    if (change.additions == null || change.deletions == null) return { count: changes.length }
    additions += change.additions
    deletions += change.deletions
  }
  return { count: changes.length, additions, deletions }
}

// History lacks the live SDK cost snapshots and timings. Keep numeric
// summaries and model ids in this tab, never files, prompts or tool output.
const cacheKey = 'ccdesk.turns.v1'
const turns = new Map<string, Turn>()
try {
  const saved: Turn[] = JSON.parse(sessionStorage.getItem(cacheKey) ?? '[]')
  for (const turn of saved)
    if (turn?.checkpoint && turn.type === 'done') turns.set(turn.sessionId + ':' + turn.checkpoint, turn)
} catch {
  /* Storage is optional. */
}

function withUsage(turn: Turn, usage: ModelUsage[], previous?: Turn): Turn {
  if (!usage.length) return turn
  const counts = tokenSum(usage)
  return {
    ...turn,
    inputTokens: totalInput(counts),
    outputTokens: counts.output,
    billing: { turn: usage, total: mergeUsage([...(previous?.billing?.total ?? []), ...usage]) },
  }
}

export function rememberTurn(
  done: Completed,
  timing: Turn['timing'],
  previous: Turn | undefined,
  fresh: boolean,
  providerId = 'local',
): Turn {
  const { usage = [], ...details } = done
  // A new connection can restart the SDK counter even when the model ID is unchanged.
  const sameSource = previous?.billing?.turn.some((row) => row.providerId === providerId)
  const prior = sameSource && previous?.sessionId === done.sessionId ? previous.snapshot : undefined
  const before = fresh ? [] : prior?.length ? prior : undefined
  const turn = withUsage(
    { ...details, timing, totals: summarize(done.changes) },
    turnUsage(usage, done.snapshot, before).map((row) => ({ ...row, providerId })),
    fresh ? undefined : previous,
  )
  if (turn.checkpoint && turn.sessionId) {
    turns.set(turn.sessionId + ':' + turn.checkpoint, turn)
    while (turns.size > 100) turns.delete(turns.keys().next().value!)
    try {
      sessionStorage.setItem(
        cacheKey,
        JSON.stringify([...turns.values()].map(({ changes: _paths, ...numbers }) => numbers)),
      )
    } catch {
      /* In-memory history still works in private browsing. */
    }
  }
  return turn
}

export function recalledTurn(sessionId: string, checkpoint: string, usage?: ModelUsage[], previous?: Turn) {
  const saved = turns.get(sessionId + ':' + checkpoint)
  if (saved?.billing || !usage?.length) return saved
  return withUsage(
    saved ?? { type: 'done', sessionId, checkpoint, inputTokens: 0, outputTokens: 0 },
    usage,
    previous,
  )
}
