import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { GitBranch, GitBranches } from '../shared/files'

const run = promisify(execFile)
const heads = 'refs/heads/'
const remotes = 'refs/remotes/'

export class GitError extends Error {
  constructor(
    message: string,
    public status = 409,
  ) {
    super(message)
  }
}

// All paths are relative to the authorized workspace, even when this server
// inherits Git's environment from a parent process.
export async function git(root: string, args: string[]) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
  }
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_NAMESPACE',
  ])
    delete env[key]
  const switching = args[0] === 'switch'
  try {
    const { stdout } = await run(
      'git',
      [
        '--no-optional-locks',
        '--literal-pathspecs',
        '--no-pager',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotePath=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: root, timeout: switching ? 0 : 8000, maxBuffer: 16 * 1024 * 1024, env },
    )
    return stdout
  } catch (error) {
    // Never return raw stderr: Git may include sensitive paths or remote URLs.
    const message = String((error as { stderr?: string }).stderr ?? '')
    if (!switching && message.includes('not a git repository')) return null
    if (switching) {
      if (/overwritten|would be removed|not uptodate|local changes/i.test(message))
        throw new GitError('切换会覆盖本地文件，请先提交或备份相关文件。')
      if (/worktree|already (?:used|checked out)/i.test(message))
        throw new GitError('该分支已在其他工作树中检出。')
      if (/merge|rebase|resolve|conflict/i.test(message))
        throw new GitError('请先处理冲突或完成当前 Git 操作。')
      throw new GitError('无法切换分支，请刷新列表并检查仓库状态。')
    }
    throw new GitError('无法读取 Git 数据，请检查仓库状态或在终端中查看。', 422)
  }
}

export async function worktreeRoot(cwd: string) {
  const path = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (!path) throw new GitError('当前目录没有 Git 仓库。', 404)
  const root = await realpath(path.replace(/\n$/, ''))
  if (root !== cwd && !cwd.startsWith(root.endsWith(sep) ? root : root + sep))
    throw new GitError('工作树与当前项目不匹配。', 403)
  return root
}

function remoteBranch(
  name: string,
  names: string[],
  locals: Map<string, GitBranch>,
  tracking: Map<string, GitBranch[]>,
) {
  const row: GitBranch = { name, remote: true }
  const remote = names.find((prefix) => name.startsWith(prefix + '/'))
  const candidate = remote && name.slice(remote.length + 1)
  const matches = tracking.get(name) ?? []
  const local =
    matches.find((entry) => entry.name === candidate) ?? (matches.length === 1 ? matches[0] : undefined)
  if (local) {
    row.localName = local.name
    if (local.occupied) row.occupied = true
  } else if (matches.length) row.blocked = '多个本地分支跟踪此分支，请直接选择本地分支。'
  else if (!candidate) row.blocked = '未找到对应的远端配置。'
  else if (locals.has(candidate)) row.blocked = '本地已有同名分支且未跟踪此远端，请选择本地分支。'
  else if (!validName(candidate)) row.blocked = '该远端分支需要在 Git 中指定本地名称。'
  else row.localName = candidate
  return row
}

const validName = (name: string) => !!name && !/^(?:-|HEAD$|@$)|[\x00-\x20\x7f\ufffd]/.test(name)

export async function readBranches(cwd: string, root: string): Promise<GitBranches> {
  const [status, refs, remoteNames] = await Promise.all([
    git(root, [
      'status',
      '--porcelain=v2',
      '-z',
      '--branch',
      '--no-ahead-behind',
      '--no-renames',
      '--untracked-files=normal',
    ]),
    // Only expose the occupancy bit. The other worktree's path stays private.
    git(root, [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(upstream)%00%(symref)%00%(if)%(worktreepath)%(then)busy%(end)',
      heads,
      remotes,
    ]),
    git(root, ['remote']),
  ])
  if (!status || refs === null || remoteNames === null) throw new GitError('当前目录没有 Git 仓库。', 404)
  const entries = status.split('\0')
  const branch = entries.find((s) => s.startsWith('# branch.head '))?.slice('# branch.head '.length)
  if (!branch) throw new GitError('无法读取当前分支。')
  const current = branch === '(detached)' ? null : branch
  const dirty = entries.some((s) => s && !s.startsWith('# '))
  const names = remoteNames
    .split('\n')
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const head = createHash('sha256')
    .update(
      JSON.stringify([root, current, entries.find((s) => s.startsWith('# branch.oid ')), dirty, names, refs]),
    )
    .digest('hex')
  const locals = new Map<string, GitBranch>()
  const tracking = new Map<string, GitBranch[]>()
  const remoteRefs: string[] = []
  for (const record of refs.split('\n')) {
    const [ref, , upstream, alias, busy] = record.split('\0')
    if (!ref || alias) continue
    if (ref.startsWith(remotes)) {
      remoteRefs.push(ref.slice(remotes.length))
      continue
    }
    const name = ref.slice(heads.length)
    const row: GitBranch = { name, remote: false }
    if (busy && name !== current) row.occupied = true
    if (!validName(name)) row.blocked = '请在 Git 中管理此名称的分支。'
    if (upstream) row.upstream = upstream.replace(/^refs\/(?:remotes|heads)\//, '')
    if (upstream.startsWith(remotes) && row.upstream) {
      const existing = tracking.get(row.upstream) ?? []
      existing.push(row)
      tracking.set(row.upstream, existing)
    }
    locals.set(name, row)
  }
  // A newly initialized repository has a symbolic HEAD but no branch ref yet.
  if (current && !locals.has(current)) locals.set(current, { name: current, remote: false })
  const branches = [
    ...locals.values(),
    ...remoteRefs.map((name) => remoteBranch(name, names, locals, tracking)),
  ]
  return { current, head, dirty, branches, subdirectory: cwd !== root }
}

export const branchRequest = z
  .object({
    project: z.string().min(1).max(4096),
    branch: z.string().min(1).max(4096).refine(validName),
    remote: z.boolean(),
    expectedHead: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()

const operations = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_START',
  'rebase-apply',
  'rebase-merge',
  'sequencer',
  'index.lock',
]
export async function switchBranch(cwd: string, root: string, request: z.infer<typeof branchRequest>) {
  const [state, dir] = await Promise.all([
    readBranches(cwd, root),
    git(root, ['rev-parse', '--absolute-git-dir']),
  ])
  if (state.head !== request.expectedHead || !dir) throw new GitError('仓库状态已变化，请刷新分支列表后再试。')
  const row = state.branches.find((b) => b.remote === request.remote && b.name === request.branch)
  if (!row) throw new GitError('该分支已不存在，请刷新列表后再试。')
  if (row.blocked) throw new GitError(row.blocked)
  if (row.occupied) throw new GitError('该分支已在其他工作树中检出。')
  const target = row.remote ? row.localName : row.name
  if (!target || !validName(target)) throw new GitError('请选择有效的分支。', 422)
  if (target === state.current) return
  const gitDir = dir.replace(/\n$/, '')
  const active = await Promise.all(
    operations.map((op) =>
      lstat(join(gitDir, op)).catch((e: NodeJS.ErrnoException) =>
        e.code === 'ENOENT' ? null : Promise.reject(e),
      ),
    ),
  )
  if (active.some(Boolean)) throw new GitError('仓库正忙，请先完成当前 Git 操作。')
  const create = row.remote && !state.branches.some((b) => !b.remote && b.name === target)
  // A branch switch affects the worktree root. Do not let a nested project
  // disappear or turn into a symlink under an existing workspace id.
  if (cwd !== root) {
    const path = relative(root, cwd).split(sep).join('/')
    const ref = create ? remotes + row.name : heads + target
    const tree = await git(root, ['ls-tree', '-z', ref, '--', path])
    if (!tree?.startsWith('040000 tree '))
      throw new GitError('目标分支中没有当前项目目录，请从仓库根目录切换。')
  }
  await git(root, [
    'switch',
    '--quiet',
    '--no-guess',
    '--no-overwrite-ignore',
    '--no-recurse-submodules',
    ...(create ? ['--track', '-c', target, '--', remotes + row.name] : ['--', target]),
  ])
}
