import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'
import express from 'express'
import { registerFiles } from '../server/files'
import { TurnChanges } from '../server/turnChanges'
import type { FileDiff, FilePreview, FileSearch, FileTree, GitBranches, GitSummary } from '../shared/files'

const example = 'src/example 中文.ts'

async function workspace(t: TestContext, guard?: Parameters<typeof registerFiles>[2]) {
  const repo = await mkdtemp(join(tmpdir(), 'cc-files-'))
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 3 }))
  const dir = 'sub 项目'
  const root = join(repo, dir)
  await mkdir(join(root, 'src'), { recursive: true })
  const write = (path: string, text: string | Buffer) => writeFile(join(root, path), text)
  await write(example, 'before\n')
  await write('.env.production', 'private')
  await write('src/.env', 'private')

  const app = express()
  app.use(express.json())
  registerFiles(
    app,
    async (project) => {
      assert.equal(project, 'fixture')
      return root
    },
    guard,
  )
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port + '/api/files/'
  async function get<T>(
    endpoint: string,
    path = '',
    status = 200,
    q = '',
    extra: Record<string, string> = {},
  ): Promise<T> {
    const url = base + endpoint + '?' + new URLSearchParams({ project: 'fixture', path, q, ...extra })
    const res = await fetch(url)
    assert.equal(res.status, status, endpoint + ' ' + path)
    return res.json()
  }
  const git = (...args: string[]) =>
    promisify(execFile)('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: repo,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  async function change(branch: string, expectedHead: string, remote = false, status = 200) {
    const res = await fetch(base + 'switch-branch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'fixture', branch, expectedHead, remote }),
    })
    const data = await res.json()
    assert.equal(res.status, status, JSON.stringify(data))
    return data as GitSummary & { error?: string }
  }
  async function commit(...paths: string[]) {
    await git('add', '--all', '--', ...paths)
    await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  }
  const branches = () => get<GitBranches>('branches')
  return { dir, root, repo, write, get, git, commit, branches, change }
}

test('文件树与搜索过滤隐藏凭证和符号链接，限制预览范围与大小', async (t) => {
  const { root, write, get } = await workspace(t)
  await write('src/binary', Buffer.from([0, 1]))
  await mkdir(join(root, '.claude-code-desk'))
  await write('.claude-code-desk/providers.json', 'private')
  await write('large.txt', 'abc\n'.repeat(50000))
  await symlink(root, join(root, 'loop'))
  await symlink(join(root, '.env.production'), join(root, 'shortcut'))
  const tree = await get<FileTree>('tree')
  assert.deepEqual(
    tree.entries.map((x) => x.name),
    ['src', 'large.txt'],
  )
  const results = await get<FileSearch>('search', '', 200, '中文')
  assert.deepEqual(results.files, [example])
  assert.deepEqual((await get<FileSearch>('search', '', 200, './src/exam')).files, [example])
  assert.deepEqual((await get<FileSearch>('search', '', 200, 'loop/src/')).files, [])
  assert.deepEqual((await get<FileSearch>('search')).files.sort(), ['large.txt', 'src/binary', example])
  assert.equal((await get<FilePreview>('preview', example)).content, 'before\n')
  assert.equal((await get<FilePreview>('preview', 'src/binary')).kind, 'binary')
  assert.equal((await get<FilePreview>('preview', 'large.txt')).truncated, true)
  for (const path of [
    '../some',
    '.claude-code-desk/providers.json',
    '/etc/passwd',
    'src/.env',
    '.env.production',
    'loop/' + example,
    'shortcut',
    'C:\\Windows\\test',
  ]) {
    await get('preview', path, 403)
  }
  await get('tree', 'loop', 403)
})

test('Git 子目录内显示暂存、未暂存、新增和删除的变更，不透出敏感文件', async (t) => {
  const { dir, root, write, git, get } = await workspace(t)
  assert.equal((await get<GitSummary>('git')).branch, null)
  await git('init', '-q', '-b', 'main')
  await git('add', '--', dir + '/' + example, dir + '/src/.env')
  await write(example, 'after\n')
  await write('src/.env', 'changed')
  await write('new.txt', 'new file\n')
  const summary = await get<GitSummary>('git')
  assert.equal(summary.branch, 'main')
  assert(summary.changes.some((x) => x.path === example && x.staged && x.unstaged))
  assert(!summary.changes.some((x) => x.path.includes('.env')))
  const diff = await get<FileDiff>('diff', example)
  assert.equal(diff.sections.length, 2)
  assert(diff.sections[0].text.includes('+before'))
  assert(diff.sections[1].text.includes('+after'))
  assert.equal((await get<FileDiff>('diff', 'new.txt')).sections[0].text, '+new file')
  assert.equal((await get<FileDiff>('diff', 'src')).sections.length, 0)
  await get('diff', 'src/.env', 403)
  await unlink(join(root, example))
  assert((await get<FileDiff>('diff', example)).sections[1].text.includes('-before'))
})

test('列出本地分支、未提交初始分支与分离头，切换后更新文件索引且不触发钩子', async (t) => {
  const { repo, write, git, get, commit, branches, change } = await workspace(t)
  await get('branches', '', 404)
  await git('init', '-q', '-b', 'main')
  const initial = await branches()
  assert.equal(initial.current, 'main')
  assert.equal(initial.dirty, true)
  assert.equal(initial.subdirectory, true)
  assert.deepEqual(initial.branches, [{ name: 'main', remote: false }])
  await commit()
  await git('branch', 'main-copy')
  await git('switch', '-qc', 'feature/中文')
  await write('new.txt', 'new')
  await commit()
  await git('switch', '-q', 'main')
  const { head, branches: list, dirty } = await branches()
  assert.equal(dirty, false)
  assert.deepEqual(
    list.map((b) => b.name),
    ['feature/中文', 'main', 'main-copy'],
  )
  await writeFile(join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\ntouch hook-ran\n', { mode: 0o700 })
  assert.deepEqual((await get<FileSearch>('search')).files, [example])
  assert.equal((await change('main-copy', head)).branch, 'main-copy')
  await change('feature/中文', head, false, 409)
  const next = await change('feature/中文', (await branches()).head)
  assert.equal(next.branch, 'feature/中文')
  assert((await get<FileSearch>('search')).files.includes('new.txt'))
  assert.equal((await branches()).dirty, false)
  await git('switch', '--detach', '-q')
  const detached = await branches()
  assert.equal(detached.current, null)
  assert.equal((await change('main', detached.head)).branch, 'main')
})

test('远端分支只读取现有引用，创建跟踪分支或切换到已跟踪的本地分支，拒绝同名冲突', async (t) => {
  const { git, commit, branches, change } = await workspace(t)
  await git('init', '-q', '-b', 'main')
  await commit()
  await git('remote', 'add', 'origin', 'https://example.invalid/private.git')
  await git('update-ref', 'refs/remotes/origin/feature/topic', 'HEAD')
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature/topic')
  const { head, branches: list } = await branches()
  assert.deepEqual(
    list.map((b) => b.name),
    ['main', 'origin/feature/topic', 'origin/main'],
  )
  assert.equal(list[1].localName, 'feature/topic')
  assert(list[2].blocked)
  await change('origin/main', head, true, 409)
  assert.equal((await change('origin/feature/topic', head, true)).branch, 'feature/topic')
  await git('branch', '-m', 'renamed')
  await git('switch', '-q', 'main')
  const after = await branches()
  assert.equal(after.branches.find((b) => b.name === 'renamed')?.upstream, 'origin/feature/topic')
  assert.equal(after.branches.find((b) => b.name === 'origin/feature/topic')?.localName, 'renamed')
  assert.equal((await change('origin/feature/topic', after.head, true)).branch, 'renamed')
})

test('切换分支保留不冲突的改动，不覆盖受跟踪、被忽略文件，也不接受任意 Git 参数', async (t) => {
  const { dir, repo, root, write, git, commit, branches, change } = await workspace(t)
  await git('init', '-q', '-b', 'main')
  await write('.gitignore', 'ignored.txt\n')
  await commit()
  await git('switch', '-qc', 'other')
  await write(example, 'target')
  await write('ignored.txt', 'target')
  await git('add', '-f', '--', dir + '/ignored.txt')
  await commit()
  await git('switch', '-q', 'main')
  const clean = await branches()
  for (const branch of ['--discard-changes', 'HEAD', '@']) await change(branch, clean.head, false, 422)
  for (const branch of ['main~1', '@{-1}', 'missing']) await change(branch, clean.head, false, 409)
  await writeFile(join(repo, '.env'), 'outside')
  assert((await branches()).dirty)
  await change('other', clean.head, false, 409)
  await write(example, 'mine')
  const { head } = await branches()
  await change('other', head, false, 409)
  assert.equal(await readFile(join(root, example), 'utf8'), 'mine')
  await write(example, 'before\n')
  await write('ignored.txt', 'private')
  await change('other', head, false, 409)
  assert.equal(await readFile(join(root, 'ignored.txt'), 'utf8'), 'private')
  await unlink(join(root, 'ignored.txt'))
  await write('staged.txt', 'staged')
  await git('add', '--', dir + '/staged.txt')
  await write('staged.txt', 'unstaged')
  const switched = await change('other', head)
  assert.equal(switched.branch, 'other')
  assert(switched.changes.some((f) => f.path === 'staged.txt' && f.staged && f.unstaged))
  assert.equal(await readFile(join(repo, '.env'), 'utf8'), 'outside')
})

test('以工作树根目录协调切换，拒绝运行中任务、其他工作树占用和未完成的 Git 操作', async (t) => {
  let busy = true
  const { repo, git, commit, branches, change } = await workspace(t, async (path, action) => {
    assert.equal(path, await realpath(repo))
    if (busy) throw Object.assign(new Error('任务运行中'), { status: 409 })
    return action()
  })
  await git('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'README.md'), 'root')
  await commit('README.md')
  await git('branch', 'without-project')
  await commit()
  await git('branch', 'other')
  await git('worktree', 'add', '-q', '-b', 'taken', join(repo, '.git', 'extra'))
  const { head, branches: list } = await branches()
  assert(list.find((b) => b.name === 'taken')?.occupied)
  assert.equal((await change('other', head, false, 409)).error, '任务运行中')
  busy = false
  await change('taken', head, false, 409)
  assert.match((await change('without-project', head, false, 409)).error ?? '', /项目目录/)
  await writeFile(join(repo, '.git', 'BISECT_START'), 'main')
  await change('other', head, false, 409)
  assert.equal((await branches()).current, 'main')
})

test('本轮快照只显示确认过的操作，不混入后续修改，限定路径并重新核验链接', async (t) => {
  const { root, write, get } = await workspace(t)
  const changes = new TurnChanges(root)
  await write(example, 'after\n')
  changes.tool('1', 'Edit', { file_path: example })
  changes.result('1', false, { originalFile: 'before\n', oldString: 'before', newString: 'after' })
  const [{ snapshot }] = changes.summary()
  assert(snapshot)
  assert.equal(changes.summary()[0].snapshot, snapshot)
  await write(example, 'after again\n')
  const diff = await get<FileDiff>('diff', example, 200, '', { snapshot })
  assert.equal(diff.sections[0].kind, 'turn')
  assert.match(diff.sections[0].text, /-before\n\+after\n/)
  assert.doesNotMatch(diff.sections[0].text, /again/)
  const live = await get<FilePreview>('preview', example)
  assert.notEqual(live.revision, diff.revision)
  assert.equal((await get<{ revision: string }>('version', example)).revision, live.revision)
  await get('diff', 'other', 410, '', { snapshot })
  await get('diff', example, 410, '', { snapshot: 'unknown' })
  await unlink(join(root, example))
  await symlink(root, join(root, example))
  await get('diff', example, 403, '', { snapshot })
  await get('version', example, 403)
})

test('审批预览区分安全的新文件和不可访问的目标', async (t) => {
  const { root, get } = await workspace(t)
  const query = { approval: '1' }
  await symlink(root, join(root, 'loop'))
  assert.deepEqual(await get('preview', 'new/dir/file.ts', 200, '', query), { kind: 'missing' })
  assert.equal((await get<FilePreview>('preview', example, 200, '', query)).content, 'before\n')
  await get('preview', 'new/.env', 403, '', query)
  await get('preview', 'loop/no.ts', 403, '', query)
  await get('preview', 'new/dir/file.ts', 404)
})

test('长新建文件保留本轮总量，预览标明截断，凭证和链接不发快照', async (t) => {
  const { root, write, get } = await workspace(t)
  const changes = new TurnChanges(root)
  const content = 'line\n'.repeat(4500)
  await write('big.ts', content)
  await symlink(join(root, 'big.ts'), join(root, 'link.ts'))
  for (const path of ['big.ts', 'src/.env', 'link.ts']) {
    changes.tool(path, 'Write', { file_path: path })
    changes.result(path, false, { type: 'create', content })
  }
  const summary = changes.summary()
  assert.deepEqual(
    summary.map((item) => item.path),
    ['big.ts', 'link.ts'],
  )
  assert.equal(summary[0].additions, 4500)
  assert.equal(summary[1].snapshot, undefined)
  const { snapshot } = summary[0]
  assert(snapshot)
  const patch = await get<FileDiff>('diff', 'big.ts', 200, '', { snapshot })
  assert.match(patch.sections[0].text, /@@ -0,0 \+1,4500 @@/)
  assert(patch.sections[0].truncated)
})
