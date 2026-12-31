import type { HistoryMessage } from '../shared/claude'

export type Tool = Extract<HistoryMessage['parts'][number], { type: 'tool' }>

// Preserve original part indices. Only link to real top-level parents, so an
// orphan or a malformed cycle can never make a tool disappear.
export function toolTree(parts: HistoryMessage['parts']) {
  const indices = new Map<string, number[]>()
  const children = new Set<string>()
  const tools = new Map<string, Tool>()
  for (const part of parts) {
    if (part.type !== 'tool') continue
    tools.set(part.id, part)
    if (!part.parentId) indices.set(part.id, [])
  }
  parts.forEach((part, i) => {
    if (part.type !== 'tool' || !part.parentId) return
    const group = indices.get(part.parentId)
    if (group && part.id !== part.parentId) {
      group.push(i)
      children.add(part.id)
    }
  })
  return { tools, indices, children }
}

// This is only syntax recognition. The file service still validates every
// requested project path, including symlinks, protected files and size limits.
export function projectPath(root: string, value: string, literal = false) {
  if (!root || !value || /[\u0000-\u001f\\]/.test(value) || value.startsWith('//')) return
  const prefix = root.replace(/\/+$/, '') + '/'
  let path = value.startsWith(prefix) ? value.slice(prefix.length) : value
  let line: number | undefined
  if (!literal) {
    const match = /(?::|#L)([1-9]\d{0,8})(?::\d+|-L?\d+)?$/.exec(path)
    if (match) {
      line = Number(match[1])
      path = path.slice(0, match.index)
    }
    if (
      !line &&
      !path.includes('/') &&
      (/^\d+(?:\.\d+)*$/.test(path) ||
        /^(console|document|Object|Math|window|Array|Date|process|JSON|Promise|String)\./.test(path))
    )
      return
    if (/[?#:]/.test(path) || !/(?:^|\/)[^/]*\.[\w-]+$|\/[^/]+$|^(?:LICENSE|Dockerfile|Makefile)$/i.test(path))
      return
  }
  if (/^[a-z][\w+.-]*:/i.test(path)) return
  path = path.replace(/^(?:\.\/)+/, '')
  if (path.split('/').some((name) => !name || name === '.' || name === '..')) return
  return { path, line }
}

// Count literal, non-overlapping matches, retaining both the line and column
// for multiple edits on the same line. Scan each part of the source just once.
export function replacementPositions(text: string, needle: string) {
  const positions: { start: number; line: number; column: number }[] = []
  if (!needle) return positions
  let line = 1,
    from = 0,
    lineStart = 0
  for (let start = text.indexOf(needle); start !== -1; start = text.indexOf(needle, start + needle.length)) {
    while (from < start) {
      if (text[from++] === '\n') {
        line++
        lineStart = from
      }
    }
    positions.push({ start, line, column: start - lineStart + 1 })
  }
  return positions
}

export function mcpName(name: string) {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? { service: match[1], action: match[2] } : undefined
}

// Keep a prompt and all its responses on the same page.
export function historyWindow(messages: readonly { role: string }[], index: number, limit = 20) {
  const starts = [0]
  for (let i = 1; i < messages.length; i++) if (messages[i].role === 'user') starts.push(i)
  const turn = Math.max(
    0,
    starts.findLastIndex((pos) => pos <= index),
  )
  const latest = Math.max(0, starts.length - limit)
  const first = turn >= latest ? latest : Math.max(0, turn - Math.floor(limit / 3))
  return { start: starts[first], end: starts[first + limit] ?? messages.length }
}

// Only turn unambiguous path references in prose into controls. Leave URLs,
// arithmetic, bare dotted identifiers and fragments of "../" paths alone.
export function fileReferences(text: string) {
  const references: { value: string; start: number }[] = []
  const pattern =
    /(^|[\s（(“"'「，。、：,\u0060\[])([./]?(?:[\w.-]+\/)+[\w.-]+\.[a-zA-Z][\w-]*(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?|[\w.-]+\.[a-zA-Z][\w-]*(?::\d+|#L\d+))(?=$|[\s。，、；！？,.!?;：“”"'）)」\u0060\]])/g
  for (const match of text.matchAll(pattern)) {
    if (match[2].startsWith('..') || match[2].includes('/../')) continue
    references.push({ value: match[2], start: match.index + match[1].length })
  }
  return references
}
