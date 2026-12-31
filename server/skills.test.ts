import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import express, { type ErrorRequestHandler } from 'express'
import type { SkillDetail, SkillList, SkillPreview, SkillSourceInfo } from '../shared/skills'

const [major, minor] = process.versions.node.split('.').map(Number)
const skip = major < 22 || (major === 22 && minor < 20)

test('skills · isolated real copy installs, settings, updates and removals', { skip }, async (t) => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'desk-skills-')))
  const workspace = join(sandbox, 'project')
  const user = join(sandbox, 'user')
  const config = join(sandbox, 'user-config')
  const source = join(sandbox, 'source')
  await Promise.all([workspace, user, config, source].map((dir) => mkdir(dir)))
  const original = { ...process.env }
  const variables = {
    HOME: user,
    USERPROFILE: user,
    CLAUDE_CONFIG_DIR: config,
    XDG_CONFIG_HOME: join(user, '.config'),
    XDG_STATE_HOME: join(user, '.local', 'state'),
    SKILLS_NO_CONFIG: '1',
    DISABLE_TELEMETRY: '1',
  }
  Object.assign(process.env, variables)
  t.after(async () => {
    for (const key of Object.keys(variables)) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    await rm(sandbox, { recursive: true, force: true })
  })
  const { registerSkills } = await import('./skills.ts')
  const app = express()
  app.use(express.json())
  const changes: boolean[] = []
  registerSkills(
    app,
    (_, global) => changes.push(global),
    async (id) => (id === 'test' ? workspace : user),
  )
  app.use(((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message })) satisfies ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  async function post<T = { ok: boolean }>(action: string, input: object = {}, status = 200): Promise<T> {
    const res = await fetch(
      'http://127.0.0.1:' + (address as { port: number }).port + '/api/skills/' + action,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'test', ...input }),
      },
    )
    const body = await res.text()
    assert.equal(res.status, status, action + ' ' + body)
    return JSON.parse(body)
  }
  async function fixture(name: string, content = 'Contents') {
    await mkdir(join(source, name), { recursive: true })
    await writeFile(
      join(source, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Example ${name}\n---\n${content}\n`,
    )
  }
  await fixture('alpha')
  await fixture('beta')
  await writeFile(join(source, 'alpha', 'example.py'), 'print("hello")')
  const projectDir = join(workspace, '.claude', 'skills')
  const alpha = { name: 'alpha', scope: 'project' }
  const beta = { name: 'beta', scope: 'global' }
  const getSource = () => post<SkillSourceInfo>('source', { source })
  const preview = (id: string, names = ['alpha'], scope = 'project', status = 200) =>
    post<SkillPreview>('preview', { id, names, scope }, status)
  const current = () => post<SkillList>('list')

  await t.test(
    'preview only selected files, no writes on cancellation, reject stale or cross-project tokens',
    async () => {
      assert.deepEqual((await current()).skills, [])
      const found = await getSource()
      assert.deepEqual(found.skills.map((item) => item.name).sort(), ['alpha', 'beta'])
      await preview(found.id, [], 'project', 422)
      await preview(found.id, ['*'], 'project', 422)
      await preview(found.id, ['../escape'], 'project', 422)
      const first = await preview(found.id, ['alpha', 'beta'])
      assert.equal(first.skills.length, 2)
      const second = await preview(found.id)
      assert.match(second.skills[0].content, /Example alpha/)
      assert.ok(second.skills[0].warnings.some((w) => w.includes('脚本')))
      await post('install', { id: first.id }, 409)
      await post('install', { id: second.id, project: 'other' }, 409)
      await post('discard', { id: found.id })
      await post('install', { id: second.id }, 409)
      assert.deepEqual(await readdir(workspace), [])
      assert.equal(changes.length, 0)
    },
  )
  await t.test('local source changes between preview and apply fail closed', async () => {
    const plan = await preview((await getSource()).id)
    await fixture('alpha', 'Content changed')
    await post('install', { id: plan.id }, 409)
    assert.deepEqual(await readdir(workspace), [])
  })
  await t.test('project install, disabled entries, local override and file diff', async () => {
    const plan = await preview((await getSource()).id)
    await post('install', { id: plan.id })
    await post('install', { id: plan.id }, 409)
    assert.deepEqual(await readdir(projectDir), ['alpha'])
    const row = (await current()).skills[0]
    assert.equal(row.managed, true)
    assert.equal(row.modified, false)
    assert.equal(row.description, 'Example alpha')
    assert.equal(row.source, source)
    const shown = await post<SkillDetail>('detail', alpha)
    assert.ok(shown.files.some((file) => file.path === 'example.py'))
    const settings = join(workspace, '.claude', 'settings.local.json')
    await writeFile(settings, JSON.stringify({ keep: true, skillOverrides: { other: 'off' } }))
    await post('visibility', { ...alpha, visibility: 'off' })
    assert.equal((await current()).skills[0].visibility, 'off')
    assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), {
      keep: true,
      skillOverrides: { other: 'off', alpha: 'off' },
    })
    await post('visibility', { ...alpha, visibility: 'user-invocable-only' })
    assert.equal((await current()).skills[0].visibility, 'user-invocable-only')
    const unchanged = await post<SkillPreview>('check', alpha)
    assert.equal(unchanged.unchanged, true)
    await post('discard', { id: unchanged.id })
    await fixture('alpha', 'Replacement')
    const updated = await post<SkillPreview>('check', alpha)
    assert.equal(updated.unchanged, false)
    assert.match(updated.skills[0].files.find((file) => file.path === 'SKILL.md')!.diff!, /\+Replacement/)
    await post('install', { id: updated.id })
    assert.match(await readFile(join(projectDir, 'alpha', 'SKILL.md'), 'utf8'), /Replacement/)
    assert.deepEqual(changes, [false, false, false, false])
  })
  await t.test('global install respects custom config and cannot delete modified local files', async () => {
    const plan = await preview((await getSource()).id, ['beta'], 'global')
    assert.equal(plan.target, join(config, 'skills'))
    await post('install', { id: plan.id })
    assert.equal(changes.at(-1), true)
    assert.equal((await current()).skills.length, 2)
    const notes = join(config, 'skills', 'beta', 'notes.md')
    await writeFile(notes, 'locally added')
    assert.equal((await current()).skills[1].modified, true)
    await post('remove', beta, 409)
    await post('check', beta, 409)
    await rm(notes)
    await post('remove', beta)
    assert.deepEqual(await readdir(join(config, 'skills')), [])
    assert.equal(changes.at(-1), true)
  })
  await t.test('stale lock or a newly created destination cancels the whole batch', async () => {
    await fixture('gamma')
    const batch = async () => preview((await getSource()).id, ['beta', 'gamma'])
    const lock = join(workspace, 'skills-lock.json')
    const initial = await readFile(lock, 'utf8')
    const stale = await batch()
    await writeFile(lock, initial + '\n')
    await post('install', { id: stale.id }, 409)
    assert.equal(await readFile(lock, 'utf8'), initial + '\n')
    const conflict = await batch()
    const occupied = join(projectDir, 'gamma')
    await mkdir(occupied)
    await writeFile(join(occupied, 'notes'), 'user edit')
    await post('install', { id: conflict.id }, 409)
    assert.equal(await readFile(join(occupied, 'notes'), 'utf8'), 'user edit')
    assert.deepEqual((await readdir(projectDir)).sort(), ['alpha', 'gamma'])
    await rm(occupied, { recursive: true })
    const ready = await batch()
    await post('install', { id: ready.id })
    assert.deepEqual((await readdir(projectDir)).sort(), ['alpha', 'beta', 'gamma'])
    await post('remove', { ...alpha, name: 'gamma' })
    await post('remove', { ...alpha, name: 'beta' })
    assert.deepEqual(await readdir(projectDir), ['alpha'])
  })
  await t.test('never replace invalid local settings or write through a settings link', async () => {
    const settings = join(workspace, '.claude', 'settings.local.json')
    const original = await readFile(settings, 'utf8')
    await writeFile(settings, '{malformed')
    await post('visibility', { ...alpha, visibility: 'on' }, 422)
    assert.equal(await readFile(settings, 'utf8'), '{malformed')
    await rm(settings)
    const target = join(user, 'private')
    await writeFile(target, '{}')
    await symlink(target, settings)
    await post('visibility', { ...alpha, visibility: 'off' }, 422)
    assert.equal(await readFile(target, 'utf8'), '{}')
    await rm(settings)
    await writeFile(settings, original)
  })
  await t.test('warn before installing a personal skill that shadows a project command', async () => {
    const plan = await preview((await getSource()).id, ['alpha'], 'global')
    assert.ok(plan.skills[0].warnings.some((text) => text.includes('优先使用个人技能')))
    await post('discard', { id: plan.id })
  })
  await t.test('protect hand-written skills and refuse links or credentials', async () => {
    await mkdir(join(projectDir, 'external'))
    await writeFile(join(projectDir, 'external', 'SKILL.md'), 'Hand-written skill')
    assert.equal((await current()).skills.find((skill) => skill.name === 'external')?.managed, false)
    await post('remove', { ...alpha, name: 'external' }, 409)
    await post('source', { source: 'https://user:pw@example.com/skill.git' }, 422)
    await symlink(source, join(projectDir, 'alias'))
    const linked = await post<SkillDetail>('detail', { ...alpha, name: 'alias' })
    assert.deepEqual(linked.files, [])
    assert.match(linked.content, /未读取/)
    await post('visibility', { ...alpha, name: 'alias', visibility: 'off' })
    await post('remove', { ...alpha, name: 'alias' }, 409)
    await symlink(join(source, 'alpha', 'SKILL.md'), join(source, 'beta', 'link'))
    await preview((await getSource()).id, ['beta'], 'project', 422)
    await post('remove', alpha)
    assert.equal(
      (await current()).skills.some((skill) => skill.name === 'alpha'),
      false,
    )
    assert.equal(await readFile(join(projectDir, 'external', 'SKILL.md'), 'utf8'), 'Hand-written skill')
  })
})
