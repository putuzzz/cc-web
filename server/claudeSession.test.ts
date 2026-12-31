import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { type ClaudeSession, IdleSession, sessionConfig } from './claudeSession.ts'

test('reuse ignores prompt contents but matches the workspace, launch options and settings', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'desk-config-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const config = await sessionConfig(cwd, {})
  assert.ok(config)
  assert.equal(await sessionConfig(cwd, { prompt: 'hello', mode: 'default', model: 'default' }), config)
  assert.notEqual(await sessionConfig(join(cwd, 'other'), {}), config)
  for (const prefs of [
    { model: 'sonnet' },
    { providerId: 'provider-a' },
    { providerRevision: 'new-revision' },
    { mode: 'plan' },
    { agent: 'test' },
    { effort: 'low' },
    { thinking: false },
    { claude: { language: '中文' } },
    { claude: { outputStyle: 'Learning' } },
    { claude: { autoCompactEnabled: false } },
    { claude: { autoCompactWindow: 120_000 } },
    { claude: { autoMemoryEnabled: true } },
    { claude: { includeGitInstructions: false } },
    { claude: { hideCommitAttribution: true } },
    { claude: { hidePrAttribution: true } },
    { claude: { maxTurns: 10 } },
  ] as const)
    assert.notEqual(await sessionConfig(cwd, prefs), config)
  const restricted = await sessionConfig(cwd, { claude: { disallowedTools: ['Bash'] } })
  assert.ok(restricted)
  assert.notEqual(restricted, config)
  const custom = await sessionConfig(cwd, { claude: { instructions: 'private prompt' } })
  assert.ok(custom && !custom.includes('private prompt'))
  assert.notEqual(custom, config)
  assert.notEqual(custom, await sessionConfig(cwd, { claude: { instructions: 'changed' } }))
  assert.equal(custom, await sessionConfig(cwd, { claude: { instructions: 'private prompt' }, prompt: 'more' }))
  assert.equal(await sessionConfig(cwd, { claude: { maxBudgetUsd: 1.5 } }), undefined)
  await writeFile(join(cwd, '.mcp.json'), '{}')
  assert.notEqual(await sessionConfig(cwd, {}), config)
})

test('only an unchanged session can be claimed once, and expired or unexpectedly active processes are dropped', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const idle = new IdleSession()
  const info = { sessionId: 'a', lastModified: 1, fileSize: 10, summary: 'test' }
  // Only model the idle lifecycle here. The browser suite exercises the real CLI.
  let closed = 0
  let wake: () => void = () => assert.fail('not parked')
  const fake = {
    close: () => {
      closed++
    },
    waitForInput: (discard: () => void) => {
      wake = discard
    },
  } as ClaudeSession

  idle.park(fake, 'config')
  assert.equal(idle.hasBlank('config'), true)
  assert.equal(idle.hasBlank('other'), false)
  assert.equal(idle.take('config', info), undefined)
  assert.equal(closed, 1)
  for (const change of [{ sessionId: 'b' }, { lastModified: 2 }, { fileSize: 11 }]) {
    idle.park(fake, 'config', info)
    assert.equal(idle.take('config', { ...info, ...change }), undefined)
  }
  assert.equal(closed, 4)
  idle.park(fake, 'config', info)
  const afterClaim = wake
  assert.equal(idle.take('config', info), fake)
  assert.equal(idle.take('config', info), undefined)
  idle.park(fake, 'config', info)
  afterClaim()
  assert.equal(closed, 4)
  wake()
  assert.equal(closed, 5)
  assert.equal(idle.occupied, false)
  idle.park(fake, 'config', info)
  assert.equal(idle.hasBlank('config'), false)
  t.mock.timers.tick(90_000)
  assert.equal(idle.occupied, true)
  t.mock.timers.tick(210_000)
  assert.equal(closed, 6)
  assert.equal(idle.occupied, false)
  idle.park(fake, 'config')
  t.mock.timers.tick(90_000)
  assert.equal(closed, 7)
  assert.equal(idle.occupied, false)
})
