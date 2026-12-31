import assert from 'node:assert/strict'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  patchInstructions,
  readInstructions,
  readNativeFile,
  restoreNativeFile,
  writeNativeFile,
} from './nativeFiles.ts'

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cc-native-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const relative = '.claude/settings.json'

test('native files distinguish absent and empty, create private paths and retain existing modes', async (t) => {
  const dir = await temporary(t)
  const root = join(dir, 'missing', 'config')
  const file = join(root, relative)
  const missing = await readNativeFile(root, relative)
  assert.equal(missing.exists, false)
  assert.equal(missing.text, '')
  assert.deepEqual(await readdir(dir), [])
  await writeNativeFile(root, relative, missing.revision, '')
  const empty = await readNativeFile(root, relative)
  assert.equal(empty.exists, true)
  assert.equal(empty.text, '')
  assert.notEqual(empty.revision, missing.revision)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal((await stat(join(root, '.claude'))).mode & 0o777, 0o700)
  await chmod(file, 0o640)
  await assert.rejects(writeNativeFile(root, relative, empty.revision, 'invalid'), { status: 409 })
  const now = await readNativeFile(root, relative)
  const saved = '\ufeff{"language":"中文 🥇"}\r\n'
  await writeNativeFile(root, relative, now.revision, saved)
  assert.equal((await stat(file)).mode & 0o777, 0o640)
  assert.equal((await readNativeFile(root, relative)).text, saved)
  assert.deepEqual(await readdir(join(root, '.claude')), ['settings.json'])
})

test('native saves check external edits and reject stale simultaneous writes without replacing newer data', async (t) => {
  const root = await temporary(t)
  const name = 'CLAUDE.md'
  const file = join(root, name)
  const missing = await readNativeFile(root, name)
  await writeFile(file, 'initial')
  await assert.rejects(writeNativeFile(root, name, missing.revision, 'replaced'), { status: 409 })
  const stale = await readNativeFile(root, name)
  await writeFile(file, 'different')
  await assert.rejects(writeNativeFile(root, name, stale.revision, 'old'), { status: 409 })
  assert.equal(await readFile(file, 'utf8'), 'different')
  const current = await readNativeFile(root, name)
  const handle = await open(file, 'r')
  try {
    const writes = await Promise.allSettled(
      ['first', 'second'].map((text) => writeNativeFile(root, name, current.revision, text)),
    )
    assert.equal(writes.filter((w) => w.status === 'fulfilled').length, 1)
    assert.equal(writes.filter((w) => w.status === 'rejected' && w.reason.status === 409).length, 1)
    assert.equal(await handle.readFile('utf8'), 'different')
    assert.match(await readFile(file, 'utf8'), /^(first|second)$/)
  } finally {
    await handle.close()
  }
  assert.deepEqual(await readdir(root), [name])
})

test('a partial save can roll back new files and edits but cannot discard newer changes', async (t) => {
  const root = await temporary(t)
  const original = await readNativeFile(root, relative)
  await writeNativeFile(root, relative, original.revision, 'created')
  const created = await readNativeFile(root, relative)
  await writeNativeFile(root, relative, created.revision, 'edited')
  await assert.rejects(restoreNativeFile(root, relative, 'created', original), { status: 409 })
  assert.equal((await readNativeFile(root, relative)).text, 'edited')
  await restoreNativeFile(root, relative, 'edited', created)
  assert.deepEqual(await readNativeFile(root, relative), created)
  await assert.rejects(restoreNativeFile(root, relative, 'edited', created), { status: 409 })
  await restoreNativeFile(root, relative, 'created', original)
  assert.deepEqual(await readNativeFile(root, relative), original)
})

test('unsafe paths, directory and file links, hardlinks and non-regular files are never followed', async (t) => {
  const root = await temporary(t)
  const external = await temporary(t)
  const secret = join(external, 'settings.json')
  await writeFile(secret, 'not to be exposed')
  for (const name of ['../settings.json', 'a/../b', '/tmp/example', 'x\\..\\file', 'a//b', './settings.json']) {
    await assert.rejects(readNativeFile(root, name), { status: 422 })
  }
  const check = async (path: string, name: string) => {
    await assert.rejects(readNativeFile(path, name), { status: 422 })
    await assert.rejects(writeNativeFile(path, name, '', 'replaced'), { status: 422 })
  }
  const parent = join(root, '.claude')
  await symlink(external, parent, 'dir')
  await check(root, relative)
  await check(parent, 'settings.json')
  await rm(parent)
  await mkdir(parent)
  const file = join(root, relative)
  await symlink(secret, file)
  await check(root, relative)
  await rm(file)
  await link(secret, file)
  await check(root, relative)
  await rm(file)
  await mkdir(file)
  await check(root, relative)
  assert.equal(await readFile(secret, 'utf8'), 'not to be exposed')
})

test('native settings reject binary, invalid UTF-8 and oversized text without disclosing file data', async (t) => {
  const dir = await temporary(t)
  const name = 'settings.json'
  const path = join(dir, name)
  const missing = await readNativeFile(dir, name)
  const large = 'x'.repeat(4 * 1024 * 1024 + 1)
  await assert.rejects(writeNativeFile(dir, name, missing.revision, large), { status: 413 })
  await assert.rejects(writeNativeFile(dir, name, missing.revision, 'bad\ud800'), { status: 422 })
  await writeFile(path, large)
  await assert.rejects(readNativeFile(dir, name), { status: 413 })
  for (const bytes of [Buffer.from([0xc3, 0x28]), Buffer.from('secret\0key')]) {
    await writeFile(path, bytes)
    await assert.rejects(
      readNativeFile(dir, name),
      (e) => e instanceof Error && !e.message.includes(dir) && !e.message.includes('secret'),
    )
    assert.deepEqual(await readFile(path), bytes)
  }
})

test('managed instructions round-trip only the owned block and preserve all pre-existing Markdown bytes', () => {
  for (const source of [
    '',
    'no ending newline',
    '# Notes\n',
    '\ufeff# Notes\r\n\r\n',
    '\n\n',
    '<!-- other -->\n',
    'legacy\r',
  ]) {
    assert.equal(readInstructions(source), undefined)
    assert.equal(patchInstructions(source, null), source)
    const written = patchInstructions(source, 'first\n\n中文\n')
    assert.equal(readInstructions(written), 'first\n\n中文\n')
    assert.ok(written.startsWith(source))
    if (source.includes('\r\n')) assert.doesNotMatch(written, /(?<!\r)\n/)
    const updated = patchInstructions(written, 'second')
    assert.equal(readInstructions(updated), 'second')
    assert.equal(updated, patchInstructions(source, 'second'))
    assert.equal(patchInstructions(updated, null), source)
    assert.equal(patchInstructions(updated, '  '), source)
  }
})

test('ambiguous or injected instruction markers are rejected without exposing adjacent notes', () => {
  const block = patchInstructions('', 'example')
  for (const text of [
    block + block,
    block + 'private',
    block.replace(':start', ':broken'),
    block.split('\n')[0],
    block.replace('example', block),
  ]) {
    assert.throws(() => patchInstructions(text, null), { status: 409 })
    assert.throws(() => readInstructions(text), { status: 409 })
  }
  for (const value of [
    block,
    'hello\n<!-- ccdesk:instructions:end -->',
    '<!--CCDESK:instructions:START-->',
    'example\0',
  ]) {
    assert.throws(() => patchInstructions('private', value), { status: 422 })
  }
})
