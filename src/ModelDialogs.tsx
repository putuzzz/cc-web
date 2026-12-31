import { useState, useRef } from 'react'
import { AlertDialog } from 'radix-ui'
import type { ModelRoute, ModelRouteGuard } from './models'

export function DiscardChanges({ action, clear }: { action?: () => void; clear: () => void }) {
  return (
    <AlertDialog.Root
      open={!!action}
      onOpenChange={(v) => {
        if (!v) clear()
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay discard-overlay" />
        <AlertDialog.Content className="dialog model-confirm">
          <AlertDialog.Title>放弃未保存的修改？</AlertDialog.Title>
          <AlertDialog.Description>离开后，这次填写的内容将不会保存。</AlertDialog.Description>
          <div className="model-footer">
            <AlertDialog.Cancel className="secondary">继续编辑</AlertDialog.Cancel>
            <AlertDialog.Action className="primary" onClick={action}>
              放弃修改
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

// Keep changes (including provider edits) pending until the user chooses the destination.
export function useModelRouting(
  project: string | undefined,
  session: string | undefined,
  busy: boolean,
  fresh: () => void | boolean,
  toast: (message: string) => void,
) {
  const accepted = useRef(new Map<string, string>())
  const key = (id: string) => project + ':' + id
  const destination = (provider?: ModelRoute) =>
    provider ? JSON.stringify([provider.id, provider.baseUrl]) : 'local'
  const remember = (id: string, target?: ModelRoute) => accepted.current.set(key(id), destination(target))
  const [pending, setPending] = useState<{
    session?: string
    target?: ModelRoute
    apply: () => void
    history?: string
  }>()
  function needsConsent(id: string, target: ModelRoute | undefined, previous?: string) {
    const known = accepted.current.get(key(id))
    if (known === destination(target) || (!known && !target && (!previous || previous === 'local')))
      return false
    setPending({ session, target, history: id, apply: () => {} })
    return true
  }
  const guard: ModelRouteGuard = (target, apply) => {
    if (!session && !busy) return false
    setPending({ session, target, apply })
    return true
  }
  function confirm(separate: boolean) {
    if (!pending) return
    if (pending.session && session !== pending.session) return toast('对话已变化，请重新选择模型')
    if (separate && (busy || fresh() === false)) return
    if (!separate && session) remember(pending.history ?? session, pending.target)
    pending.apply()
  }
  const dialog = pending && (
    <AlertDialog.Root
      open
      onOpenChange={(v) => {
        if (!v) setPending(undefined)
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay discard-overlay" />
        <AlertDialog.Content className="dialog model-confirm route-confirm">
          <AlertDialog.Title>切换到{pending.target?.name ?? '本地 Claude Code'}？</AlertDialog.Title>
          <AlertDialog.Description>
            {pending.target && <span className="route-address">{pending.target.baseUrl}</span>}
            继续当前对话时，下次发送会把已有上下文一并交给新连接。新对话不会带上这段历史。
            {pending.history && ' 草稿已保留，确认连接后请再次发送。'}
            {busy && ' 当前任务仍使用原连接，结束后可新建对话。'}
          </AlertDialog.Description>
          <div className="model-footer">
            <AlertDialog.Cancel className="secondary">取消</AlertDialog.Cancel>
            <AlertDialog.Action disabled={busy} className="secondary" onClick={() => confirm(true)}>
              在新对话使用
            </AlertDialog.Action>
            <AlertDialog.Action className="primary" onClick={() => confirm(false)}>
              继续当前对话
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
  return { guard, dialog, needsConsent, remember }
}
