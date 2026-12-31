import { useSyncExternalStore } from 'react'
import type { Attachment, QuoteInfo, ThreadComposerRuntime } from '@assistant-ui/react'
import type { Project } from '../shared/workspace'

export type Draft = {
  text: string
  attachments: readonly Attachment[]
  quote?: QuoteInfo
}
export type SavedDraft = Draft & {
  project: Project
  session?: string
  fork: boolean
  title: string
  agent?: string
}
const subscribers = new Set<() => void>()
let serial = 0
function notify() {
  serial++
  for (const listener of subscribers) listener()
}
function subscribe(callback: () => void) {
  subscribers.add(callback)
  return () => {
    subscribers.delete(callback)
  }
}
class Drafts extends Map<string, SavedDraft> {
  override set(key: string, draft: SavedDraft) {
    super.set(key, draft)
    notify()
    return this
  }
  override delete(key: string) {
    const deleted = super.delete(key)
    if (deleted) notify()
    return deleted
  }
}
export const drafts = new Drafts()
export function useDraftShelf() {
  useSyncExternalStore(subscribe, () => serial)
}
export function hasDraft(draft: Draft) {
  return !!(draft.text || draft.attachments.length || draft.quote)
}
export function extractDraft({ text, attachments, quote }: Draft): Draft {
  return { text, attachments, quote }
}
export function restoreDraft(composer: ThreadComposerRuntime, draft: Draft, toast: (s: string) => void) {
  composer.setText(draft.text)
  composer.setQuote(draft.quote)
  for (const item of draft.attachments) {
    const source = item.content
      ? { name: item.name, contentType: item.contentType, content: item.content, type: item.type }
      : item.file
    if (source) void composer.addAttachment(source).catch(() => toast('请重新添加 ' + item.name))
    else toast('请重新添加 ' + item.name)
  }
}
