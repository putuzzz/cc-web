import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import express from 'express'
import type { RunEvent } from '../shared/claude'
import { registerClaude } from './claude.ts'
import { historyMessages, mcpInfo, streamMessages } from './claudeMessages.ts'

const read = { type: 'tool_use', name: 'Read', id: 'read-1', input: { file_path: 'index.html' } }
const result = { type: 'tool_result', tool_use_id: read.id, content: [{ type: 'text', text: 'ok' }] }

test('history groups assistant blocks and pairs tools with their results by ID', () => {
  const message = (type: SessionMessage['type'], content: unknown): SessionMessage => ({
    type,
    message: { content },
    uuid: crypto.randomUUID(),
    session_id: 'test',
    parent_tool_use_id: null,
    parent_agent_id: null,
  })
  const last = message('assistant', [{ type: 'text', text: '完成' }])
  const history = historyMessages([
    message('user', '检查页面'),
    message('assistant', [{ type: 'text', text: '开始检查' }]),
    message('assistant', [read, { ...read, id: 'read-2' }]),
    message('user', [{ ...result, tool_use_id: 'read-2', content: 'denied', is_error: true }, result]),
    last,
  ])
  assert.equal(history[1].id, last.uuid, 'forks keep the last block of a merged assistant turn')
  assert.deepEqual(
    history.map((m) => m.role),
    ['user', 'assistant'],
  )
  assert.deepEqual(history[1].parts, [
    { type: 'text', text: '开始检查' },
    { ...read, type: 'tool', result: 'ok', isError: false },
    { ...read, type: 'tool', id: 'read-2', result: 'denied', isError: true },
    { type: 'text', text: '完成' },
  ])
})

test('budget and agent turn limits are explained in Chinese while other CLI errors are preserved', () => {
  for (const [subtype, expected] of [
    ['error_max_turns', /最大轮数/],
    ['error_max_budget_usd', /预算/],
    ['error_during_execution', /other CLI error/],
  ] as const) {
    const events: RunEvent[] = []
    streamMessages((event) => events.push(event))({
      type: 'result',
      subtype,
      errors: ['other CLI error'],
    } as SDKMessage)
    assert.equal(events.length, 1)
    const event = events[0]
    assert(event.type === 'error')
    assert.match(event.message, expected)
  }
})

test('manual compaction requires CLI confirmation even when the SDK result reports success', () => {
  const result = {
    type: 'result',
    subtype: 'success',
    result: 'Error during compaction',
    is_error: false,
    session_id: 'session',
    usage: { input_tokens: 0, output_tokens: 0 },
  } as SDKMessage
  for (const failure of [undefined, 'Not enough messages to compact.', 'API error']) {
    const events: RunEvent[] = []
    const consume = streamMessages((event) => events.push(event), undefined, true)
    if (failure)
      consume({
        type: 'system',
        subtype: 'status',
        status: null,
        compact_result: 'failed',
        compact_error: failure,
      } as SDKMessage)
    consume(result)
    const event = events[0]
    assert.equal(events.length, 1)
    assert(event.type === 'error')
    assert.match(event.message, !failure ? /未确认/ : failure === 'API error' ? /失败/ : /较少/)
  }
})

test('a compact boundary replaces old window measurements and keeps the final command checkpoint', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event), undefined, true)
  const send = (packet: unknown) => consume(packet as SDKMessage)
  send({ type: 'system', subtype: 'status', status: 'compacting' })
  send({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
  send({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 80000, post_tokens: 999 },
  })
  send({ type: 'user', uuid: 'summary', isSynthetic: true, message: { content: 'summary text' } })
  send({
    type: 'user',
    uuid: 'output',
    isReplay: true,
    message: { content: '<local-command-stdout>Compacted</local-command-stdout>' },
  })
  consume(
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: 'session',
      result: '',
      usage: { input_tokens: 0, output_tokens: 0 },
    } as SDKMessage,
    { used: 22000, limit: 200000 },
  )
  assert.deepEqual(events.slice(0, -1), [
    { type: 'status', phase: 'compact', text: '正在压缩上下文' },
    { type: 'text', text: 'summary text' },
  ])
  const done = events.at(-1)
  assert(done?.type === 'done' && done.compacted)
  assert.equal(done.checkpoint, 'output')
  assert.deepEqual(done.context, { used: 22000, limit: 200000 })
})

test('compacted history folds SDK echoes, retains ordinary XML and does not treat a failed command as a turn', () => {
  const record = (uuid: string, content: string, extra: object = {}) => ({
    uuid,
    type: 'user' as const,
    session_id: 'test',
    parent_tool_use_id: null,
    parent_agent_id: null,
    message: { content },
    ...extra,
  })
  const echo = { isCompletedLocalCommand: true }
  const command = '<command-name>/compact</command-name>'
  const response = '<local-command-stdout>Compacted</local-command-stdout>'
  const messages = historyMessages([
    record(
      'summary',
      [
        'This session is being continued from a previous conversation that ran out of context.',
        '',
        '<system-reminder>\n<tools-used-before-summary>Read</tools-used-before-summary>\n</system-reminder>',
        'Summary:\nsummary text',
        '',
        'If you need specific details from before compaction (like exact code snippets), read the full transcript at: /private/mock.jsonl',
      ].join('\n'),
      { isCompactSummary: true },
    ),
    record('command', command, echo),
    record('output', response, echo),
    record('actual', response),
    record('failed', command, echo),
  ])
  assert.deepEqual(messages, [
    { role: 'assistant', compacted: true, id: 'output', parts: [{ type: 'text', text: 'summary text' }] },
    { role: 'user', id: 'actual', parts: [{ type: 'text', text: response }] },
  ])
})

test('streamed text, final blocks, tool results and completion are emitted once', () => {
  const events: RunEvent[] = []
  const consume = streamMessages((event) => events.push(event))
  // Omit unrelated SDK message metadata to keep the recorded stream readable.
  const send = (event: unknown) => consume(event as SDKMessage)
  for (const text of ['你', '好']) {
    send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
  }
  send({ type: 'assistant', message: { content: [{ type: 'text', text: '你好' }, read] } })
  send({ type: 'user', message: { content: [result] } })
  send({ type: 'assistant', message: { content: [{ type: 'text', text: '完成' }] } })
  send({
    type: 'result',
    subtype: 'success',
    result: '完成',
    session_id: 'test',
    total_cost_usd: 0.03,
    usage: { input_tokens: 2, cache_read_input_tokens: 8, output_tokens: 3 },
    duration_ms: 500,
    num_turns: 2,
  })
  assert.deepEqual(events, [
    { type: 'text', text: '你' },
    { type: 'text', text: '好' },
    { ...read, type: 'tool', parentId: undefined },
    { type: 'result', id: read.id, result: 'ok', isError: false },
    { type: 'text', text: '完成' },
    {
      type: 'done',
      sessionId: 'test',
      usage: [{ model: '未知模型', input: 2, cacheRead: 8, cacheWrite: 0, cacheWrite1h: 0, output: 3 }],
      snapshot: [],
      inputTokens: 10,
      outputTokens: 3,
      durationMs: 500,
      turns: 2,
    },
  ])
})

test('only top-level assistant blocks and tool result carriers advance the fork checkpoint', () => {
  const events: RunEvent[] = []
  const emit = streamMessages((e) => events.push(e))
  const checkpoint = crypto.randomUUID()
  for (const message of [
    { type: 'assistant', uuid: crypto.randomUUID(), message: { content: [read] } },
    { type: 'user', uuid: checkpoint, message: { content: [result] } },
    {
      type: 'assistant',
      uuid: crypto.randomUUID(),
      parent_tool_use_id: 'sub',
      message: { content: [{ type: 'text', text: 'task' }] },
    },
    { type: 'result', subtype: 'success', result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } },
  ])
    emit(message as SDKMessage)
  const last = events.at(-1)
  assert.ok(last?.type === 'done')
  assert.equal(last.checkpoint, checkpoint)
})

test('MCP metadata never forwards server commands or auth headers', () => {
  const source = { name: 'demo', status: 'connected', config: { headers: { Authorization: 'test' } } }
  assert.deepEqual(mcpInfo([source]), [{ name: 'demo', status: 'connected' }])
})

test('MCP details keep origin and public tool descriptions but exclude diagnostics and app metadata', () => {
  const [row] = mcpInfo([
    {
      name: 'sample',
      scope: 'local',
      source: 'local',
      status: 'failed',
      error: '401 Bearer secret-value',
      tools: [
        {
          name: 'inspect',
          description: 'Read a report',
          annotations: { readOnly: true },
          _meta: { key: 'secret-value' },
        },
      ],
    },
  ])
  assert.equal(row.scope, 'local')
  assert.equal(row.tools?.[0].readOnly, true)
  assert.equal(row.tools?.[0].description, 'Read a report')
  assert.match(row.issue ?? '', /授权/)
  assert.doesNotMatch(JSON.stringify(row), /secret-value|_meta/)
  assert.deepEqual(mcpInfo([]), [])
})

test('branch switching excludes concurrent work in the same tree and releases the lock on failure', async () => {
  const { withBranchSwitch } = registerClaude(express(), async () => '/repo/app')
  const summary = { branch: 'main', changes: [], truncated: false }
  const done = async () => summary
  await assert.rejects(
    withBranchSwitch('/repo', async () => {
      await assert.rejects(withBranchSwitch('/repo/app', done), { status: 409 })
      assert.equal(await withBranchSwitch('/repo-other', done), summary)
      throw new Error('checkout failed')
    }),
    /checkout failed/,
  )
  assert.equal(await withBranchSwitch('/repo', done), summary)
})

test('the bridge rejects invalid approvals, untrusted projects and unsafe CLI flags before spawn', async (t) => {
  const app = express()
  app.use(express.json())
  registerClaude(app, async () => {
    throw Object.assign(Error('Unknown project'), { status: 403 })
  })
  app.use(((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.message })
  }) satisfies express.ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const send = async (path: string, body: object) => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/claude/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    await response.json()
    return response.status
  }
  const run = { project: 'unknown', runId: crypto.randomUUID(), prompt: 'test' }
  assert.equal(await send('prepare', { project: 'unknown' }), 403)
  assert.equal(await send('prepare', { project: 'unknown', claude: { language: '中文' } }), 403)
  for (const extra of [
    { claude: { instructions: 'private prompt' } },
    { claude: { hooks: {} } },
    { prompt: 'draft' },
    { images: [] },
    { sessionId: crypto.randomUUID() },
    { fork: false },
    { runId: crypto.randomUUID() },
    { providerId: crypto.randomUUID(), model: 'x' },
    { mode: 'bypassPermissions' },
  ])
    assert.equal(await send('prepare', { project: 'unknown', ...extra }), 422)
  assert.equal(await send('run', run), 403)
  assert.equal(await send('run', { ...run, claude: { instructions: 'private prompt' } }), 403)
  assert.equal(await send('run', { ...run, claude: { env: {} } }), 422)
  assert.equal(
    await send('run', { ...run, sessionId: crypto.randomUUID(), resumeSessionAt: crypto.randomUUID() }),
    422,
  )
  assert.equal(
    await send('run', {
      ...run,
      fork: true,
      sessionId: crypto.randomUUID(),
      resumeSessionAt: crypto.randomUUID(),
    }),
    403,
  )
  assert.equal(await send('run', { ...run, agent: '--help' }), 422)
  assert.equal(await send('run', { ...run, mode: 'bypassPermissions' }), 422)
  assert.equal(await send('run', { ...run, images: ['file:///tmp/example.png'] }), 422)
  assert.equal(
    await send('permission', {
      runId: run.runId,
      requestId: crypto.randomUUID(),
      allow: true,
    }),
    404,
  )
})
