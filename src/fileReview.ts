import type { FileDiff } from '../shared/files'

type Section = FileDiff['sections'][number]
export type Source = Section['kind'] | 'file'
export const sourceNames: Record<Source, string> = {
  file: '当前文件',
  staged: '已暂存',
  unstaged: '未暂存',
  untracked: '未跟踪',
  turn: '本轮快照',
}

export type Line = {
  key: string
  text: string
  kind: '+' | '-' | ' ' | '@' | '='
  before?: number
  after?: number
}

export type Block = {
  source: Source
  truncated: boolean
  lines: Line[]
}

export function textBlock(text: string): Block {
  return {
    source: 'file',
    truncated: false,
    lines: text
      .replace(/\n$/, '')
      .split('\n')
      .map((text, i) => ({
        text,
        kind: ' ',
        key: 'file-' + (i + 1),
        after: i + 1,
      })),
  }
}

// Parse only unified patches. Unknown headers, conflicts and binary notices
// remain readable but cannot be cited as lines in the underlying file.
export function parseSection({ kind: source, text, truncated }: Section, ignoreSpace = false): Block {
  const raw = text.replace(/\n$/, '').split('\n')
  const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/
  const first = source === 'untracked' ? 0 : raw.findIndex((line) => hunk.test(line))
  const lines: Line[] = []
  let before = 1,
    after = 1
  for (let i = Math.max(0, first); i < raw.length; i++) {
    const value = raw[i]
    const key = source + '-' + i
    const header = value.match(hunk)
    const kind = value[0]
    if (header) {
      before = Number(header[1])
      after = Number(header[2])
      lines.push({ key, kind: '@', text: value })
    } else if (first !== -1 && (kind === '+' || kind === '-' || kind === ' ')) {
      lines.push({
        key,
        kind,
        text: value.slice(1),
        before: kind !== '+' ? before++ : undefined,
        after: kind !== '-' ? after++ : undefined,
      })
    } else {
      lines.push({ key, kind: '=', text: value })
    }
  }
  if (!ignoreSpace) return { source, lines, truncated }
  const normalized: Line[] = []
  const added: Line[] = []
  const flush = () => {
    normalized.push(...added)
    added.length = 0
  }
  for (const [left, right] of pairLines(lines)) {
    if (left && left === right) {
      flush()
      normalized.push(left)
      continue
    }
    const a = left?.text.replace(/\s/g, '')
    const b = right?.text.replace(/\s/g, '')
    if (left?.kind === '-' && right?.kind === '+' && a === b) {
      flush()
      normalized.push({ ...right, kind: ' ', before: left.before })
    } else {
      if (left && a) normalized.push(left)
      if (right && b) added.push(right)
    }
  }
  flush()
  return { source, lines: normalized, truncated }
}

// Context and hunk lines are shared; adjacent removal/insertion runs are paired.
export function pairLines(lines: Line[]) {
  const rows: [Line | undefined, Line | undefined][] = []
  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    if (line.kind !== '-' && line.kind !== '+') {
      rows.push([line, line])
      i++
      continue
    }
    const start = i
    while (lines[i]?.kind === '-') i++
    const mid = i
    while (lines[i]?.kind === '+') i++
    for (let j = 0; j < Math.max(mid - start, i - mid); j++)
      rows.push([start + j < mid ? lines[start + j] : undefined, mid + j < i ? lines[mid + j] : undefined])
  }
  return rows
}

export type Citation = {
  path: string
  revision?: string
  location: string
  excerpt: string
  comment: string
}

export function cite(
  path: string,
  revision: string | undefined,
  source: Source,
  range: Line[],
  lane?: 'old' | 'new',
): Citation | undefined {
  const lines = range.filter((line) =>
    lane === 'old' ? line.before : lane === 'new' ? line.after : line.before || line.after,
  )
  if (!lines.length) return
  const old = lines.every((line) => !line.after) || lane === 'old'
  const mixed = !old && lines.some((line) => !line.after)
  const locationFor = (side: 'before' | 'after') => {
    const points = lines.flatMap((line) => (line[side] ? [line[side]] : []))
    const ranges: string[] = []
    for (let i = 0; i < points.length; i++) {
      const start = points[i]
      while (points[i + 1] === points[i] + 1) i++
      ranges.push('L' + start + (start === points[i] ? '' : '–' + points[i]))
    }
    return ranges.join(', ')
  }
  const location =
    sourceNames[source] +
    ' · ' +
    (mixed
      ? '原 ' + locationFor('before') + ' / 新 ' + locationFor('after')
      : old
        ? '原 ' + locationFor('before')
        : locationFor('after'))
  let previous: number | undefined
  const excerpt = lines
    .map((line) => {
      const current = old ? line.before : line.after
      const gap = previous && current && current > previous + 1
      if (current) previous = current
      return (gap ? '…\n' : '') + (mixed ? line.kind : '') + line.text
    })
    .join('\n')
  return {
    path,
    revision,
    location,
    excerpt: excerpt.length > 8000 ? excerpt.slice(0, 8000) + '\n…（片段已截断）' : excerpt,
    comment: '',
  }
}

export function reviewText(items: Citation[]) {
  return (
    items
      .map(({ path, location, excerpt, comment }) => {
        const fence = '`'.repeat(Math.max(3, ...Array.from(excerpt.matchAll(/`+/g), (m) => m[0].length + 1)))
        return [path + '（' + location + '）', fence, excerpt, fence, comment.trim()].filter(Boolean).join('\n')
      })
      .join('\n\n') + '\n'
  )
}
