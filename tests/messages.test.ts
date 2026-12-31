import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fileReferences,
  historyWindow,
  mcpName,
  projectPath,
  replacementPositions,
  toolTree,
  type Tool,
} from '../src/messageUtils.ts'

test('file references stay in their project, including links with spaces and line ranges', () => {
  const resolve = (path: string) => projectPath('/work/demo', path)
  assert.deepEqual(resolve('/work/demo/src/File name.ts:434:10'), { path: 'src/File name.ts', line: 434 })
  assert.deepEqual(resolve('./src/App.tsx#L13-L26'), { path: 'src/App.tsx', line: 13 })
  assert.deepEqual(resolve('README.md'), { path: 'README.md', line: undefined })
  assert.deepEqual(projectPath('/work/demo', 'a/file:123', true), { path: 'a/file:123', line: undefined })
  for (const invalid of [
    '/work/other/src/App.tsx',
    '/work/demo-2/src/App.tsx',
    'foo/../README.md',
    './../private.txt',
    '/etc/root.conf',
    '//other.domain/path',
    'https://example.test/a.ts',
    'javascript:run()',
    '\\\\server\\file.txt',
    'foo\u0000.ts',
    '3.14',
    'console.log',
    'one word',
  ]) {
    assert.equal(resolve(invalid), undefined, invalid)
  }
})

test('batch edit position counts are literal, non-overlapping and handle repeated same-line matches', () => {
  assert.deepEqual(replacementPositions('ab ab\nababa\n', 'ab'), [
    { start: 0, line: 1, column: 1 },
    { start: 3, line: 1, column: 4 },
    { start: 6, line: 2, column: 1 },
    { start: 8, line: 2, column: 3 },
  ])
  assert.deepEqual(replacementPositions('...\n...', '..'), [
    { start: 0, line: 1, column: 1 },
    { start: 4, line: 2, column: 1 },
  ])
  assert.deepEqual(replacementPositions('a\nb\na\nb', 'a\nb'), [
    { start: 0, line: 1, column: 1 },
    { start: 4, line: 3, column: 1 },
  ])
  assert.deepEqual(replacementPositions('x', ''), [])
  assert.deepEqual(replacementPositions('x', 'y'), [])
})

test('parallel tool groups preserve their own indices and orphaned or cyclic parts stay visible', () => {
  const part = (id: string, parentId?: string): Tool => ({
    type: 'tool',
    id,
    parentId,
    name: parentId ? 'Read' : 'Agent',
    input: { file_path: 'src/a.ts' },
  })
  const tree = toolTree([
    part('a'),
    part('b'),
    part('a1', 'a'),
    part('b1', 'b'),
    { type: 'text', text: '更新' },
    part('a2', 'a'),
    part('missing', 'gone'),
    part('c', 'd'),
    part('d', 'c'),
  ])
  assert.deepEqual(tree.indices.get('a'), [2, 5])
  assert.deepEqual(tree.indices.get('b'), [3])
  assert.deepEqual([...tree.children], ['a1', 'b1', 'a2'])
})

test('MCP displays service and the entire remaining action name', () => {
  assert.deepEqual(mcpName('mcp__Search__get__record'), { service: 'Search', action: 'get__record' })
  assert.equal(mcpName('Write'), undefined)
})

test('history windows mount whole turns and preserve the latest page near the bottom', () => {
  for (const count of [1, 300, 1000]) {
    const messages = Array.from({ length: count }, () => [
      { role: 'user' },
      { role: 'assistant' },
      { role: 'assistant' },
    ]).flat()
    for (const index of [0, Math.floor(messages.length / 2), messages.length - 1]) {
      const page = historyWindow(messages, index)
      assert.equal(page.start % 3, 0)
      assert.equal(page.end % 3, 0)
      assert.equal(page.end - page.start, Math.min(count, 20) * 3)
      assert(page.start <= index && index < page.end)
    }
    assert.equal(historyWindow(messages, Math.max(0, messages.length - 55)).end, messages.length)
  }
  assert.deepEqual(historyWindow([], 0), { start: 0, end: 0 })
})

test('ordinary prose locates explicit source references but leaves URLs and escaped roots untouched', () => {
  const text =
    '查看 src/App.tsx:434，参考 lib/theme.css#L5。忽略 ../.env.local 和 https://test.example/src/login.ts 与 console.log。'
  const refs = fileReferences(text)
  assert.deepEqual(
    refs.map((r) => r.value),
    ['src/App.tsx:434', 'lib/theme.css#L5'],
  )
  for (const { start, value } of refs) assert.equal(text.slice(start, start + value.length), value)
})
