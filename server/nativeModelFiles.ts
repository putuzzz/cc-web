import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { findNodeAtLocation } from 'jsonc-parser'
import { z } from 'zod'
import { readNativeFile, restoreNativeFile, writeNativeFile } from './nativeFiles.ts'
import { edit, tree } from './nativeSettingsJson.ts'

const credentials = [
  'apiKeyHelper',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN',
]
const destination = [
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
]
const keys = [
  ...credentials,
  ...destination,
  'model',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
] as const
const location = (key: string) => (key === 'model' || key === 'apiKeyHelper' ? [key] : ['env', key])
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const failure = (message: string, status = 422) => Object.assign(new Error(message), { status })
const pending = new Set<string>()

type Fields = Record<string, string>
const values = z.custom<Fields>(
  (value) =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([key, v]) => keys.includes(key) && typeof v === 'string' && !/[\0\ud800-\udfff]/u.test(v),
    ),
)
const fingerprint = (fields: Fields, group: string[]) => digest(JSON.stringify(group.map((key) => fields[key])))
const hash = z.string().regex(/^[\da-f]{64}$/)
const backup = z
  .strictObject({
    original: values,
    applied: values.refine((v) => Object.keys(v).length > 0),
    providerId: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\p{Cc}]+$/u)
      .optional(),
    destination: hash,
    credentials: hash,
    createdEnv: z.boolean(),
    createdFile: hash.optional(),
  })
  .refine((data) => Object.keys(data.original).every((key) => Object.hasOwn(data.applied, key)))
type Backup = z.infer<typeof backup>

function inspect(text: string) {
  const root = tree(text)
  const env = findNodeAtLocation(root, ['env'])
  const invalid = failure('模型配置格式有误，请检查 model、apiKeyHelper 和 env 中的模型设置。')
  if (env && env.type !== 'object') throw invalid
  const fields: Fields = {}
  for (const key of keys) {
    const node = findNodeAtLocation(root, location(key))
    if (!node) continue
    if (node.type !== 'string') throw invalid
    fields[key] = node.value
  }
  if (!values.safeParse(fields).success) throw invalid
  return { fields, env }
}

async function readBackup(root: string, path: string, text: string): Promise<Backup> {
  const invalid = failure('模型配置备份无效，请检查本机备份，避免覆盖原设置。')
  const info = await lstat(resolve(root, path)).catch(() => undefined)
  if (!info?.isFile() || (process.platform !== 'win32' && (info.mode & 0o777) !== 0o600))
    throw failure('模型配置备份必须是仅当前用户可读写的普通文件。', 403)
  try {
    tree(text) // Also reject duplicate keys before JSON.parse can discard them.
    return backup.parse(JSON.parse(text))
  } catch {
    throw invalid
  }
}

type FileState = Awaited<ReturnType<typeof readNativeFile>>
type Change = { root: string; path: string; file: FileState; next: string | undefined }
const absent: FileState = { exists: false, text: '', revision: '' }

async function apply({ root, path, file, next }: Change) {
  if (next !== undefined) return writeNativeFile(root, path, file.revision, next)
  if (file.exists) return restoreNativeFile(root, path, file.text, absent)
}

// Back up the original values before overwriting them. On reset, restore the
// source before deleting the backup. Only roll back our own exact write.
async function commit(first: Change, second: Change) {
  const { root, path, file, next } = first
  await apply(first)
  try {
    await apply(second)
  } catch (error) {
    try {
      if (next !== undefined) await restoreNativeFile(root, path, next, file)
      else if (file.exists) {
        const current = await readNativeFile(root, path)
        if (current.exists) throw failure('配置已改变。', 409)
        await writeNativeFile(root, path, current.revision, file.text)
      }
    } catch {
      throw failure('保存失败，模型配置或备份已被修改。请重新读取并核对两份文件。', 409)
    }
    throw error
  }
}

// fields can contain credentials and must never be sent to a browser.
export async function readModelFile(root: string, path: string, privateDir: string) {
  const target = resolve(root, path)
  const name = 'native-models/' + digest(target) + '.json'
  const snapshots = () => Promise.all([readNativeFile(root, path), readNativeFile(privateDir, name)])
  const [file, record] = await snapshots()
  const source = file.exists ? file.text.replace(/^\uFEFF/, '') : '{\n}\n'
  const { fields, env } = inspect(source)
  const previous = record.exists ? await readBackup(privateDir, name, record.text) : undefined
  // Restore only fields we still own. A changed or deleted field belongs to
  // the external editor, including when it becomes a future override's baseline.
  const baseline = { ...fields }
  let changed = false
  for (const [key, value] of Object.entries(previous?.applied ?? {})) {
    if (fields[key] !== value) changed = true
    else if (previous?.original[key] !== undefined) baseline[key] = previous.original[key]
    else delete baseline[key]
  }

  // A piecemeal reset must never join a restored key with an externally
  // supplied URL (or the reverse). Compare even the unowned group members
  // without copying any of their secrets to the backup.
  const currentRoute = fingerprint(fields, destination)
  const currentAuth = fingerprint(fields, credentials)
  const mixed =
    previous &&
    ((previous.destination !== currentRoute && fingerprint(baseline, credentials) !== currentAuth) ||
      (previous.credentials !== currentAuth && fingerprint(baseline, destination) !== currentRoute))
  if (mixed) changed = true

  async function save(input: Fields | null, providerId?: string) {
    const conflict = failure('模型配置或备份已改变，请刷新后再保存。', 409)
    if (pending.has(target)) throw conflict
    if (mixed) throw failure('地址或认证信息已在外部更改。为避免使用错误的凭据，请先核对并还原这些更改。', 409)
    const next = input === null ? null : values.safeParse(input)
    if (next && (!next.success || !Object.keys(next.data).length)) throw failure('模型配置字段无效。')
    const applied: Fields = next ? { ...next.data } : {}
    const original: Fields = {}
    let text = source
    for (const key of keys) {
      if (Object.hasOwn(applied, key) && baseline[key] !== undefined) original[key] = baseline[key]
      const desired = applied[key] ?? baseline[key]
      if (fields[key] !== desired) text = edit(text, location(key), desired)
    }
    const after = inspect(text)
    if (
      fingerprint(baseline, destination) !== fingerprint(after.fields, destination) &&
      credentials.some((k) => baseline[k] && !Object.hasOwn(applied, k))
    )
      throw failure('更改地址时，请同时指定连接的认证信息。')
    if (previous?.createdEnv && after.env?.children?.length === 0) text = edit(text, ['env'], undefined)
    const empty = !tree(text).children?.length && !text.includes('/')
    if (file.text.startsWith('\uFEFF')) text = '\uFEFF' + text
    // Delete a file created by the workbench only if nobody edited any part of it.
    const created = !file.exists || previous?.createdFile === digest(file.text)
    const config: Change = { root, path, file, next: !next && created && empty ? undefined : text }
    const history: Change = { root: privateDir, path: name, file: record, next: undefined }
    if (next) {
      const result = backup.safeParse({
        applied,
        original,
        providerId,
        destination: fingerprint(after.fields, destination),
        credentials: fingerprint(after.fields, credentials),
        createdEnv:
          (!env || previous?.createdEnv === true) && Object.keys(applied).some((k) => location(k).length === 2),
        createdFile: created ? digest(text) : undefined,
      })
      if (!result.success) throw failure('模型配置字段无效。')
      history.next = JSON.stringify(result.data, null, 2) + '\n'
    }
    pending.add(target)
    try {
      const [current, backupFile] = await snapshots()
      if (current.revision !== file.revision || backupFile.revision !== record.revision) throw conflict
      if (next) await commit(history, config)
      else if (previous) await commit(config, history)
    } finally {
      pending.delete(target)
    }
  }

  return {
    revision: digest(file.revision + record.revision),
    fields: { ...fields },
    // Model-only edits revert any previous provider override to this route.
    hasOriginalEndpoint: !!baseline.ANTHROPIC_BASE_URL,
    managed: !!previous,
    providerId: previous?.providerId,
    changed,
    save,
  }
}
