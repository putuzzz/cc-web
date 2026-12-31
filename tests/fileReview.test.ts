import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cite, pairLines, parseSection, reviewText, textBlock } from '../src/fileReview'

const unified = (text: string, ignore = false) =>
  parseSection({ kind: 'unstaged', text, truncated: false }, ignore)

test('统一与并排使用真实行号，保留断开的上下文与删除侧', () => {
  const block = unified(
    'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -9,2 +9,3 @@ fn()\n context\n-old\n+new\n+extra\n@@ -110 +111 @@\n-old2\n+new2\n',
  )
  const rows = pairLines(block.lines)
  assert.equal(rows.length, 6)
  assert.equal(rows[2][0]?.before, 10)
  assert.equal(rows[2][1]?.after, 10)
  assert.equal(rows[3][0], undefined)
  assert.equal(rows[3][1]?.after, 11)
  assert.equal(rows.at(-1)?.[1]?.after, 111)
  const deleted = cite('a', 'a', 'unstaged', block.lines, 'old')
  assert.equal(deleted?.location, '未暂存 · 原 L9–10, L110')
  assert.equal(deleted?.excerpt, 'context\nold\n…\nold2')
  const both = cite('a', 'a', 'unstaged', block.lines.slice(2, 5))
  assert.equal(both?.location, '未暂存 · 原 L10 / 新 L10–11')
  assert.equal(both?.excerpt, '-old\n+new\n+extra')
})

test('忽略仅空白变化，保留真实修改的顺序和行号，不把二进制信息当代码', () => {
  const plain = unified('@@ -9,3 +10,3 @@\n-  x\n-o\n-p\n+x\n+value\n+another', true)
  assert.deepEqual(
    plain.lines.map((l) => l.kind),
    ['@', ' ', '-', '-', '+', '+'],
  )
  assert.equal(plain.lines[1].before, 9)
  assert.equal(plain.lines[1].after, 10)
  assert.equal(plain.lines[5].after, 12)
  assert.equal(cite('x', undefined, 'unstaged', unified('Binary files a/a and b/a differ').lines), undefined)
  const added = parseSection({ kind: 'untracked', truncated: true, text: '+a\n+b' })
  assert.equal(added.lines[1].after, 2)
  assert(added.truncated)
})

test('多文件批注合并为可编辑草稿，保留各自基线，代码围栏安全且片段有上限', () => {
  const item = cite('src/文件 a.ts', 'r', 'file', textBlock('x\nabc\nq').lines.slice(1))!
  item.comment = '调整逻辑'
  const second = cite('README.md', 'k', 'turn', unified('@@ -1 +1 @@\n-a\n+```').lines, 'new')!
  const draft = reviewText([item, second])
  assert.match(draft, /src\/文件 a.ts（当前文件 · L2–3）/)
  assert.match(draft, /abc\nq\n```\n调整逻辑/)
  assert.match(draft, /README.md（本轮快照 · L1）\n````\n```\n````/)
  assert.match(cite('a', 'r', 'file', textBlock('z'.repeat(9000)).lines)!.excerpt, /片段已截断/)
})
