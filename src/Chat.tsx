import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  SelectionToolbarPrimitive,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react'
import { ArrowDown, FileUp, GitFork, TextQuote } from 'lucide-react'
import { Composer } from './Composer'
import { ThreadHistory } from './ThreadHistory'
import { Landscape } from './Landscape'
import { homeGreeting } from './greeting'
import { Approval, ReasoningIndicator } from './Messages'
import { useClaudeRuntime, type ClaudeOptions } from './claudeRuntime'
import { Waiting } from './ui'

// Only Claude-specific UI state lives outside assistant-ui's scopes.
const ClaudeContext = createContext<(ReturnType<typeof useClaudeRuntime> & { options: ClaudeOptions }) | null>(
  null,
)
export function ClaudeProvider({ children, ...options }: ClaudeOptions & { children: ReactNode }) {
  const state = useClaudeRuntime(options)
  return (
    <AssistantRuntimeProvider runtime={state.runtime}>
      <ClaudeContext.Provider value={{ ...state, options }}>{children}</ClaudeContext.Provider>
    </AssistantRuntimeProvider>
  )
}

// Only this small, non-live label ticks. A new activity or approval resets it.
function ActivityTime({ started }: { started: number }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [started])
  return (
    <span className="activity-time" aria-hidden="true" title="当前状态持续时间">
      {seconds >= 60 && Math.floor(seconds / 60) + ' 分 '}
      {seconds % 60} 秒
    </span>
  )
}

function ActivityIndicator({ activity, started }: { activity: string; started: number }) {
  return (
    <span className="streaming">
      <svg
        className="activity-star"
        aria-hidden="true"
        viewBox="-12 -12 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
      >
        <circle r="2.3" fill="currentColor" stroke="none" />
        <path strokeWidth="2.5" d="M0 0V-10 M0 0l8.66 -5 M0 0l8.66 5 M0 0V10 M0 0l-8.66 5 M0 0l-8.66 -5" />
        <path strokeWidth="2.1" d="M0 0l5 -8.66 M0 0H10 M0 0l5 8.66 M0 0l-5 8.66 M0 0H-10 M0 0l-5 -8.66" />
      </svg>
      <span className="activity-label" role="status" aria-atomic="true">
        {activity}
      </span>
      <ActivityTime key={started} started={started} />
    </span>
  )
}

function HomeGreeting({ lastActivity, name }: { lastActivity: number; name?: string }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const refresh = () => setNow(new Date())
    const nextHour = new Date(now)
    nextHour.setHours(now.getHours() + 1, 0, 0, 0)
    const timer = window.setTimeout(refresh, nextHour.getTime() - Date.now())
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [now])
  const { greeting, question, named } = homeGreeting(now, lastActivity, name)
  return (
    <h1 data-named={named || undefined}>
      <span>{greeting}</span>
      <span>{question}</span>
    </h1>
  )
}

export default function Chat({ lastActivity }: { lastActivity: number }) {
  const {
    options,
    runtime,
    permissions,
    runId,
    fork,
    usage,
    compact,
    loading,
    historyError,
    retry,
    activity,
    started,
    interrupted,
    recoverDraft,
    pending,
    runningConfig,
    nextConfig,
  } = useContext(ClaudeContext)!
  const { initial, change } = options
  const showActivity = !!runId && !permissions.length
  const inlineReasoning = useAuiState((s) => {
    const last = s.thread.messages.at(-1)?.parts.at(-1)
    return last?.type === 'reasoning' && last.status.type === 'running'
  })
  const indicator = useMemo(
    () =>
      showActivity && (
        <AuiIf condition={(s) => s.thread.isRunning}>
          <ActivityIndicator activity={activity} started={started} />
        </AuiIf>
      ),
    [showActivity, activity, started],
  )
  const home = useAuiState((s) => s.thread.isEmpty && !s.thread.isLoading) && !initial
  return (
    <ComposerPrimitive.AttachmentDropzone disabled={!!permissions.length} asChild>
      <ThreadPrimitive.Root className={'thread ' + (home ? 'home' : 'conversation')}>
        <div className="drop-target">
          <FileUp />
          松开以添加附件
        </div>
        <ThreadPrimitive.Viewport
          className="viewport"
          autoScroll={!home}
          scrollToBottomOnInitialize={!options.focusPoint}
          scrollToBottomOnThreadSwitch={!options.focusPoint}
        >
          {home ? (
            <section className="welcome">
              <Landscape />
              <HomeGreeting lastActivity={lastActivity} name={options.prefs.greetingName} />
            </section>
          ) : (
            <div className="messages measure">
              <AuiIf condition={(s) => s.thread.isLoading}>
                <Waiting text="正在读取本地会话…" />
              </AuiIf>
              {historyError && (
                <p className="error">
                  {historyError} <button onClick={retry}>重试</button>{' '}
                  <button onClick={options.fresh}>保存草稿并新建对话</button>
                </p>
              )}
              <ReasoningIndicator.Provider value={inlineReasoning ? indicator : null}>
                {!loading && !historyError && <ThreadHistory options={options} permissions={permissions} />}
              </ReasoningIndicator.Provider>
              {!inlineReasoning && indicator}
              {interrupted && (
                <section className="recovery">
                  <strong>本轮未完成 · 请核对工作区</strong>
                  {interrupted.length > 0 ? (
                    <div>
                      已确认写入{' '}
                      {interrupted.map((f) => (
                        <button key={f.path} onClick={() => options.openChange(f.path, f.snapshot)}>
                          {f.path}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span>未收到可确认的写入记录，其他改动可能仍在工作区。</span>
                  )}
                  <div>
                    <button onClick={options.checkChanges}>检查改动</button>
                    {recoverDraft && <button onClick={recoverDraft}>恢复原草稿</button>}
                    <button
                      onClick={() =>
                        options.editor.current?.insert(
                          '请先核对当前工作区和已完成的步骤，从当前状态继续，避免重复执行。',
                        )
                      }
                    >
                      从当前状态继续
                    </button>
                    <button onClick={options.reload}>重新读取记录</button>
                  </div>
                </section>
              )}
            </div>
          )}
        </ThreadPrimitive.Viewport>
        {!home && !permissions.length && (
          <SelectionToolbarPrimitive.Root className="quote-toolbar">
            <SelectionToolbarPrimitive.Quote
              onClick={() => requestAnimationFrame(() => options.editor.current?.focus())}
            >
              <TextQuote size={15} />
              引用
            </SelectionToolbarPrimitive.Quote>
          </SelectionToolbarPrimitive.Root>
        )}
        <div className="measure compose-area">
          {!home && (
            <ThreadPrimitive.ScrollToBottom className="scroll-bottom" title="回到底部">
              <ArrowDown size={16} />
            </ThreadPrimitive.ScrollToBottom>
          )}
          {fork && (
            <div className="fork">
              <GitFork size={15} />
              发送下一条消息后将创建会话分支 · 共用工作区，文件不会回滚
            </div>
          )}
          {runId && !permissions.length && runningConfig !== nextConfig && (
            <details className="run-settings">
              <summary>设置将在下一轮生效</summary>
              <div>本轮使用 {runningConfig}</div>
              <div>下轮使用 {nextConfig}</div>
            </details>
          )}
          {pending && !permissions.length && (
            <div className="queue-note">
              <span title={pending.text}>
                {pending.paused ? '待发已暂停' : '本轮结束后发送'} · {pending.text}
                {pending.attachments > 0 && ' · ' + pending.attachments + ' 个附件'}
                <small>{pending.configuration}</small>
              </span>
              <button onClick={pending.edit}>编辑</button>
              <button onClick={pending.save}>存草稿</button>
              <button onClick={pending.remove}>移除</button>
            </div>
          )}
          {permissions[0] && runId && (
            <Approval
              key={permissions[0].requestId}
              item={permissions[0]}
              count={permissions.length}
              queue={permissions}
              runId={runId}
              stop={() => runtime.thread.cancelRun()}
              onApproved={() => change({ mode: 'default' })}
            />
          )}
          <div hidden={!!permissions.length}>
            {options.models.unavailable && (
              <div className="queue-note">
                当前模型不可用，请在模型管理中选择其他模型。
                <button onClick={() => options.open('models')}>重新选择</button>
              </div>
            )}
            {historyError && (
              <div className="queue-note">
                会话尚未加载，草稿可编辑，暂时不能发送。<button onClick={retry}>重新加载</button>
              </div>
            )}
            <Composer {...options} blocked={!!permissions.length} home={home} usage={usage} compact={compact} />
          </div>
        </div>
      </ThreadPrimitive.Root>
    </ComposerPrimitive.AttachmentDropzone>
  )
}
