import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { parse } from 'jsonc-parser'
import { readModelFile } from './nativeModelFiles.ts'

async function fixture(t: TestContext, initial?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-model-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = join(root, 'settings.json')
  const dir = join(root, 'private')
  const backups = join(dir, 'native-models')
  if (initial !== undefined) await writeFile(config, initial)
  const read = () => readModelFile(root, 'settings.json', dir)
  const raw = () => readFile(config, 'utf8')
  const record = async () => join(backups, (await readdir(backups))[0])
  return { root, dir, backups, config, read, raw, record }
}

const custom = {
  model: 'example',
  apiKeyHelper: 'lookup',
  ANTHROPIC_MODEL: 'example',
  ANTHROPIC_BASE_URL: 'https://current.invalid',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  ANTHROPIC_CUSTOM_HEADERS: '',
  CLAUDE_CODE_OAUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '0',
  CLAUDE_CODE_USE_VERTEX: '0',
  CLAUDE_CODE_USE_FOUNDRY: '0',
  CLAUDE_CODE_USE_ANTHROPIC_AWS: '0',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'example',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'example',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'example',
  ANTHROPIC_DEFAULT_FABLE_MODEL: 'example',
  CLAUDE_CODE_SUBAGENT_MODEL: 'example',
}
const protectedConfig = {
  model: 'old',
  apiKeyHelper: 'prior command',
  env: {
    ANTHROPIC_BASE_URL: 'https://prior.invalid',
    ANTHROPIC_API_KEY: 'original-key',
    ANTHROPIC_CUSTOM_HEADERS: 'authorization: original',
    OTHER: 'untouched',
  },
  permissions: { deny: ['Read(./.env)'] },
}

test('native model files preserve unrelated JSONC, keep private backups and restore released fields', async (t) => {
  const data =
    '\ufeff' +
    JSON.stringify(protectedConfig, null, 2)
      .replace('{', '{\n  // Leave this comment alone.')
      .replaceAll('\n', '\r\n') +
    '\r\n'
  const f = await fixture(t, data)
  const initial = await f.read()
  assert.equal(initial.managed, false)
  assert.equal(initial.changed, false)
  assert.deepEqual(initial.fields, {
    model: 'old',
    apiKeyHelper: 'prior command',
    ANTHROPIC_API_KEY: 'original-key',
    ANTHROPIC_CUSTOM_HEADERS: 'authorization: original',
    ANTHROPIC_BASE_URL: 'https://prior.invalid',
  })
  await initial.save(custom, 'provider-one')
  const saved = await f.read()
  assert.equal(saved.managed, true)
  assert.equal(saved.providerId, 'provider-one')
  assert.equal(saved.changed, false)
  assert.notEqual(saved.revision, initial.revision)
  assert.deepEqual(saved.fields, custom)
  const updated = await f.raw()
  assert.ok(updated.startsWith('\ufeff{'))
  assert.doesNotMatch(updated, /(?<!\r)\n/)
  assert.match(updated, /Leave this comment alone/)
  const { model, apiKeyHelper, ...env } = custom
  assert.deepEqual(parse(updated.slice(1)), {
    ...protectedConfig,
    model,
    apiKeyHelper,
    env: { ...env, OTHER: 'untouched' },
  })
  const [name] = await readdir(f.backups)
  assert.match(name, /^[0-9a-f]{64}\.json$/)
  const path = await f.record()
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const backup = await readFile(path, 'utf8')
  assert.match(backup, /original-key/)
  assert.doesNotMatch(backup, /untouched|permissions|Leave this comment/)
  await saved.save(
    { ...custom, model: 'another', ANTHROPIC_BASE_URL: 'https://another.invalid' },
    'provider-two',
  )
  const another = await f.read()
  assert.equal(another.providerId, 'provider-two')
  await another.save({ model: 'new-model' })
  const current = await f.read()
  assert.equal(current.providerId, undefined)
  assert.deepEqual(current.fields, { ...initial.fields, model: 'new-model' })
  assert.doesNotMatch(await readFile(path, 'utf8'), /original-key|provider-two/)
  await current.save(null)
  assert.deepEqual(parse((await f.raw()).slice(1)), protectedConfig)
  assert.match(await f.raw(), /Leave this comment alone/)
  assert.equal((await f.read()).managed, false)
  assert.deepEqual(await readdir(f.backups), [])
})

test('missing user and project files have separate lifetimes and never delete external changes', async (t) => {
  const f = await fixture(t)
  const project = () => readModelFile(f.root, '.claude/settings.local.json', f.dir)
  await (await f.read()).save(null)
  assert.deepEqual(await readdir(f.root), [])
  await (await f.read()).save(custom, 'provider')
  await (await project()).save({ model: 'project', ANTHROPIC_MODEL: 'project' })
  assert.equal((await readdir(f.backups)).length, 2)
  assert.equal((await project()).fields.model, 'project')
  assert.equal((await f.read()).fields.model, 'example')
  await (await f.read()).save(null)
  await assert.rejects(f.raw(), { code: 'ENOENT' })
  const path = join(f.root, '.claude/settings.local.json')
  const settings = JSON.parse(await readFile(path, 'utf8'))
  settings.language = 'English'
  await writeFile(path, JSON.stringify(settings))
  await (await project()).save(null)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { language: 'English' })
  assert.deepEqual(await readdir(f.backups), [])
})

test('external model edits and deletions survive resets and become the baseline for future switches', async (t) => {
  const f = await fixture(t, JSON.stringify(protectedConfig))
  await (await f.read()).save(custom, 'provider')
  const user = JSON.parse(await f.raw())
  user.model = 'outside'
  user.env.ANTHROPIC_MODEL = 'outside-env'
  delete user.env.CLAUDE_CODE_SUBAGENT_MODEL
  await writeFile(f.config, JSON.stringify(user))
  const state = await f.read()
  assert.equal(state.changed, true)
  await state.save({ ...custom, model: 'another' }, 'two')
  assert.equal((await f.read()).changed, false)
  await (await f.read()).save(null)
  assert.deepEqual(JSON.parse(await f.raw()), {
    ...protectedConfig,
    model: 'outside',
    env: { ...protectedConfig.env, ANTHROPIC_MODEL: 'outside-env' },
  })
  await (await f.read()).save({ model: 'temporary' })
  const again = JSON.parse(await f.raw())
  delete again.model
  await writeFile(f.config, JSON.stringify(again))
  await (await f.read()).save(null)
  assert.deepEqual(JSON.parse(await f.raw()), again)
})

test('never mix restored URLs and external credentials or external URLs and restored credentials', async (t) => {
  const f = await fixture(t, JSON.stringify(protectedConfig))
  await (await f.read()).save(custom, 'one')
  const managed = await f.raw()
  const backup = await readFile(await f.record(), 'utf8')
  for (const key of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_CUSTOM_HEADERS',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_USE_VERTEX',
    'apiKeyHelper',
  ]) {
    const external = JSON.parse(managed)
    const target = key === 'apiKeyHelper' ? external : external.env
    target[key] = 'external-edit'
    const raw = JSON.stringify(external)
    await writeFile(f.config, raw)
    const state = await f.read()
    assert.equal(state.changed, true)
    for (const next of [null, { model: 'other' }, custom])
      await assert.rejects(state.save(next), { status: 409 })
    assert.equal(await f.raw(), raw)
    assert.equal(await readFile(await f.record(), 'utf8'), backup)
  }
  await writeFile(f.config, managed)
  await (await f.read()).save(null)
  assert.deepEqual(JSON.parse(await f.raw()), protectedConfig)
  await assert.rejects((await f.read()).save({ ANTHROPIC_BASE_URL: 'https://new.invalid' }), { status: 422 })
})

test('native model saves reject stale file and backup snapshots and concurrent writes', async (t) => {
  const f = await fixture(t, '{}')
  const stale = await f.read()
  await writeFile(f.config, '{"model":"external"}')
  await assert.rejects(stale.save(custom), { status: 409 })
  assert.equal(await f.raw(), '{"model":"external"}')
  const a = await f.read(),
    b = await f.read()
  const writes = await Promise.allSettled([a.save({ model: 'one' }), b.save({ model: 'two' })])
  assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(writes.filter((r) => r.status === 'rejected' && r.reason.status === 409).length, 1)
  const snapshot = await f.read()
  const before = await f.raw()
  const path = await f.record()
  await writeFile(path, (await readFile(path, 'utf8')) + '\n')
  await assert.rejects(snapshot.save(null), { status: 409 })
  assert.notEqual((await f.read()).revision, snapshot.revision)
  assert.equal(await f.raw(), before)
})

test('invalid input, corrupted or exposed backups and linked paths fail closed without leaking data', async (t) => {
  const f = await fixture(t)
  for (const input of [
    '',
    ' ',
    '{"model":"private-secret"',
    '{"model":12}',
    '{"env":"private-secret"}',
    '{"env":{"ANTHROPIC_API_KEY":false}}',
    '{"model":"private-secret","model":"other"}',
  ]) {
    await writeFile(f.config, input)
    await assert.rejects(f.read(), (e) => e instanceof Error && !e.message.includes('private-secret'))
    assert.equal(await f.raw(), input)
  }
  await writeFile(f.config, '{}')
  const ready = await f.read()
  for (const input of [
    {},
    { model: 'x', unknown: '' },
    { env: 'x' },
    JSON.parse('{"model":"ok","__proto__":"private-secret"}'),
    { model: 'bad\0data' },
  ]) {
    await assert.rejects(ready.save(input), { status: 422 })
  }
  assert.equal(await f.raw(), '{}')
  await ready.save(custom, 'one')
  const current = await f.raw()
  const path = await f.record()
  await chmod(path, 0o644)
  await assert.rejects(f.read(), { status: 403 })
  await chmod(path, 0o600)
  await writeFile(path, '{"private-secret":1}')
  await assert.rejects(f.read(), (e) => e instanceof Error && !e.message.includes('private-secret'))
  await rm(path)
  await symlink(f.config, path)
  await assert.rejects(f.read(), { status: 422 })
  assert.equal(await f.raw(), current)
})

test('if the JSON write fails after staging the private backup the original backup is restored', async (t) => {
  const f = await fixture(t, '{}')
  await (await f.read()).save({ model: 'first' })
  const current = await f.read()
  const path = await f.record()
  const previous = await readFile(path, 'utf8')
  const large = '{"model":"first","other":"' + 'x'.repeat(4 * 1024 * 1024 - 48) + '"}'
  await writeFile(f.config, large)
  const full = await f.read()
  assert.notEqual(full.revision, current.revision)
  await assert.rejects(full.save(custom, 'two'), { status: 413 })
  assert.equal(await readFile(path, 'utf8'), previous)
  assert.equal(await f.raw(), large)
})
