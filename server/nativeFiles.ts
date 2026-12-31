import { isUtf8 } from 'node:buffer'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const maxBytes = 4 * 1024 * 1024
const secret = randomBytes(32)
const writing = new Set<string>()

class NativeFileError extends Error {
  constructor(
    message: string,
    public status = 422,
  ) {
    super(message)
  }
}

function conflict(): never {
  throw new NativeFileError('配置文件已改变，请重新加载后再保存。', 409)
}

// Do not forward OS messages containing absolute paths or other private data.
async function safe<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof NativeFileError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
      throw new NativeFileError('没有权限访问 Claude Code 配置文件。', 403)
    throw new NativeFileError('无法安全访问 Claude Code 配置，请检查目录、链接和文件权限。', 409)
  }
}

function target(root: string, relative: string) {
  const parts = relative.split('/')
  if (!isAbsolute(root) || parts.some((p) => !/^[\w.-]+$/.test(p) || p === '.' || p === '..'))
    throw new NativeFileError('无效的配置路径。')
  return join(resolve(root), relative)
}

async function lookup(path: string) {
  return lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
}

// The workspace or user config root is selected by the server. Check each
// descendant independently before creating or traversing the next directory.
async function directories(root: string, relative: string, create: boolean) {
  let dir = resolve(root)
  for (const part of ['', ...relative.split('/').slice(0, -1)]) {
    dir = join(dir, part)
    let entry = await lookup(dir)
    if (!entry && create) {
      await mkdir(dir, { mode: 0o700, recursive: !part }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e
      })
      entry = await lookup(dir)
    }
    if (!entry) return false
    if (!entry.isDirectory()) throw new NativeFileError('配置目录不能是链接或普通文件。')
  }
  return true
}

async function inspect(root: string, relative: string, path: string) {
  const hash = createHmac('sha256', secret).update(path).update('\0')
  const before = (await directories(root, relative, false)) ? await lookup(path) : undefined
  if (!before) return { exists: false, text: '', revision: hash.digest('hex'), mode: 0o600 }
  if (!before.isFile() || before.nlink !== 1) throw new NativeFileError('配置文件不能是链接或特殊文件。')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino) conflict()
    if (info.size > maxBytes) throw new NativeFileError('配置文件过大，请在本地编辑。', 413)
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== info.size || !(await directories(root, relative, false))) conflict()
    const after = await lookup(path)
    if (!after || after.dev !== info.dev || after.ino !== info.ino || after.ctimeMs !== info.ctimeMs) conflict()
    const data = buffer.subarray(0, bytesRead)
    if (!isUtf8(data) || data.includes(0)) throw new NativeFileError('配置文件必须使用 UTF-8 文本格式。')
    const mode = info.mode & 0o777
    const revision = hash.update(String(mode)).update('\0').update(data).digest('hex')
    return { exists: true, text: data.toString('utf8'), revision, mode }
  } finally {
    await handle.close()
  }
}

export async function readNativeFile(root: string, relative: string) {
  return safe(async () => {
    const { exists, text, revision } = await inspect(root, relative, target(root, relative))
    return { exists, text, revision }
  })
}

type Snapshot = Awaited<ReturnType<typeof readNativeFile>>

async function updateFile(
  root: string,
  relative: string,
  matches: (current: Snapshot) => boolean,
  text: string | undefined,
) {
  return safe(async () => {
    const path = target(root, relative)
    if (text !== undefined) {
      if (Buffer.byteLength(text) > maxBytes) throw new NativeFileError('配置文件过大，请在本地编辑。', 413)
      if (/[\0\ud800-\udfff]/u.test(text)) throw new NativeFileError('配置文件必须使用 UTF-8 文本格式。')
    }
    if (writing.has(path)) conflict()
    writing.add(path)
    try {
      const current = await inspect(root, relative, path)
      if (!matches(current)) conflict()
      if (text === undefined) {
        await unlink(path)
        return
      }
      if (current.exists && current.text === text) return
      if (!(await directories(root, relative, true))) conflict()
      const tmp = join(dirname(path), '.ccdesk-' + randomUUID() + '.tmp')
      const handle = await open(tmp, 'wx', 0o600)
      try {
        try {
          await handle.writeFile(text)
          await handle.chmod(current.mode)
          await handle.sync()
        } finally {
          await handle.close()
        }
        if ((await inspect(root, relative, path)).revision !== current.revision) conflict()
        await rename(tmp, path)
      } catch (e) {
        await unlink(tmp).catch(() => {})
        throw e
      }
    } finally {
      writing.delete(path)
    }
  })
}

export async function writeNativeFile(root: string, relative: string, expectedRevision: string, text: string) {
  if (typeof text !== 'string') throw new NativeFileError('配置内容不是文本。')
  return updateFile(root, relative, (file) => file.revision === expectedRevision, text)
}

// If another file in the same save fails, only undo the exact text we wrote.
export async function restoreNativeFile(
  root: string,
  relative: string,
  expectedText: string,
  previous: Snapshot,
) {
  return updateFile(
    root,
    relative,
    (file) => file.exists && file.text === expectedText,
    previous.exists ? previous.text : undefined,
  )
}

const start = '<!-- ccdesk:instructions:start -->'
const end = '<!-- ccdesk:instructions:end -->'
const marker = /<!--\s*ccdesk\s*:\s*instructions\b/gi
const tailPattern = new RegExp('(?:^|\\r?\\n)' + start + '\\r?\\n([\\s\\S]*?)\\r?\\n' + end + '(?:\\r?\\n)?$')

// The leading line break belongs to our block. Removing it restores the
// user's original final newline (or lack of one) byte-for-byte.
function block(text: string) {
  const markers = text.match(marker)
  if (!markers) return
  const tail = markers.length === 2 && tailPattern.exec(text)
  if (!tail) throw new NativeFileError('附加指令标记损坏、重复或不在文件末尾，请先检查指令文件。', 409)
  return { prefix: text.slice(0, tail.index), value: tail[1].replaceAll('\r\n', '\n') }
}

export function readInstructions(text: string) {
  return block(text)?.value
}

export function patchInstructions(text: string, value: string | null) {
  const prefix = block(text)?.prefix ?? text
  if (value === null || !value.trim()) return prefix
  if (value.match(marker) || value.includes('\0')) throw new NativeFileError('附加指令含有保留标记或无效字符。')
  const eol = prefix.endsWith('\r') ? '\r\n' : (text.match(/\r?\n/)?.[0] ?? '\n')
  const content = value.replace(/\r\n?|\n/g, eol)
  return prefix + (prefix ? eol : '') + start + eol + content + eol + end + eol
}
