import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Express } from 'express'
import { z } from 'zod'
import type { NativeModels, NativeModelLayer } from '../shared/nativeModel'
import type { NativeScope } from '../shared/nativeSettings'
import type { Provider } from '../shared/providers'
import { readNativeFile, writeNativeFile } from './nativeFiles.ts'
import { readModelFile } from './nativeModelFiles.ts'
import { createProviderStore, PROVIDER_DIR } from './providers.ts'
import { providerBinding, providerEnvironment } from './providerRoute.ts'

const failure = (message: string, status = 422) => Object.assign(Error(message), { status })
const project = z.string().min(1).max(4096)
const modelId = z
  .string()
  .max(512)
  .regex(/^(?!-)[^\s\p{Cc}]+$/u)
  .refine((id) => id !== 'default')
const patch = z
  .strictObject({
    project,
    scope: z.enum(['global', 'project']),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    model: modelId.nullable(),
    providerId: z.uuid().optional(),
    providerRevision: z.uuid().optional(),
  })
  .refine((input) => !!input.providerId === !!input.providerRevision && (!input.providerId || !!input.model))

const helperFile = 'claude-credential.cjs'
let script: string | undefined
async function installHelper(dir: string) {
  // Bundle once so Claude Code doesn't depend on the server, its checkout
  // or on the project's node_modules at the time the CLI starts.
  if (!script) {
    try {
      const { build } = await import('esbuild')
      const bundle = await build({
        entryPoints: [fileURLToPath(new URL('./nativeCredential.ts', import.meta.url))],
        mainFields: ['module', 'main'],
        platform: 'node',
        format: 'cjs',
        bundle: true,
        write: false,
        minify: true,
        logLevel: 'silent',
      })
      script = bundle.outputFiles[0].text
    } catch {
      throw failure('无法生成 Claude Code 密钥助手，请检查工作台依赖。')
    }
  }
  const current = await readNativeFile(dir, helperFile)
  if (current.text !== script) await writeNativeFile(dir, helperFile, current.revision, script)
}

function quote(path: string) {
  if (process.platform === 'win32') {
    if (/["%!\r\n]/.test(path)) throw failure('本机路径含有不支持的命令行字符。')
    return '"' + path + '"'
  }
  return "'" + path.replaceAll("'", "'\\''") + "'"
}

function route(provider: Provider, model: string, dir: string) {
  const environment = providerEnvironment(provider.baseUrl.replace(/\/v1$/, ''), model)
  // A non-secret placeholder keeps the CLI from initiating login for a
  // local endpoint that does not require authentication.
  if (provider.auth === 'none') environment.ANTHROPIC_API_KEY = 'local-no-auth'
  const apiKeyHelper =
    provider.auth === 'none'
      ? ''
      : [quote(process.execPath), quote(join(dir, helperFile)), providerBinding(provider)].join(' ')
  return { model, ...environment, apiKeyHelper }
}

type Store = Pick<ReturnType<typeof createProviderStore>, 'resolve'>
type File = Awaited<ReturnType<typeof readModelFile>>
type Layer = { file?: File; info: NativeModelLayer }
async function readLayer(root: string, path: string, dir: string, providers: Store): Promise<Layer> {
  try {
    const file = await readModelFile(root, path, dir)
    const { revision, managed, fields, providerId } = file
    const model = modelId.safeParse(fields.ANTHROPIC_MODEL || fields.model).data
    let changed = file.changed
    if (providerId && model) {
      const saved = await providers.resolve(providerId).catch(() => undefined)
      changed ||=
        !saved ||
        !saved.models.some((m) => m.id === model) ||
        Object.entries(route(saved, model, dir)).some(([k, v]) => fields[k] !== v)
    }
    return { file, info: { revision, managed, model, providerId, changed } }
  } catch (e) {
    const error = e instanceof Error && 'status' in e ? e.message : '无法读取模型配置，请检查文件权限。'
    return { info: { revision: '', managed: false, error } }
  }
}

export function registerNativeModel(
  app: Express,
  workspace: (id: string) => Promise<string>,
  write: <T>(cwd: string, scope: NativeScope, action: () => Promise<T>) => Promise<T>,
  providers: Store = createProviderStore(),
  dir = PROVIDER_DIR,
) {
  async function read(cwd: string) {
    const config = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'))
    // When HOME is open, settings.json is the user file, but
    // settings.local.json is still a distinct project-only override.
    const overlap = join(cwd, '.claude') === config
    const [global, project, shared] = await Promise.all([
      readLayer(config, 'settings.json', dir, providers),
      readLayer(cwd, '.claude/settings.local.json', dir, providers),
      overlap ? undefined : readLayer(cwd, '.claude/settings.json', dir, providers),
    ])
    // env.ANTHROPIC_MODEL outranks even a higher scope's top-level model.
    // Only expose the selection. Never serialize the environment or helper.
    const projectFields = { ...shared?.file?.fields, ...project.file?.fields }
    const all = { ...global.file?.fields, ...projectFields }
    const model = modelId.safeParse(all.ANTHROPIC_MODEL || all.model).data
    const localModel = all.ANTHROPIC_MODEL ? !!projectFields.ANTHROPIC_MODEL : !!projectFields.model
    const localRoute = ['ANTHROPIC_BASE_URL', 'apiKeyHelper', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some(
      (key) => key in projectFields,
    )
    const scope = localModel || localRoute ? 'project' : model || global.info.managed ? 'global' : undefined
    const connection = localRoute ? project.info : global.info
    const effective: NativeModels['effective'] = {
      model,
      scope,
      providerId: connection.providerId,
      changed: connection.changed || (localModel && project.info.changed) || undefined,
    }
    const state: NativeModels = { global: global.info, project: project.info, effective }
    const ownEndpoint = project.file?.hasOriginalEndpoint || shared?.file?.fields.ANTHROPIC_BASE_URL
    return { global, project, state, ownEndpoint, projectFields }
  }

  app.get('/api/claude/model', async (req, res) => {
    const id = project.safeParse(req.query.project)
    if (!id.success) throw failure('请选择项目。')
    res.json((await read(await workspace(id.data))).state)
  })
  app.patch('/api/claude/model', async (req, res) => {
    const result = patch.safeParse(req.body)
    if (!result.success) throw failure('请检查模型 ID、服务商和保存范围。')
    const { project, scope, revision, model, providerId, providerRevision } = result.data
    const cwd = await workspace(project)
    res.json(
      await write(cwd, scope, async () => {
        const layers = await read(cwd)
        const { file, info } = layers[scope]
        if (!file) throw failure(info.error || '无法访问配置。')
        if (revision !== file.revision) throw failure('模型配置已更改，请重新读取后再切换。', 409)
        if (providerId && model) {
          const provider = await providers.resolve(providerId, providerRevision)
          if (!provider.models.some((m) => m.id === model)) throw failure('该服务商没有此模型。')
          // An inherited URL paired with an unrelated project credential
          // would forward that credential to the newly selected provider.
          const local = layers.projectFields
          if (
            scope === 'global' &&
            !local.ANTHROPIC_BASE_URL &&
            (local.ANTHROPIC_API_KEY ||
              local.ANTHROPIC_AUTH_TOKEN ||
              local.apiKeyHelper ||
              local.ANTHROPIC_CUSTOM_HEADERS)
          )
            throw failure('当前项目单独配置了凭据，请先为它指定服务商地址，避免将凭据发到新的全局地址。')
          if (provider.auth !== 'none') await installHelper(dir)
          await file.save(route(provider, model, dir), provider.id)
        } else {
          if (model && scope === 'project' && layers.global.info.providerId && !layers.ownEndpoint)
            throw failure('当前项目继承了全局服务商。请选择服务商下的模型，或先恢复全局原配置。')
          await file.save(model ? { model, ANTHROPIC_MODEL: model } : null)
        }
        return (await read(cwd)).state
      }),
    )
  })
}
