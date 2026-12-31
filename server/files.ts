import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync, type Stats } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import type { Express, Request } from 'express'
import type { FileDiff, FilePreview, FileSearch, FileTree, GitSummary } from '../shared/files'
import { branchRequest, git, GitError, readBranches, switchBranch, worktreeRoot } from './gitBranches.ts'

const MAX_TEXT = 192 * 1024
const MAX_IMAGE = 3 * 1024 * 1024
const MAX_LINES = 3500
const MAX_CHANGES = 500
const images: Record<string, string> = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.avif': 'image/avif',
}

const hidden = new Set([
  '.git',
  '.hg',
  '.svn',
  '.ssh',
  '.claude-code-desk',
  '.aws',
  '.gnupg',
  '.docker',
  '.kube',
  '.config',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.yarnrc',
  '.yarnrc.yml',
  '.git-credentials',
  '.ds_store',
  'node_modules',
  '__pycache__',
  '.venv',
  '.next',
  '.turbo',
  '.cache',
  '.idea',
])
const generated = new Set(['dist', 'target', 'build', 'coverage', 'vendor', '.output'])
const secret =
  /(?:^|[._-])(?:env|secrets?|credentials?|tokens?|passwords?|id_(?:rsa|ed25519|dsa|ecdsa))(?:$|[._-])|\.(?:pem|p12|pfx|keystore|jks|key|kdbx)$/i
const visible = (name: string) =>
  !!name &&
  name !== '.' &&
  name !== '..' &&
  !hidden.has(name.toLowerCase()) &&
  !secret.test(name) &&
  !/[\\:\x00-\x1f]/.test(name)

class FileError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}

export function validPath(path: string) {
  return path.length < 4096 && path.split('/').every(visible)
}

// Directory entries are never followed through symlinks, including intermediate segments.
async function resolvePath(root: string, path: string, allowMissing = false) {
  if (!validPath(path)) throw new FileError('这个路径不可访问。', 403)
  let current = root
  for (const part of path.split('/')) {
    current = join(current, part)
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (allowMissing && error.code === 'ENOENT') return null
      throw error
    })
    if (!info) break // Deleted files are still available in the Git index.
    if (!info.isFile() && !info.isDirectory()) throw new FileError('不支持链接或特殊文件。', 403)
  }
  return join(root, path)
}

async function tree(dir: string): Promise<FileTree> {
  const data: FileTree = { entries: [], truncated: false }
  for await (const item of await opendir(dir)) {
    if (!visible(item.name) || (!item.isDirectory() && !item.isFile())) continue
    if (data.entries.length >= 1500) {
      data.truncated = true
      break
    }
    data.entries.push({ name: item.name, directory: item.isDirectory() })
  }
  data.entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
  return data
}

// Bound work on large monorepos, reuse one scan while typing and avoid traversing links.
async function scan(root: string): Promise<FileSearch> {
  const files: string[] = []
  const dirs = ['']
  const deadline = Date.now() + 2000
  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i]!
    if (i > 2000 || Date.now() > deadline) return { files, truncated: true }
    const folder = await opendir(join(root, dir)).catch(() => null)
    if (!folder) continue
    for await (const item of folder) {
      if (!visible(item.name)) continue
      if (dirs.length + files.length >= 30000) return { files, truncated: true }
      const path = dir ? dir + '/' + item.name : item.name
      if (item.isDirectory() && !generated.has(item.name)) dirs.push(path)
      else if (item.isFile()) files.push(path)
    }
  }
  return { files, truncated: false }
}

const indices = new Map<string, Promise<FileSearch>>()
async function search(root: string, input: string): Promise<FileSearch> {
  const query = input.trim().replace(/^\.\//, '')
  const prefix = query.slice(0, query.lastIndexOf('/') + 1)
  let directory = root
  // An explicit directory starts a fresh bounded search, even if a large
  // monorepo exceeded the global index budget before reaching that directory.
  if (prefix && validPath(prefix.slice(0, -1)) && !prefix.split('/').some((name) => generated.has(name))) {
    try {
      const folder = await resolvePath(root, prefix.slice(0, -1))
      if ((await lstat(folder)).isDirectory()) directory = folder
    } catch {
      // Partial path matches still work. Never follow an unverified prefix.
    }
  }
  let index = indices.get(directory)
  if (!index) {
    index = scan(directory)
    if (indices.size >= 24) indices.delete(indices.keys().next().value!)
    indices.set(directory, index)
    setTimeout(() => {
      if (indices.get(directory) === index) indices.delete(directory)
    }, 4000).unref()
  }
  const { files, truncated } = await index
  const scoped = directory !== root
  const term = (scoped ? query.slice(prefix.length) : query).toLowerCase()
  const score = (path: string) => {
    const value = path.toLowerCase()
    const name = value.slice(value.lastIndexOf('/') + 1)
    if (name === term) return 0
    if (name.startsWith(term)) return 1
    if (name.includes(term)) return 2
    if (value.includes(term)) return 3
    return 4
  }
  const matches = files.filter((path) => path.toLowerCase().includes(term))
  matches.sort((a, b) => score(a) - score(b) || a.length - b.length || a.localeCompare(b))
  return {
    files: matches.slice(0, 120).map((path) => (scoped ? prefix + path : path)),
    truncated: truncated || matches.length > 120,
  }
}

function clip(value: string) {
  const lines = value.slice(0, MAX_TEXT).split('\n', MAX_LINES)
  const text = lines.join('\n')
  return { text, truncated: text.length < value.length }
}

function revision(info: Stats) {
  return [info.ino, info.size, info.ctimeMs, info.mtimeMs].join(':')
}

async function version(root: string, path: string) {
  const file = await resolvePath(root, path, true)
  try {
    const info = await lstat(file)
    if (!info.isFile()) throw new FileError('无法读取该文件。', 403)
    return revision(info)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw error
  }
}

// A turn handle is temporary. It never stores a full working tree or goes to disk.
// Resolve again on retrieval, including when a file has since become a symlink.
type TurnPatch = {
  root: string
  path: string
  patch: FileDiff
  length: number
  timer: NodeJS.Timeout
}
const patches = new Map<string, TurnPatch>()
let patchLength = 0

function forget(id: string) {
  const item = patches.get(id)
  if (!item) return
  clearTimeout(item.timer)
  patchLength -= item.length
  patches.delete(id)
}

export function rememberTurnPatch(cwd: string, path: string, patch: string) {
  if (!validPath(path) || !patch || patch.includes('\0')) return
  try {
    const root = realpathSync.native(cwd)
    if (root.toLowerCase().split(sep).includes('.claude-code-desk')) return
    const file = join(root, path)
    if (realpathSync.native(file) !== file) return
    const info = lstatSync(file)
    if (!info.isFile()) return
    const section = clip(patch)
    const length = section.text.length
    while (patches.size >= 128 || patchLength + length > 4 * 1024 * 1024) forget(patches.keys().next().value!)
    const id = randomUUID()
    patches.set(id, {
      root,
      path,
      length,
      patch: { sections: [{ kind: 'turn', ...section }], revision: revision(info) },
      timer: setTimeout(() => forget(id), 60 * 60 * 1000).unref(),
    })
    patchLength += length
    return id
  } catch {
    // Optional preview failures must not interrupt the agent or its usage summary.
    return
  }
}

async function preview(root: string, path: string): Promise<FilePreview> {
  const file = await resolvePath(root, path)
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || (await realpath(file)) !== file) throw new FileError('无法预览此文件。', 403)
    const { size } = info
    const type = images[extname(path).toLowerCase()]
    if (type && size > MAX_IMAGE) throw new FileError('仅可预览不超过 3 MB 的图片。', 413)
    const data = Buffer.alloc(Math.min(size, type ? MAX_IMAGE : MAX_TEXT))
    const { bytesRead } = await handle.read(data, 0, data.length, 0)
    const buf = data.subarray(0, bytesRead)
    if (type)
      return {
        kind: 'image',
        content: 'data:' + type + ';base64,' + buf.toString('base64'),
        revision: revision(info),
        size,
        truncated: false,
      }
    if (buf.includes(0))
      return { kind: 'binary', content: '', size, truncated: false, revision: revision(info) }
    const { text, truncated } = clip(new TextDecoder().decode(buf, { stream: bytesRead < size }))
    return {
      kind: 'text',
      content: text,
      size,
      truncated: truncated || bytesRead < size,
      revision: revision(info),
    }
  } finally {
    await handle.close()
  }
}

async function summary(root: string): Promise<GitSummary> {
  const data: GitSummary = { branch: null, changes: [], truncated: false }
  const prefix = await git(root, ['rev-parse', '--show-prefix'])
  if (prefix === null) return data
  const base = prefix.replace(/\n$/, '')
  const output = await git(root, [
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--ignore-submodules=all',
    '--no-renames',
    '--untracked-files=all',
    '--',
    '.',
  ])
  if (!output) return data
  for (const record of output.split('\0')) {
    if (record.startsWith('# branch.head ')) {
      const branch = record.slice('# branch.head '.length)
      data.branch = branch === '(detached)' ? 'HEAD' : branch
      continue
    }
    // Porcelain v2 records have either 8, 10 or 1 metadata fields before the path.
    const fields = record[0] === '1' ? 8 : record[0] === 'u' ? 10 : record[0] === '?' ? 1 : 0
    if (!fields) continue
    const fullPath = record.split(' ').slice(fields).join(' ')
    const path = fullPath.slice(base.length)
    if (!fullPath.startsWith(base) || !validPath(path)) continue
    if (data.changes.length === MAX_CHANGES) {
      data.truncated = true
      break
    }
    const untracked = record[0] === '?'
    const x = record.charAt(2)
    const y = record.charAt(3)
    data.changes.push({
      path,
      status: untracked ? '?' : record[0] === 'u' ? 'U' : y === '.' ? x : y,
      staged: !untracked && x !== '.',
      unstaged: untracked || y !== '.',
    })
  }
  return data
}

async function diff(root: string, path: string): Promise<FileDiff> {
  const file = await resolvePath(root, path, true)
  const data: FileDiff = { sections: [] }
  // A Git directory pathspec can otherwise disclose contents of excluded descendants.
  const change = (await summary(root)).changes.find((row) => row.path === path)
  const info = await lstat(file).catch(() => null)
  if (info?.isDirectory()) return data
  data.revision = info ? revision(info) : 'missing'
  if (!change) return data
  if (change.status === '?') {
    const content = await preview(root, path)
    const text =
      content.kind !== 'text'
        ? '二进制文件'
        : content.size === 0
          ? '空文件'
          : '+' + content.content.replace(/\n$/, '').split('\n').join('\n+')
    data.sections.push({ kind: 'untracked', text, truncated: content.truncated })
  } else {
    const flags = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames']
    const [staged, unstaged] = await Promise.all([
      change.staged && git(root, [...flags, '--cached', '--', path]),
      change.unstaged && git(root, [...flags, '--', path]),
    ])
    if (staged) data.sections.push({ kind: 'staged', ...clip(staged) })
    if (unstaged) data.sections.push({ kind: 'unstaged', ...clip(unstaged) })
  }
  return data
}

export function registerFiles(
  app: Express,
  resolveWorkspace: (project: string) => Promise<string>,
  withBranchSwitch: (root: string, action: () => Promise<GitSummary>) => Promise<GitSummary> = (_, action) =>
    action(),
) {
  const switching = new Set<string>()
  async function workspace(project: string) {
    const root = await realpath(await resolveWorkspace(project))
    if (root.toLowerCase().split(sep).includes('.claude-code-desk'))
      throw new FileError('不能浏览服务商配置目录。', 403)
    return root
  }
  app.post('/api/files/switch-branch', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const body = branchRequest.safeParse(req.body)
    if (!body.success) return void res.status(422).json({ error: '请重新选择有效的项目和分支。' })
    try {
      const cwd = await workspace(body.data.project)
      const root = await worktreeRoot(cwd)
      if (switching.has(root)) throw new GitError('正在切换分支，请稍后再试。')
      switching.add(root)
      try {
        const result = await withBranchSwitch(root, async () => {
          await switchBranch(cwd, root, body.data)
          for (const key of indices.keys()) if (key === root || key.startsWith(root + sep)) indices.delete(key)
          return summary(cwd)
        })
        res.json(result)
      } finally {
        switching.delete(root)
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'status' in error &&
        typeof error.status === 'number' &&
        error.status >= 400 &&
        error.status < 600
      )
        res.status(error.status).json({ error: error.message })
      else res.status(422).json({ error: '无法切换分支，请检查仓库状态。' })
    }
  })

  function route(name: string, load: (root: string, path: string, req: Request) => Promise<unknown>) {
    app.get('/api/files/' + name, async (req, res) => {
      res.set('Cache-Control', 'no-store')
      try {
        const { project, path = '' } = req.query
        if (typeof project !== 'string' || typeof path !== 'string')
          throw new FileError('缺少有效的项目或路径。')
        const root = await workspace(project)
        res.json(await load(root, path, req))
      } catch (error) {
        if (error instanceof FileError || error instanceof GitError)
          res.status(error.status).json({ error: error.message })
        else res.status(404).json({ error: '无法访问此文件或项目，请刷新重试。' })
      }
    })
  }
  route('tree', async (root, path) => tree(path ? await resolvePath(root, path) : root))
  route('search', (root, _, req) =>
    search(root, typeof req.query.q === 'string' ? req.query.q.slice(0, 1024) : ''),
  )
  route('version', async (root, path) => ({ revision: await version(root, path) }))
  route('preview', async (root, path, req) => {
    if (req.query.approval === '1') {
      try {
        await resolvePath(root, path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
        throw error
      }
    }
    return preview(root, path)
  })
  route('git', summary)
  route('branches', async (cwd) => readBranches(cwd, await worktreeRoot(cwd)))
  route('diff', async (root, path, req) => {
    const id = req.query.snapshot
    if (id === undefined) return diff(root, path)
    await resolvePath(root, path, true)
    const item = typeof id === 'string' ? patches.get(id) : undefined
    if (!item || item.root !== root || item.path !== path)
      throw new FileError('本轮快照不可用或已过期。可切换到工作区查看当前改动。', 410)
    return item.patch
  })
}
