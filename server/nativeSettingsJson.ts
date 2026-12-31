import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  getNodeValue,
  modify,
  parseTree,
  SyntaxKind,
  type Edit,
  type Node,
  type ParseError,
} from 'jsonc-parser'
import { z } from 'zod'
import type { ClaudePreferences, Mode } from '../shared/claude'
import { claudePreferencesSchema } from './claudePreferences.ts'

export type NativeFields = Omit<ClaudePreferences, 'maxTurns' | 'maxBudgetUsd' | 'instructions'> & {
  mode?: Mode
  agent?: string
}
type Key = keyof NativeFields
type Patch = { [K in Key]?: NativeFields[K] | null }
const schema = claudePreferencesSchema.shape
export const fields = {
  language: schema.language,
  outputStyle: schema.outputStyle,
  autoCompactEnabled: schema.autoCompactEnabled,
  autoCompactWindow: schema.autoCompactWindow,
  autoMemoryEnabled: schema.autoMemoryEnabled,
  includeGitInstructions: schema.includeGitInstructions,
  agent: z
    .string()
    .max(512)
    .regex(/^[^\p{Cc}]+$/u)
    .trim()
    .regex(/^[^-]/),
  mode: z.enum(['default', 'plan', 'acceptEdits', 'auto', 'dontAsk']),
  disallowedTools: schema.disallowedTools,
  hideCommitAttribution: schema.hideCommitAttribution,
  hidePrAttribution: schema.hidePrAttribution,
} satisfies Record<Key, z.ZodType>
const paths: Partial<Record<Key, string[]>> = {
  mode: ['permissions', 'defaultMode'],
  disallowedTools: ['permissions', 'deny'],
  hideCommitAttribution: ['attribution', 'commit'],
  hidePrAttribution: ['attribution', 'pr'],
}
const tools = new Set<string>(schema.disallowedTools.unwrap().element.options)
const invalid = (message = 'Claude Code 配置文件格式有误，请修复后再试。') =>
  Object.assign(new Error(message), { status: 422 })

export function tree(text: string): Node {
  const errors: ParseError[] = []
  let root: Node | undefined
  try {
    root = parseTree(text, errors, { allowTrailingComma: true })
  } catch {
    throw invalid()
  }
  if (!root || errors.length || root.type !== 'object') throw invalid()
  // A duplicate property would make the first AST match differ from the
  // effective value used by JSON.parse. Never edit an ambiguous document.
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'object') {
      const names = node.children!.map((n) => n.children![0].value)
      if (new Set(names).size !== names.length) throw invalid('Claude Code 配置有重复的键，请修复后再试。')
    }
    for (const child of node.children ?? []) stack.push(child)
  }
  return root
}

function inspect(text: string) {
  const source = text ? text.replace(/^\uFEFF/, '') : '{\n}\n'
  const root = tree(source)
  const settings: NativeFields = {}
  const locked: Key[] = []
  for (const key of Object.keys(fields) as Key[]) {
    const path = paths[key] ?? [key]
    const parent = findNodeAtLocation(root, path.slice(0, -1))
    if (parent && parent.type !== 'object') {
      locked.push(key)
      continue
    }
    const node = findNodeAtLocation(root, path)
    if (!node) continue
    const value: unknown = getNodeValue(node)
    if (path[0] === 'attribution') {
      if (value === '') Object.assign(settings, { [key]: true })
      else locked.push(key)
    } else if (key === 'disallowedTools') {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) locked.push(key)
      else {
        const managed = [...new Set(value.filter((v) => tools.has(v)))]
        if (managed.length) settings.disallowedTools = managed
      }
    } else {
      const field = fields[key].safeParse(value)
      if (field.success) Object.assign(settings, { [key]: field.data })
      else locked.push(key)
    }
  }
  return { settings, locked, source }
}

export function readSettings(text: string): NativeFields {
  return inspect(text).settings
}

export function protectedFields(text: string): Key[] {
  return inspect(text).locked
}

// jsonc-parser's default deletion can also delete an adjacent comment. Remove
// just the selected tokens and their separators, leaving all trivia intact.
function remove(text: string, parent: Node, items: Node[]) {
  const removed = new Set(items)
  const siblings = parent.children!
  const last = siblings.findLast((item) => !removed.has(item))
  const scanner = createScanner(text, true)
  const edits: Edit[] = []
  for (const item of siblings) {
    if (!removed.has(item) && (last !== item || item === siblings.at(-1))) continue
    const start = edits.length
    const end = item.offset + item.length
    scanner.setPosition(removed.has(item) ? item.offset : end)
    while (scanner.scan() !== SyntaxKind.EOF) {
      const offset = scanner.getTokenOffset()
      if (offset >= end && scanner.getToken() !== SyntaxKind.CommaToken) break
      edits.push({ offset, length: scanner.getTokenLength(), content: '' })
      if (offset >= end) break
    }
    // Avoid leaving blank lines when a whole setting on its own line is removed.
    // If there are comments around or among these tokens, preserve them in place.
    if (!removed.has(item)) continue
    const line = text.lastIndexOf('\n', item.offset) + 1
    const final = edits.at(-1)!
    const until = final.offset + final.length
    const eol = /^[ \t]*\r?\n/.exec(text.slice(until))?.[0]
    if (eol && !text.slice(line, item.offset).trim() && !text.slice(item.offset, until).includes('/')) {
      edits.splice(start, edits.length - start, {
        offset: line,
        length: until + eol.length - line,
        content: '',
      })
    }
  }
  return applyEdits(text, edits)
}

function formatting(text: string) {
  if (!text.trimEnd().includes('\n')) return undefined
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  '
  return {
    insertSpaces: !indent.includes('\t'),
    tabSize: indent.length,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
  }
}

export function edit(text: string, path: string[], value: unknown) {
  const existing = findNodeAtLocation(tree(text), path)
  if (value === undefined) {
    if (!existing) return text
    const property = existing.parent!
    return remove(text, property.parent!, [property])
  }
  if (existing && getNodeValue(existing) === value) return text
  return applyEdits(
    text,
    modify(text, path, value, {
      getInsertionIndex: () => 0,
      formattingOptions: existing ? undefined : formatting(text),
    }),
  )
}

function deny(text: string, requested: NativeFields['disallowedTools']) {
  const path = paths.disallowedTools!
  const node = findNodeAtLocation(tree(text), path)
  const additions = new Set(requested)
  if (!node) return additions.size ? edit(text, path, [...additions]) : text
  const desired = new Set(additions)
  const obsolete = node.children!.filter((rule) => {
    additions.delete(rule.value)
    return tools.has(rule.value) && !desired.has(rule.value)
  })
  if (obsolete.length && obsolete.length === node.children!.length && !additions.size) {
    return edit(text, path, undefined)
  }
  const multiline = text.slice(node.offset, node.offset + node.length).includes('\n')
  if (obsolete.length) text = remove(text, node, obsolete)
  for (const rule of additions)
    text = applyEdits(
      text,
      modify(text, [...path, -1], rule, { formattingOptions: multiline ? formatting(text) : undefined }),
    )
  return text
}

export function patchSettings(text: string, patch: Patch): string {
  const { locked, source } = inspect(text)
  let next = source
  for (const key of Object.keys(patch) as Key[]) {
    if (!Object.hasOwn(fields, key)) throw invalid('不支持写入该设置。')
    const input = patch[key]
    if (input === undefined) continue
    if (locked.includes(key)) throw invalid('该项已有自定义值或特殊规则，请在 Claude Code 配置文件中修改。')
    const field = input === null ? undefined : fields[key].safeParse(input)
    if (field && !field.success) throw invalid('Claude Code 设置值无效。')
    const path = paths[key] ?? [key]
    const value = field?.data
    if (key === 'disallowedTools') next = deny(next, value as NativeFields['disallowedTools'])
    else next = edit(next, path, path[0] === 'attribution' ? (value ? '' : undefined) : value)
  }
  if (next === source) return text
  tree(next)
  return text.startsWith('\uFEFF') ? '\uFEFF' + next : next
}
