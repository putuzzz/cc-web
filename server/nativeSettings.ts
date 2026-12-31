import { registerNativeModel } from './nativeModel.ts'
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Express } from 'express'
import { z } from 'zod'
import type {
  NativeLayer,
  NativeSettings,
  NativeScope,
  NativePatch,
  NativeDefaults,
} from '../shared/nativeSettings'
import { claudePreferencesSchema } from './claudePreferences.ts'
import { fields, patchSettings, protectedFields, readSettings } from './nativeSettingsJson.ts'
import {
  readNativeFile,
  writeNativeFile,
  restoreNativeFile,
  readInstructions,
  patchInstructions,
} from './nativeFiles.ts'

const projectId = z.string().min(1).max(4096)
const patchFields = { ...fields, instructions: claudePreferencesSchema.shape.instructions }
const saveSchema = z.strictObject({
  project: projectId,
  scope: z.enum(['global', 'project']),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  patch: z
    .strictObject(
      Object.fromEntries(Object.entries(patchFields).map(([key, value]) => [key, value.nullable().optional()])),
    )
    .refine((value) => Object.keys(value).length > 0),
})
const failure = (message: string, status = 422) => Object.assign(Error(message), { status })
function reason(e: unknown) {
  return e instanceof Error && 'status' in e ? e.message : '读取配置失败，请检查文件内容及权限。'
}

function location(cwd: string, scope: NativeScope) {
  const global = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'))
  const root = scope === 'global' ? global : cwd
  const json = scope === 'global' ? 'settings.json' : '.claude/settings.json'
  // Opening the home directory as a project must not make a project edit global.
  if (scope === 'project' && (join(cwd, '.claude') === global || root === global))
    throw failure('此目录的项目配置与全局配置重合，请切换到具体项目。')
  return { root, json }
}

const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
async function readJson(root: string, path: string) {
  const file = await readNativeFile(root, path)
  if (file.exists && !file.text.trim()) throw failure('配置文件为空，请先填写有效的 JSON 对象。')
  return { file, values: readSettings(file.text), protected: protectedFields(file.text) }
}

async function layer(cwd: string, scope: NativeScope) {
  const { root, json } = location(cwd, scope)
  const [settings, md] = await Promise.all([
    readJson(root, json),
    readNativeFile(root, 'CLAUDE.md').catch((e) => ({ error: reason(e) })),
  ])
  const values: NativeLayer['values'] = settings.values
  const locked: NativeLayer['protected'] = settings.protected
  let instructionsError: string | undefined
  const instructions = 'error' in md ? undefined : md
  if ('error' in md) instructionsError = md.error
  else {
    try {
      const value = readInstructions(md.text)
      if (value !== undefined) {
        if (value.length > 4000) throw failure('附加指令超过 4,000 字，请在指令文件中编辑。')
        values.instructions = value
      }
    } catch (e) {
      instructionsError = reason(e)
    }
  }
  if (instructionsError) locked.push('instructions')
  const info: NativeLayer = {
    values,
    protected: locked,
    instructionsError,
    revision: digest(settings.file.revision, instructions?.revision ?? ''),
  }
  return { root, json, file: settings.file, instructions, info }
}

const issue = (e: unknown): NativeLayer => ({ values: {}, revision: '', protected: [], error: reason(e) })

export async function nativeSettings(cwd: string): Promise<NativeSettings> {
  const read = (scope: NativeScope) => layer(cwd, scope).then((v) => v.info, issue)
  const [global, project, local, resolved] = await Promise.all([
    read('global'),
    read('project'),
    readJson(cwd, '.claude/settings.local.json').then(
      (v) => ({ values: v.values, protected: v.protected }),
      issue,
    ),
    resolveSettings({ cwd }).catch(() => undefined),
  ])
  // Only return the two composer defaults. The SDK's full resolution and
  // raw config may contain provider keys, hooks and arbitrary commands.
  const defaults: NativeDefaults = {
    revision: digest(global.revision, project.revision, JSON.stringify(local.values)),
  }
  if (resolved) {
    const mode = fields.mode.safeParse(resolved.effective.permissions?.defaultMode)
    const agent = fields.agent.safeParse(resolved.effective.agent)
    if (mode.success) defaults.mode = mode.data
    if (agent.success) defaults.agent = agent.data
  }
  return {
    global,
    project,
    local,
    defaults,
    globalDir: process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : '~/.claude',
  }
}

async function persist(cwd: string, scope: NativeScope, revision: string, changes: NativePatch) {
  const { root, json, file, instructions, info } = await layer(cwd, scope)
  if (info.revision !== revision) throw failure('配置已在其他地方修改，请重新读取后再保存。', 409)
  const { instructions: value, ...patch } = changes
  if (scope === 'project' && patch.mode === 'auto') throw failure('请在全局设置中选择自动模式。')
  if (value !== undefined && (!instructions || info.instructionsError))
    throw failure(info.instructionsError || '无法修改附加指令。')
  const nextJson = patchSettings(file.text, patch)
  const md = instructions && value !== undefined ? patchInstructions(instructions.text, value) : undefined
  if (nextJson !== file.text) await writeNativeFile(root, json, file.revision, nextJson)
  if (instructions && md !== undefined && md !== instructions.text) {
    try {
      await writeNativeFile(root, 'CLAUDE.md', instructions.revision, md)
    } catch (e) {
      if (nextJson !== file.text) {
        try {
          await restoreNativeFile(root, json, nextJson, file)
        } catch {
          throw failure('指令保存失败，配置文件也发生了变化。请重新读取并核对两份文件。', 409)
        }
      }
      throw e
    }
  }
}

export function registerNativeSettings(
  app: Express,
  workspace: (project: string) => Promise<string>,
  invalidate: (cwd: string, global: boolean) => void,
  checkBranch: (cwd: string) => void,
) {
  // One lock covers both files, also when two project tabs edit the same user file.
  let writing: string | undefined
  async function write<T>(cwd: string, scope: NativeScope, action: () => Promise<T>) {
    checkBranch(cwd)
    if (writing) throw failure('另一项设置正在保存，请稍后重试。', 409)
    writing = cwd
    try {
      const result = await action()
      invalidate(cwd, scope === 'global')
      return result
    } finally {
      writing = undefined
    }
  }
  registerNativeModel(app, workspace, write)
  app.get('/api/claude/settings', async (req, res) => {
    const id = projectId.safeParse(req.query.project)
    if (!id.success) throw failure('请选择项目。')
    const data = await nativeSettings(await workspace(id.data))
    res.json(req.query.defaults === '1' ? data.defaults : data)
  })
  app.patch('/api/claude/settings', async (req, res) => {
    const input = saveSchema.safeParse(req.body)
    if (!input.success) throw failure('配置参数无效，请检查选项和输入范围。')
    const { project, scope, revision, patch } = input.data
    const cwd = await workspace(project)
    await write(cwd, scope, () => persist(cwd, scope, revision, patch))
    res.json(await nativeSettings(cwd))
  })
  return () => writing
}
