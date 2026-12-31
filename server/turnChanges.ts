import { relative, resolve, sep } from 'node:path'
import { formatPatch, structuredPatch } from 'diff'
import type { FileChange, ToolInput } from '../shared/claude'
import { rememberTurnPatch, validPath } from './files.ts'

type Counts = { additions: number; deletions: number }
type State = {
  before?: string
  after?: string
  created: boolean
  deleted: boolean
  counts?: Counts
  summary?: FileChange
}
const maxText = 256 * 1024
const size = (s?: State) => (s?.before?.length ?? 0) + (s?.after?.length ?? 0)

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown) {
  return typeof value === 'string' && value.length <= maxText ? value : undefined
}

// The CLI's structured patches describe this operation. Its optional gitDiff
// may also include the user's own uncommitted work, so do not use gitDiff here.
function hunkCounts(hunks: unknown) {
  if (!Array.isArray(hunks) || !hunks.length) return
  let additions = 0,
    deletions = 0
  for (const hunk of hunks) {
    if (!record(hunk) || !Array.isArray(hunk.lines)) return
    for (const line of hunk.lines) {
      if (typeof line !== 'string') return
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
  }
  return { additions, deletions }
}

function editedText(before: string | undefined, output: Record<string, unknown>) {
  const from = text(output.oldString),
    to = text(output.newString)
  if (!before || !from || to === undefined || !before.includes(from)) return
  if (!output.replaceAll && before.indexOf(from) !== before.lastIndexOf(from)) return
  // Return a literal replacement even when code contains $&, $1 etc.
  if (!output.replaceAll) return text(before.replace(from, () => to))
  if (to.length > from.length && (before.length / from.length) * to.length > maxText) return
  return before.replaceAll(from, () => to)
}

function countLines(value: string) {
  let count = value && !value.endsWith('\n') ? 1 : 0
  for (let i = 0; i < value.length; i++) if (value[i] === '\n') count++
  return count
}

// A new file needs no diff search. Keep even a long creation available as a
// bounded preview, without relaxing the edit-distance bound on rewrites.
function creation(path: string, content: string, additions: number) {
  if (!additions) return '新建空文件'
  const lines = '+' + content.replace(/\n$/, '').replaceAll('\n', '\n+')
  const ending = content.endsWith('\n') ? '\n' : '\n\\ No newline at end of file\n'
  return '--- /dev/null\n+++ ' + path + '\n@@ -0,0 +1,' + additions + ' @@\n' + lines + ending
}

// Record only successful, identified file operations reported by this query.
// This never walks the project, reads file contents, or compares against HEAD.
export class TurnChanges {
  private pending = new Map<string, { name: string; path: unknown }>()
  private files = new Map<string, State>()
  private budget = 4 * 1024 * 1024

  constructor(private readonly cwd: string) {}

  tool(id: string, name: string, input: ToolInput) {
    if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'].includes(name))
      this.pending.set(id, { name, path: input.file_path ?? input.notebook_path })
  }

  result(id: string, failed: boolean | undefined, value: unknown) {
    const tool = this.pending.get(id)
    this.pending.delete(id)
    if (!tool || failed) return
    const output = record(value) ? value : {}
    if (output.staged || output.error || output.interrupted) return
    if (tool.name === 'Bash' || tool.name === 'PowerShell') {
      const diff = output.bashEditDiff
      if (!record(diff)) return
      const seen = new Set<string>()
      if (Array.isArray(diff.files))
        for (const file of diff.files) {
          if (!record(file) || typeof file.filePath !== 'string') continue
          seen.add(file.filePath)
          this.add(file.filePath, {
            created: file.created === true,
            deleted: file.deleted === true,
            counts: hunkCounts(file.hunks),
          })
        }
      // The CLI can return more paths than inline patch excerpts.
      if (Array.isArray(diff.changedFiles))
        for (const path of diff.changedFiles)
          if (!seen.has(path)) this.add(path, { created: false, deleted: false })
      return
    }
    const created = output.type === 'create'
    const before = created ? '' : text(output.originalFile ?? output.original_file)
    const after =
      tool.name === 'Edit' ? editedText(before, output) : text(output.content ?? output.updated_file)
    this.add(output.filePath ?? output.notebook_path ?? tool.path, {
      before,
      after,
      created,
      deleted: false,
      counts: hunkCounts(output.structuredPatch),
    })
  }

  private add(file: unknown, state: State) {
    if (typeof file !== 'string') return
    const path = relative(this.cwd, resolve(this.cwd, file)).split(sep).join('/')
    if (!validPath(path)) return
    const previous = this.files.get(path)
    if (previous) {
      this.budget += size(previous)
      // Retain the original baseline, never sum successive rewrites of a line.
      if (previous.created && state.deleted) {
        this.files.delete(path)
        return
      }
      state.created = previous.created
      // Concurrent edits between tool calls make a net diff ambiguous. Do
      // not attribute external work to Claude.
      state.before =
        previous.after !== undefined && previous.after === state.before ? previous.before : undefined
      state.counts = undefined
    }
    if (size(state) > this.budget) state.before = state.after = undefined
    this.budget -= size(state)
    this.files.set(path, state)
  }

  summary(): FileChange[] {
    const changes: FileChange[] = []
    const deadline = Date.now() + 100
    for (const [path, state] of this.files) {
      const { before, after, created, counts } = state
      if (before !== undefined && before === after && !created) continue
      if (!state.summary) {
        let totals = counts
        let snapshot: string | undefined
        if (before !== undefined && after !== undefined) {
          if (created) {
            totals = { additions: countLines(after), deletions: 0 }
            if (Date.now() < deadline)
              snapshot = rememberTurnPatch(this.cwd, path, creation(path, after, totals.additions))
          } else if (Date.now() < deadline) {
            const patch = structuredPatch(path, path, before, after, undefined, undefined, {
              timeout: 20,
              maxEditLength: 1500,
              context: 3,
            })
            if (patch?.hunks.length) {
              totals ??= hunkCounts(patch.hunks)
              snapshot = rememberTurnPatch(this.cwd, path, formatPatch(patch))
            }
          }
        }
        state.summary = { path, ...totals, ...(snapshot && { snapshot }) }
      }
      changes.push(state.summary)
    }
    return changes
  }
}
