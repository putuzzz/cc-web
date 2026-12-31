import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { useAuiState } from '@assistant-ui/react'
import {
  CircleHelp,
  ChevronDown,
  FileCode2,
  Files,
  FoldVertical,
  MoveUpRight,
  SlidersHorizontal,
} from 'lucide-react'
import type { CompactAction } from './claudeRuntime'
import type { ContextUsage } from '../shared/claude'
import { estimate, tokenSum, totalInput, type ModelUsage, type PricingSettingsValue } from '../shared/pricing'
import type { Turn } from './turnData'
import { Menu } from './ui'
import { ModelSources, rateSource } from './useProviders'
import './turn.css'

function elapsed(ms: number) {
  return ms < 1000 ? ms + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒'
}

function Delta({ additions, deletions }: { additions?: number; deletions?: number }) {
  if (additions == null || deletions == null) return null
  return (
    <span className="turn-delta" aria-label={`新增 ${additions} 行，删除 ${deletions} 行`}>
      <span>+{additions.toLocaleString()}</span>
      <span>−{deletions.toLocaleString()}</span>
    </span>
  )
}

function revealDetails({ currentTarget }: { currentTarget: HTMLDetailsElement }) {
  if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' })
}

function ChangeSummary({
  turn,
  openChange,
}: {
  turn: Turn
  openChange: (file: string, snapshot?: string) => void
}) {
  const { changes, totals } = turn
  if (!totals) return null
  const label = (
    <>
      <Files size={15} />
      <span>已修改 {totals.count} 个文件</span>
      <Delta {...totals} />
    </>
  )
  if (!changes?.length)
    return (
      <div className="turn-changes turn-change-label">
        {label}
        <small>仅保留统计</small>
      </div>
    )
  return (
    <details className="turn-changes" onToggle={revealDetails}>
      <summary className="turn-change-label">
        {label}
        <ChevronDown size={14} />
      </summary>
      <div className="changed-files">
        {changes.map((file) => (
          <button
            key={file.path}
            type="button"
            title={(file.snapshot ? '查看本轮修改 · ' : '查看当前工作区 · ') + file.path}
            onClick={() => openChange(file.path, file.snapshot)}
          >
            <FileCode2 size={15} />
            <span dir="auto" className="turn-path">
              {file.path}
            </span>
            <small>{file.snapshot ? '本轮修改' : '当前工作区'}</small>
            <Delta {...file} />
            <MoveUpRight size={14} />
          </button>
        ))}
      </div>
    </details>
  )
}

type RateProps = {
  pricing: PricingSettingsValue
  editPricing: (model: string, returnTo?: string, providerId?: string) => void
}
function priced(price: ReturnType<typeof estimate>) {
  return price.subtotal ? '已知小计 ' + price.subtotal : price.text
}

function ModelCharges({ rows, pricing, editPricing }: RateProps & { rows: ModelUsage[] }) {
  const providers = useContext(ModelSources)
  return (
    <ul className="usage-models">
      {rows.map((row, i) => {
        const item = estimate([row], pricing)
        return (
          <li key={i}>
            <div>
              <strong>{row.model}</strong>
              <b>{item.text}</b>
            </div>
            <div>
              <span>
                {row.providerId ? rateSource(providers, row.providerId) : '历史连接未知'} ·{' '}
                {item.sources.join(' · ') || '缺少报价'}
              </span>
              <button type="button" onClick={() => editPricing(row.model, undefined, row.providerId)}>
                {item.unknown.length ? '补充费率' : '查看费率'}
              </button>
            </div>
            <div className="usage-line">
              <span>普通输入 {row.input.toLocaleString()}</span>
              <span>缓存命中 {row.cacheRead.toLocaleString()}</span>
              <span>缓存写入 {row.cacheWrite.toLocaleString()}</span>
              {!!row.cacheWrite1h && <span>其中 1 小时 {row.cacheWrite1h.toLocaleString()}</span>}
              <span>输出 {row.output.toLocaleString()}</span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function UsageDetails({ turn, pricing, editPricing }: RateProps & { turn: Turn }) {
  const providers = useContext(ModelSources)
  const [showRatio, explainRatio] = useState(false)
  const [showTimes, explainTimes] = useState(false)
  const billing = turn.billing
  const current = estimate(billing?.turn ?? [], pricing)
  const total = estimate(billing?.total ?? [], pricing)
  const counts = billing ? tokenSum(billing.turn) : undefined
  const input = counts && totalInput(counts)
  const ratio = counts && input ? counts.cacheRead / input : undefined
  const first = billing?.turn[0]
  const unknown = billing?.turn.find((row) => estimate([row], pricing).unknown.length)
  const selected = unknown ?? first
  const notes = [
    ...current.sources,
    (total.converted || current.converted) && '1 USD ≈ ' + pricing.usdToCny + ' CNY',
    (total.needsRate || current.needsRate) && '未设置汇率，按原币显示',
    total.approximatePeriod && '部分调用缺少时间，按接收时段估算',
    total.unknown.length ? '部分模型缺少费率，未计入估价' : '费用为估算值',
  ].filter(Boolean)
  const tokens = turn.inputTokens + turn.outputTokens
  return (
    <section className="turn-breakdown" aria-label="用量与费用明细">
      {billing && (
        <>
          <dl className="usage-highlights">
            <div>
              <dt>本轮费用</dt>
              <dd>{priced(current)}</dd>
            </div>
            <div>
              <dt>累计费用 · 当前分支</dt>
              <dd>{priced(total)}</dd>
            </div>
            <div className="usage-hit">
              <dt>
                <button type="button" aria-expanded={showRatio} onClick={() => explainRatio(!showRatio)}>
                  缓存命中率 <CircleHelp size={13} />
                </button>
              </dt>
              <dd>
                {ratio == null
                  ? '—'
                  : (ratio * 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'}
                {ratio != null && <progress value={ratio} max={1} aria-label="缓存命中率" />}
              </dd>
            </div>
          </dl>
          {showRatio && (
            <p className="usage-note">
              {input && counts
                ? '缓存命中量 ' +
                  counts.cacheRead.toLocaleString() +
                  ' ÷ 总输入量 ' +
                  input.toLocaleString() +
                  '（普通输入、缓存命中和写入之和）'
                : '本轮没有输入，无法计算缓存命中率。'}
            </p>
          )}
        </>
      )}
      <dl className="usage-counts">
        <div>
          <dt>{counts ? '普通输入' : '总输入'}</dt>
          <dd>{(counts?.input ?? turn.inputTokens).toLocaleString()}</dd>
        </div>
        {counts && (
          <>
            <div>
              <dt>缓存命中</dt>
              <dd>{counts.cacheRead.toLocaleString()}</dd>
            </div>
            <div>
              <dt>缓存写入</dt>
              <dd>{counts.cacheWrite.toLocaleString()}</dd>
              {!!counts.cacheWrite1h && <small>含 1 小时 {counts.cacheWrite1h.toLocaleString()}</small>}
            </div>
          </>
        )}
        <div>
          <dt>输出</dt>
          <dd>{turn.outputTokens.toLocaleString()}</dd>
        </div>
      </dl>
      <dl className="usage-time">
        {turn.timing && (
          <>
            <div>
              <dt>会话准备</dt>
              <dd>{elapsed(turn.timing.setupMs)}</dd>
            </div>
            <div>
              <dt>就绪后等待</dt>
              <dd>{elapsed(turn.timing.waitMs)}</dd>
            </div>
            <div>
              <dt>
                <button type="button" aria-expanded={showTimes} onClick={() => explainTimes(!showTimes)}>
                  首个事件 <CircleHelp size={13} />
                </button>
              </dt>
              <dd>{elapsed(turn.timing.setupMs + turn.timing.waitMs)}</dd>
            </div>
            {turn.timing.textMs != null && (
              <div>
                <dt>首段正文</dt>
                <dd>{elapsed(turn.timing.textMs)}</dd>
              </div>
            )}
          </>
        )}
        {turn.turns != null && (
          <div>
            <dt>调用轮数</dt>
            <dd>{turn.turns.toLocaleString()}</dd>
          </div>
        )}
        <div>
          <dt>总用量</dt>
          <dd>{tokens.toLocaleString()} tokens</dd>
        </div>
      </dl>
      {showTimes && (
        <p className="usage-note">
          会话准备从发送计至 Claude Code
          就绪。首个事件用时为准备与就绪后等待之和，包括思考、正文、工具调用或审批。首段正文从发送计至首次收到文字。
        </p>
      )}
      {billing && billing.turn.length > 1 && (
        <ModelCharges rows={billing.turn} pricing={pricing} editPricing={editPricing} />
      )}
      {billing && billing.total.length > 1 && (
        <details className="branch-costs" onToggle={revealDetails}>
          <summary>
            当前分支累计明细 <ChevronDown size={13} />
          </summary>
          <ModelCharges rows={billing.total} pricing={pricing} editPricing={editPricing} />
        </details>
      )}
      <div className="usage-source">
        <span>
          {billing ? (
            <>
              {first && billing.turn.length === 1 && (
                <span className="usage-model">
                  {first.providerId ? rateSource(providers, first.providerId) : '历史连接未知'} · {first.model}
                </span>
              )}
              {notes.join(' · ')}
            </>
          ) : (
            '此记录缺少分模型用量，无法核算费用'
          )}
        </span>
        {selected && (
          <button type="button" onClick={() => editPricing(selected.model, undefined, selected.providerId)}>
            <SlidersHorizontal size={13} />
            模型费率
          </button>
        )}
      </div>
    </section>
  )
}

export function TurnSummary({
  showStats,
  openChange,
  pricing,
  editPricing,
}: RateProps & {
  showStats: boolean
  openChange: (file: string, snapshot?: string) => void
}) {
  const turn = useAuiState((s) => s.message.metadata.custom.turn as Turn | undefined)
  const details = useRef<HTMLDetailsElement>(null)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    if (expanded) details.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  if (!turn || (!showStats && !turn.totals)) return null
  const tokens = turn.inputTokens + turn.outputTokens
  if (turn.compacted && !tokens) return null
  const price = showStats && turn.billing ? estimate(turn.billing.turn, pricing) : undefined
  return (
    <div className="turn-summary">
      <ChangeSummary turn={turn} openChange={openChange} />
      {showStats && (
        <details
          ref={details}
          className="turn-stats"
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary className="stats">
            <span>
              {turn.durationMs != null && (turn.durationMs / 1000).toFixed(1) + ' 秒 · '}
              <span className="usage-full">{tokens.toLocaleString()} tokens</span>
              <span className="usage-short">
                {tokens >= 1000
                  ? tokens >= 1e6
                    ? (tokens / 1e6).toFixed(1) + 'M'
                    : (tokens / 1e3).toFixed(1) + 'k'
                  : tokens}{' '}
                tokens
              </span>
              {price && (
                <span className="usage-inline" title="本轮预估费用">
                  {' '}
                  · {priced(price)}
                </span>
              )}
            </span>
            <ChevronDown size={13} />
          </summary>
          {expanded && <UsageDetails turn={turn} pricing={pricing} editPricing={editPricing} />}
        </details>
      )}
    </div>
  )
}

export function ContextRing({ usage, compact }: { usage?: ContextUsage; compact: CompactAction }) {
  const fraction = usage && usage.limit > 0 ? Math.min(1, Math.max(0, usage.used / usage.limit)) : undefined
  const percent =
    fraction == null
      ? ''
      : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format(fraction)
  const level = fraction == null ? 'unknown' : fraction >= 0.9 ? 'high' : fraction >= 0.75 ? 'medium' : 'normal'
  const title = percent ? '上下文已使用 ' + percent : '暂无上下文用量'
  return (
    <Menu
      side="top"
      align="center"
      label="上下文用量"
      className="turn-context-popover"
      button={
        <button
          type="button"
          className="context-ring icon-btn"
          data-level={level}
          aria-label="上下文用量"
          title={title}
        >
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
            <circle
              cx="10"
              cy="10"
              r="7"
              stroke="var(--edge)"
              strokeWidth="2.6"
              strokeDasharray={fraction == null ? '2 1.15' : undefined}
            />
            {fraction != null && (
              <circle
                cx="10"
                cy="10"
                r="7"
                stroke="currentColor"
                strokeWidth="2.6"
                pathLength="1"
                strokeDasharray={fraction + ' 1'}
                transform="rotate(-90 10 10)"
              />
            )}
          </svg>
        </button>
      }
    >
      {(close) => (
        <>
          <div className="context-title">
            上下文用量<strong>{percent}</strong>
          </div>
          {usage && fraction != null ? (
            <>
              <progress value={fraction} max="1" aria-label={title} />
              <div className="context-tokens">
                {usage.used.toLocaleString()} / {usage.limit.toLocaleString()} tokens
              </div>
            </>
          ) : (
            <small>暂无用量统计，等待 Claude Code 返回数据。</small>
          )}
          <div className="context-compact">
            <button
              type="button"
              disabled={!!compact.disabledReason}
              onClick={() => {
                close()
                compact.run()
              }}
            >
              <FoldVertical size={16} />
              {compact.running ? '正在压缩上下文…' : '压缩上下文'}
              <code aria-hidden="true">/compact</code>
            </button>
            <small>{compact.disabledReason || '将较早的对话整理成摘要，部分细节可能省略。'}</small>
          </div>
        </>
      )}
    </Menu>
  )
}
