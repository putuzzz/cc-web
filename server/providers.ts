import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Express } from 'express'
import { z } from 'zod'
import type { Provider, ProviderDraft } from '../shared/providers'

export const PROVIDER_DIR = join(homedir(), '.claude-code-desk')

const label = z
  .string()
  .trim()
  .max(64)
  .regex(/^[^\x00-\x1f\x7f]*$/)
const draft = z.strictObject({
  id: z.uuid().optional(),
  revision: z.uuid().optional(),
  name: label.min(1),
  preset: z
    .string()
    .trim()
    .regex(/^[\w.-]{1,64}$/),
  baseUrl: z.string().trim().min(1).max(2048),
  auth: z.enum(['apiKey', 'bearer', 'none']),
  apiKey: z
    .string()
    .trim()
    .max(8192)
    .regex(/^[\x21-\x7e]*$/)
    .optional(),
  models: z
    .array(
      z.strictObject({
        id: z
          .string()
          .trim()
          .min(1)
          .max(512)
          .regex(/^(?!-)[^\s\x00-\x1f\x7f]+$/),
        name: label.optional(),
      }),
    )
    .max(1000),
})
const stored = draft.required({ id: true, revision: true })
type Stored = z.infer<typeof stored>

function invalid(message: string, status = 422): never {
  throw Object.assign(Error(message), { status })
}

function endpoint({ baseUrl, auth }: ProviderDraft) {
  const url = URL.parse(baseUrl)
  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(baseUrl) ||
    url.username ||
    url.password ||
    /[?#\\\s\x00-\x1f\x7f]/.test(baseUrl) ||
    /^https?:\/\/[^/]*@/i.test(baseUrl)
  ) {
    invalid('请输入完整的 API 地址，不要包含用户名、密码、查询参数或片段。')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!local && url.protocol !== 'https:') invalid('远程服务必须使用 HTTPS 地址。')
  if (!local && auth === 'none') invalid('只有本机服务可以不使用 API 密钥。')
  if (/\/messages(?:\/count_tokens)?\/*$/i.test(url.pathname))
    invalid('请填写 API 基础地址，去掉末尾的 /v1/messages。')
  return url.href.replace(/\/+$/, '')
}

function publicProvider(provider: Stored): Provider {
  const { apiKey, ...details } = provider
  return { ...details, hasKey: !!apiKey }
}

function lookup(list: Stored[], id: string, revision?: string) {
  const found = list.find((entry) => entry.id === id)
  if (!found) invalid('服务商已被移除，请刷新后重新选择。', 404)
  if (revision !== undefined && revision !== found.revision) invalid('服务商配置已更新，请刷新后重试。', 409)
  return found
}

function prepareEntry(list: Stored[], body: unknown): Stored {
  const result = draft.safeParse(body)
  if (!result.success) {
    const field = result.error.issues[0]?.path[0]
    if (field === 'models') invalid('请检查模型名称和 ID。ID 不能包含空白、以短横线开头或超过 512 个字符。')
    if (field === 'apiKey') invalid('请检查 API 密钥是否包含空格或非法字符。')
    invalid('请检查服务商名称、认证方式和 API 地址。')
  }
  const data = result.data
  if (!!data.id !== !!data.revision) invalid('请刷新服务商列表后重试。', 409)
  const previous = data.id ? lookup(list, data.id, data.revision) : undefined
  if (list.some((entry) => entry !== previous && entry.name.toLowerCase() === data.name.toLowerCase()))
    invalid('已有同名服务商，请换一个名称。')
  const baseUrl = endpoint(data)
  let apiKey = data.apiKey
  if (data.auth === 'none') {
    if (apiKey) invalid('无需密钥的本机服务请留空 API 密钥。')
    apiKey = undefined
  } else if (!apiKey) {
    if (previous && baseUrl !== previous.baseUrl) invalid('修改 API 地址后，请重新填写 API 密钥。')
    apiKey = previous?.apiKey
    if (!apiKey) invalid('请填写 API 密钥。')
  }
  const ids = new Set<string>()
  const names = new Set<string>()
  const models = data.models.map(({ id, name }) => {
    if (id === 'default') invalid('default 为 Claude Code 保留名称，请填写具体模型 ID。')
    if (ids.has(id)) invalid('同一服务商的模型 ID 不能重复。')
    const display = (name || id).toLowerCase()
    if (names.has(display)) invalid('同一服务商的模型显示名称不能重复。')
    ids.add(id)
    names.add(display)
    return name ? { id, name } : { id }
  })

  // A credential pasted into a public field would otherwise be reflected in
  // the response and every subsequent list request.
  const text = [data.name, data.preset, baseUrl, ...models.flatMap((m) => [m.id, m.name || ''])]
  if ([data.apiKey, previous?.apiKey].some((key) => key && text.some((value) => value.includes(key))))
    invalid('请只在 API 密钥框中填写密钥。')

  return {
    ...data,
    baseUrl,
    models,
    apiKey,
    id: previous?.id ?? randomUUID(),
    revision: randomUUID(),
  }
}

export function createProviderStore(dir = PROVIDER_DIR) {
  const file = join(dir, 'providers.json')
  async function read(): Promise<Stored[]> {
    try {
      if (!(await lstat(dir)).isDirectory() || !(await lstat(file)).isFile()) throw Error()
      const data = z.array(stored).parse(JSON.parse(await readFile(file, 'utf8')))
      // Never reinterpret a hand-edited destination, or allow malformed data
      // to select an unauthenticated remote service.
      if (data.some((p) => p.baseUrl !== endpoint(p) || !!p.apiKey !== (p.auth !== 'none'))) throw Error()
      return data
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      // Parsing errors can include raw file contents.
      invalid('无法读取本机服务商配置，请检查 providers.json 的内容和权限。', 500)
    }
  }

  async function write(list: Stored[]) {
    const temp = join(dir, '.providers-' + randomUUID() + '.tmp')
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      if (!(await lstat(dir)).isDirectory()) throw Error()
      await writeFile(temp, JSON.stringify(list), { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await rm(temp, { force: true }).catch(() => {})
      invalid('无法保存服务商配置，请检查本机目录的写入权限。', 500)
    }
  }

  // A single queue covers read, revision check and atomic replacement, so
  // concurrent edits from different tabs cannot silently overwrite each other.
  let pending = Promise.resolve()
  function mutate(change: (list: Stored[]) => Stored[]) {
    const result = pending.then(async () => {
      const next = change(await read())
      await write(next)
      return { providers: next.map(publicProvider) }
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }

  return {
    async resolve(id: string, revision?: string): Promise<Provider & { apiKey?: string }> {
      const provider = lookup(await read(), id, revision)
      return { ...provider, hasKey: !!provider.apiKey }
    },
    async prepare(body: unknown): Promise<Provider & { apiKey?: string }> {
      const provider = prepareEntry(await read(), body)
      return { ...provider, hasKey: !!provider.apiKey }
    },
    register(app: Express) {
      app.get('/api/providers', async (_req, res) => {
        res.json({ providers: (await read()).map(publicProvider) })
      })
      app.post('/api/providers', async (req, res) => {
        res.json(
          await mutate((list) => {
            const next = prepareEntry(list, req.body)
            return list.some((entry) => entry.id === next.id)
              ? list.map((entry) => (entry.id === next.id ? next : entry))
              : [...list, next]
          }),
        )
      })
      app.delete('/api/providers/:id', async (req, res) => {
        const body = z.strictObject({ revision: z.uuid() }).safeParse(req.body)
        if (!body.success) invalid('请刷新服务商列表后再删除。', 409)
        res.json(
          await mutate((list) => {
            const previous = lookup(list, req.params.id, body.data.revision)
            return list.filter((entry) => entry !== previous)
          }),
        )
      })
    },
  }
}
