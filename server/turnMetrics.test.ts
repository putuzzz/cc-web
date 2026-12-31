import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { RunEvent } from '../shared/claude'
import { contextSummary } from './claude.ts'
import { streamMessages } from './claudeMessages.ts'
import { TurnChanges } from './turnChanges.ts'

test('the context probe is local, optional and bounded in time', async () => {
  const requests: unknown[] = []
  const client = {
    getContextUsage: async (opts: unknown) => {
      requests.push(opts)
      return { totalTokens: 1234, rawMaxTokens: 200000 } as SDKControlGetContextUsageResponse
    },
  }
  assert.equal(await contextSummary(client, '2.1.100'), undefined)
  assert.equal(await contextSummary(client, ''), undefined)
  assert.deepEqual(await contextSummary(client, '2.1.352'), { used: 1234, limit: 200000 })
  assert.deepEqual(requests, [{ detail: 'summary' }])
  assert.equal(
    await contextSummary({ getContextUsage: () => Promise.reject(Error('unsupported')) }, '2.1.353'),
    undefined,
  )
  assert.equal(await contextSummary({ getContextUsage: () => new Promise(() => {}) }, '2.1.353'), undefined)
})

test('a result-only answer arrives once before optional diagnostics and completion', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event))
  const result = {
    type: 'result',
    subtype: 'success',
    result: '完成',
    usage: { input_tokens: 7, output_tokens: 1 },
  } as SDKResultMessage
  consume.flushResultText(result)
  assert.deepEqual(events, [{ type: 'text', text: '完成' }])
  consume(result, { used: 8, limit: 200000 })
  assert.deepEqual(
    events.map((event) => event.type),
    ['text', 'done'],
  )
  const done = events.at(-1)
  assert(done?.type === 'done')
  assert.deepEqual(done.context, { used: 8, limit: 200000 })
})

test('the early result path never forwards failures or duplicates streamed content', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event))
  consume.flushResultText({ type: 'result', subtype: 'error_during_execution' } as SDKResultMessage)
  consume.flushResultText({
    type: 'result',
    subtype: 'success',
    result: 'failed',
    is_error: true,
  } as SDKResultMessage)
  consume({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '完成' } },
  } as SDKMessage)
  consume.flushResultText({ type: 'result', subtype: 'success', result: '完成' } as SDKResultMessage)
  assert.deepEqual(events, [{ type: 'text', text: '完成' }])
})

test('only a valid main assistant context report makes the extra probe redundant', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event))
  const report = (used: number, limit: number, parent: string | null = null) =>
    consume({
      type: 'assistant',
      message: { content: [] },
      parent_tool_use_id: parent,
      context_usage: { total_tokens: used, raw_max_tokens: limit },
    } as unknown as SDKMessage)
  assert.equal(consume.contextReported(), false)
  report(10, 200000, 'subagent')
  report(-1, 200000)
  report(10, 0)
  assert.equal(consume.contextReported(), false)
  report(0, 200000)
  assert.equal(consume.contextReported(), true)
  consume({
    type: 'result',
    subtype: 'success',
    result: 'ok',
    usage: { input_tokens: 1, output_tokens: 1 },
  } as SDKMessage)
  const done = events.at(-1)
  assert(done?.type === 'done')
  assert.deepEqual(done.context, { used: 0, limit: 200000 })
})

test('context fallback uses only the last main-model window including both cache counters', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((e) => events.push(e))
  const usage = {
    input_tokens: 11,
    cache_creation_input_tokens: 9,
    cache_read_input_tokens: 10,
    output_tokens: 4,
  }
  for (const [count, subagent] of [
    [1400, null],
    [11, null],
    [500, 'child'],
  ] as const) {
    consume({
      type: 'assistant',
      message: { model: 'main', content: [], usage: { ...usage, input_tokens: count } },
      parent_tool_use_id: subagent,
    } as unknown as SDKMessage)
  }
  consume({
    type: 'result',
    subtype: 'success',
    result: 'done',
    usage: { ...usage, input_tokens: 1411 },
    modelUsage: { main: { contextWindow: 200000 }, other: { contextWindow: 1000000 } },
  } as unknown as SDKMessage)
  const done = events.at(-1)
  assert(done?.type === 'done')
  assert.deepEqual(done.context, { used: 34, limit: 200000 })
  assert.equal(done.inputTokens, 1430)
  assert.equal(done.changes, undefined)
})

test('successful SDK writes are normalized by tool id, denied and staged writes excluded', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((e) => events.push(e), '/project')
  const operations = ['a.ts', 'b.ts', 'denied.ts', 'held.ts']
  consume({
    type: 'assistant',
    message: {
      content: operations.map((id) => ({ type: 'tool_use', name: 'Write', id, input: { file_path: id } })),
    },
  } as SDKMessage)
  for (const id of operations.reverse()) {
    consume({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: id, is_error: id === 'denied.ts', content: 'done' }],
      },
      tool_use_result: {
        type: 'create',
        filePath: '/project/' + id,
        content: 'one\ntwo\n',
        staged: id === 'held.ts',
      },
    } as SDKMessage)
  }
  const context = { used: 17252, limit: 400000 }
  consume(
    {
      type: 'result',
      subtype: 'success',
      result: 'ok',
      usage: { input_tokens: 20, output_tokens: 4 },
    } as SDKMessage,
    context,
  )
  const done = events.at(-1)
  assert(done?.type === 'done')
  assert.deepEqual(done.context, context)
  assert.deepEqual(
    done.changes,
    ['b.ts', 'a.ts'].map((path) => ({ path, additions: 2, deletions: 0 })),
  )
})

test('net line counts exclude existing changes, undo operations and unrelated work', () => {
  const changes = new TurnChanges('/repo')
  const edit = (path: string, originalFile: string, oldString: string, newString: string) => {
    changes.tool('edit', 'Edit', { file_path: path })
    changes.result('edit', false, {
      originalFile,
      oldString,
      newString,
      gitDiff: { additions: 500, deletions: 123 },
    })
  }
  edit('src/app.ts', 'dirty\nold\n', 'old', 'middle')
  edit('src/app.ts', 'dirty\nmiddle\n', 'middle', 'new\n$&')
  edit('undo.ts', 'old', 'old', 'new')
  edit('undo.ts', 'new', 'new', 'old')
  edit('concurrent.ts', 'old', 'old', 'new')
  edit('concurrent.ts', 'other\nnew', 'new', 'value')
  changes.tool('write', 'Write', { file_path: 'new.ts' })
  changes.result('write', false, { type: 'create', content: 'start\n' })
  edit('new.ts', 'start\n', 'start', 'first\nsecond')
  assert.deepEqual(changes.summary(), [
    { path: 'src/app.ts', additions: 2, deletions: 1 },
    { path: 'concurrent.ts' },
    { path: 'new.ts', additions: 2, deletions: 0 },
  ])
})

test('shell diffs use the CLI output, never infer from commands or disclose hidden paths', () => {
  const changes = new TurnChanges('/repo')
  changes.tool('shell', 'Bash', { command: 'command > not-reported.txt' })
  changes.result('shell', false, {
    bashEditDiff: {
      files: [{ filePath: '/repo/summary.md', hunks: [{ lines: [' unchanged', '-old', '+value', '+next'] }] }],
      changedFiles: [
        '/repo/summary.md',
        '/repo/bin.dat',
        '/repo/.env',
        '/repo/../outside.md',
        '/other/project.ts',
      ],
    },
  })
  changes.tool('write', 'Write', { file_path: 'large.ts' })
  changes.result('write', false, { type: 'update', originalFile: null, content: 'x'.repeat(300000) })
  changes.tool('wrong', 'mcp__test__write', { file_path: 'spoof' })
  changes.result('wrong', false, { type: 'create', filePath: '/repo/spoof', content: 'data' })
  assert.deepEqual(changes.summary(), [
    { path: 'summary.md', additions: 2, deletions: 1 },
    { path: 'bin.dat' },
    { path: 'large.ts' },
  ])
})
