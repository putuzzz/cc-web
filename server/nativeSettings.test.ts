import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import express, { type ErrorRequestHandler } from 'express'
import type { NativeSettings, NativeScope, NativeDefaults } from '../shared/nativeSettings'

// Exercise the same routes and SDK resolution as the UI with an isolated home,
// an explicitly relocated Claude config directory and no real project data.
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desk-native-')))
  const home = join(root, 'home')
  const account = join(root, 'account')
  const config = join(account, '.claude')
  const cwd = join(root, 'work')
  const dir = join(cwd, '.claude')
  const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  await Promise.all([home, config, dir].map((path) => mkdir(path, { recursive: true })))
  process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = config
  const { registerNativeSettings } = await import('./nativeSettings.ts')
  const app = express()
  app.use(express.json())
  const invalidations: [string, boolean][] = []
  const workspaces = new Map([
    ['work', cwd],
    ['account', account],
    ['config', config],
  ])
  const writing = registerNativeSettings(
    app,
    async (id) => {
      const path = workspaces.get(id)
      if (!path) throw Object.assign(Error('Unknown project'), { status: 404 })
      return path
    },
    (path, global) => invalidations.push([path, global]),
    (path) => assert.ok([...workspaces.values()].includes(path)),
  )
  app.use(((err, _req, res, _next) =>
    res.status(err.status || 500).json({ error: err.message })) as ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + '/api/claude/settings'
  const call = async <T = NativeSettings>(query: string, body?: object, status = 200): Promise<T> => {
    const response = await fetch(
      url + query,
      body
        ? { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : undefined,
    )
    const text = await response.text()
    assert.doesNotMatch(text, /never-visible|ANTHROPIC_API_KEY|Bash\(|Read\(|"hooks"|"env"|"allow"/)
    assert.equal(response.status, status, text.slice(0, 250))
    assert.equal(writing(), undefined)
    return JSON.parse(text)
  }
  const get = (id = 'work') => call('?project=' + id)
  const defaults = () => call<NativeDefaults>('?project=work&defaults=1')
  const patch = (scope: NativeScope, revision: string, patch: object, status = 200, project = 'work') =>
    call('', { project, scope, revision, patch }, status)
  return {
    cwd,
    config,
    dir,
    global: join(config, 'settings.json'),
    project: join(dir, 'settings.json'),
    local: join(dir, 'settings.local.json'),
    md: join(cwd, 'CLAUDE.md'),
    call,
    get,
    defaults,
    patch,
    invalidations,
  }
}

test('native settings use the configured user directory, inherit defaults and respect local overrides', async (t) => {
  const f = await fixture(t)
  const initial = await f.get()
  assert.equal(initial.globalDir, f.config)
  assert.deepEqual(initial.global.values, {})
  assert.deepEqual(initial.project.values, {})
  const global = await f.patch('global', initial.global.revision, {
    language: 'English',
    mode: 'plan',
    agent: 'user-agent',
    instructions: 'user note',
  })
  assert.deepEqual(JSON.parse(await readFile(f.global, 'utf8')), {
    language: 'English',
    permissions: { defaultMode: 'plan' },
    agent: 'user-agent',
  })
  assert.match(await readFile(join(f.config, 'CLAUDE.md'), 'utf8'), /user note/)
  assert.deepEqual(await readdir(f.dir), [])
  assert.equal(global.defaults.mode, 'plan')
  assert.equal(global.defaults.agent, 'user-agent')
  const project = await f.patch('project', global.project.revision, {
    mode: 'dontAsk',
    agent: 'reviewer',
    instructions: 'project note',
  })
  assert.equal(project.defaults.mode, 'dontAsk')
  assert.equal(project.defaults.agent, 'reviewer')
  assert.notEqual(project.defaults.revision, global.defaults.revision)
  assert.deepEqual(project.global, global.global)
  assert.equal(project.project.values.instructions, 'project note')
  assert.deepEqual(await f.defaults(), project.defaults)

  const local = JSON.stringify({
    permissions: { defaultMode: 'plan' },
    agent: 'local-agent',
    env: { ANTHROPIC_API_KEY: 'never-visible' },
  })
  await writeFile(f.local, local)
  const snapshot = await f.get()
  assert.deepEqual(snapshot.local.values, { mode: 'plan', agent: 'local-agent' })
  assert.equal(snapshot.defaults.mode, 'plan')
  assert.equal(snapshot.defaults.agent, 'local-agent')
  assert.notEqual(snapshot.defaults.revision, project.defaults.revision)
  const edited = await f.patch('project', snapshot.project.revision, { agent: 'next-agent', mode: null })
  assert.equal(edited.defaults.agent, 'local-agent')
  assert.equal(edited.project.values.mode, undefined)
  assert.equal(edited.project.values.agent, 'next-agent')
  assert.equal(await readFile(f.local, 'utf8'), local)
  await rm(f.local)
  const reset = await f.patch('project', edited.project.revision, { agent: null, instructions: null })
  assert.equal(reset.defaults.mode, 'plan')
  assert.equal(reset.defaults.agent, 'user-agent')
  assert.deepEqual(reset.project.values, {})
  assert.deepEqual(f.invalidations, [
    [f.cwd, true],
    [f.cwd, false],
    [f.cwd, false],
    [f.cwd, false],
  ])
})

test('the native endpoint only projects editable values and preserves private fields and rules', async (t) => {
  const f = await fixture(t)
  const source = {
    env: { ANTHROPIC_API_KEY: 'never-visible' },
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'never-visible' }] }] },
    permissions: {
      allow: ['Bash(never-visible)'],
      deny: ['Read(./never-visible)', 'Edit'],
      ask: ['Bash(git *)'],
    },
    attribution: { commit: 'never-visible' },
    language: 'English',
  }
  const original = '# private\r\nnever-visible\r\n'
  await writeFile(f.md, original)
  await writeFile(f.project, JSON.stringify(source, null, 2))
  const before = await f.get()
  assert.deepEqual(before.project.values, { language: 'English', disallowedTools: ['Edit'] })
  assert.ok(before.project.protected.includes('hideCommitAttribution'))
  await f.patch('project', before.project.revision, { hideCommitAttribution: true }, 422)
  const saved = await f.patch('project', before.project.revision, {
    language: '简体中文',
    mode: 'plan',
    disallowedTools: ['WebFetch'],
    instructions: '仅项目使用',
    hidePrAttribution: true,
  })
  assert.deepEqual(JSON.parse(await readFile(f.project, 'utf8')), {
    ...source,
    language: '简体中文',
    permissions: { ...source.permissions, deny: ['Read(./never-visible)', 'WebFetch'], defaultMode: 'plan' },
    attribution: { ...source.attribution, pr: '' },
  })
  assert.ok((await readFile(f.md, 'utf8')).startsWith(original))
  assert.equal(saved.project.values.instructions, '仅项目使用')
  assert.deepEqual(await f.defaults(), { revision: saved.defaults.revision, mode: 'plan' })
  await f.patch('project', saved.project.revision, { instructions: null })
  assert.equal(await readFile(f.md, 'utf8'), original)
})

test('native PATCH rejects unknown fields, unsupported scopes and invalid values before any writes', async (t) => {
  const f = await fixture(t)
  const {
    project: { revision },
  } = await f.get()
  for (const patch of [
    {},
    { mode: 'bypassPermissions' },
    { mode: 'auto' },
    { env: {} },
    { permissions: { allow: ['Bash'] } },
    { hooks: {} },
    { maxTurns: 1 },
    { maxBudgetUsd: 0.5 },
    { autoCompactWindow: 99999 },
    { autoMemoryEnabled: 'false' },
    { agent: '--flag' },
    { outputStyle: 'a\nb' },
    { instructions: 'x'.repeat(4001) },
    { disallowedTools: ['Read'] },
    { language: 'English', unknown: true },
  ])
    await f.patch('project', revision, patch, 422)
  const valid = { project: 'work', scope: 'project', revision, patch: { language: 'English' } }
  for (const bad of [{ scope: 'local' }, { path: 'other' }, { revision: '' }])
    await f.call('', { ...valid, ...bad }, 422)
  await f.call('', { ...valid, project: 'missing' }, 404)
  await f.call('', undefined, 422)
  assert.deepEqual(await readdir(f.dir), [])
  assert.deepEqual(await readdir(f.config), [])
  assert.deepEqual(f.invalidations, [])
})

test('a stale revision of either settings.json or CLAUDE.md prevents both writes', async (t) => {
  const f = await fixture(t)
  const initial = await f.get()
  const patch = { language: 'English', instructions: 'new note' }
  const external = '{"language":"日本語"}'
  await writeFile(f.project, external)
  await f.patch('project', initial.project.revision, patch, 409)
  await assert.rejects(readFile(f.md), { code: 'ENOENT' })
  const latest = await f.get()
  await writeFile(f.md, 'never-visible')
  await f.patch('project', latest.project.revision, patch, 409)
  assert.equal(await readFile(f.project, 'utf8'), external)
  assert.equal(await readFile(f.md, 'utf8'), 'never-visible')
  assert.deepEqual(f.invalidations, [])
})

test('malformed files expose safe errors and protect the affected fields without blocking independent edits', async (t) => {
  const f = await fixture(t)
  for (const broken of ['', '[1]', '{"env":"never-visible"', '{"x":1,"x":2}']) {
    await writeFile(f.project, broken)
    const info = await f.get()
    assert.ok(info.project.error)
    assert.ok(info.global.revision)
    await f.patch('project', '0'.repeat(64), { language: 'English' }, 422)
    assert.equal(await readFile(f.project, 'utf8'), broken)
  }
  await writeFile(f.project, '{}')
  const brokenInstructions = 'never-visible\n<!-- ccdesk:instructions:start -->\nprivate'
  await writeFile(f.md, brokenInstructions)
  const info = await f.get()
  assert.ok(info.project.instructionsError)
  assert.ok(info.project.protected.includes('instructions'))
  await f.patch('project', info.project.revision, { instructions: 'test', language: 'English' }, 422)
  assert.equal(await readFile(f.project, 'utf8'), '{}')
  const saved = await f.patch('project', info.project.revision, { language: 'English' })
  assert.equal(saved.project.values.language, 'English')
  assert.equal(await readFile(f.md, 'utf8'), brokenInstructions)
  assert.deepEqual(f.invalidations, [[f.cwd, false]])
})

test('a rejected instruction write rolls back the JSON change and leaves the snapshot valid', async (t) => {
  const f = await fixture(t)
  await writeFile(f.md, 'x'.repeat(4 * 1024 * 1024))
  const before = await f.get()
  await f.patch(
    'project',
    before.project.revision,
    { language: 'English', instructions: 'would exceed file limit' },
    413,
  )
  assert.deepEqual(await readdir(f.dir), [])
  assert.deepEqual((await f.get()).project, before.project)
  assert.deepEqual(f.invalidations, [])
})

test('opening the account or config folder cannot turn a project save into a user-level change', async (t) => {
  const f = await fixture(t)
  const original = '{"language":"English"}'
  await writeFile(f.global, original)
  for (const project of ['account', 'config']) {
    const result = await f.get(project)
    assert.match(result.project.error ?? '', /重合/)
    assert.equal(result.global.values.language, 'English')
    await f.patch(
      'project',
      result.global.revision,
      { language: '简体中文', instructions: 'test' },
      422,
      project,
    )
  }
  assert.equal(await readFile(f.global, 'utf8'), original)
  assert.deepEqual(await readdir(f.config), ['settings.json'])
  assert.deepEqual(f.invalidations, [])
})
