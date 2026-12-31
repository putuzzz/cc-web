import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { parse as yaml } from 'yaml'
import { z } from 'zod'
import type {
  InstalledSkill,
  SkillDetail,
  SkillFile,
  SkillList,
  SkillRef,
  SkillScope,
  SkillVisibility,
} from '../shared/skills'
import { validPath } from './files.ts'

export class SkillError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}
export function invalid(message: string, status = 422): never {
  throw new SkillError(message, status)
}

export const visibility = z.enum(['on', 'off', 'name-only', 'user-invocable-only'])
// No glob selectors or names which the skills library would normalize to a different folder.
export const skillName = z
  .string()
  .max(128)
  .regex(/^[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?$/)
  .refine((value) => /[a-z0-9]/.test(value) && !Object.hasOwn(Object.prototype, value))
export const scope = z.enum(['project', 'global'])
export const home = () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'))
export const root = (cwd: string, range: SkillScope) => (range === 'project' ? join(cwd, '.claude') : home())
export const destination = (cwd: string, range: SkillScope) => join(root(cwd, range), 'skills')
export const exists = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return
    throw error
  })

export async function safeDir(path: string) {
  const info = await exists(path)
  if (info && !info.isDirectory()) invalid('技能目录不能是链接或普通文件。')
  return !!info
}

export async function readText(path: string) {
  const info = await exists(path)
  if (!info) return
  if (!info.isFile() || info.size > 4 * 1024 * 1024) invalid('文件过大或路径包含链接，请在本机检查配置。')
  return readFile(path, 'utf8')
}

export async function replace(path: string, previous: string | undefined, text: string | undefined) {
  const tmp = path + '.' + randomUUID()
  try {
    if (text !== undefined) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(tmp, text, { flag: 'wx', mode: 0o600 })
    }
    if ((await readText(path)) !== previous) invalid('配置已改变，请刷新后重试。', 409)
    if (text === undefined) await rm(path, { force: true })
    else await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}

function parseSettings(raw?: string): Record<string, unknown> {
  if (raw === undefined) return {}
  try {
    const data = JSON.parse(raw)
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    /* Never reset invalid user settings. */
  }
  invalid('无法读取 Claude Code 设置，请检查 JSON 格式。')
}

async function overrides(cwd: string, settings: string) {
  if (!(await safeDir(cwd))) return {}
  const value = parseSettings(await readText(join(cwd, settings))).skillOverrides
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('请检查 skillOverrides 设置。')
  return value
}

export async function setVisibility(cwd: string, name: string, value: SkillVisibility) {
  const dir = root(cwd, 'project')
  await safeDir(dir)
  const path = join(dir, 'settings.local.json')
  const raw = await readText(path)
  const settings = parseSettings(raw)
  const previous = settings.skillOverrides
  if (previous !== undefined && (!previous || typeof previous !== 'object' || Array.isArray(previous)))
    invalid('请检查 skillOverrides 设置。')
  settings.skillOverrides = { ...(previous as object), [name]: value }
  await replace(path, raw, JSON.stringify(settings, null, 2) + '\n')
}

// The SDK omits disabled skills. Read the actual Claude directories, including skills without
// frontmatter and user-provided symlinks. We can override a linked skill's visibility
// by name without ever traversing the link target.
function description(text: string) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (front) {
    try {
      const item = yaml(front[1], { maxAliasCount: 0, logLevel: 'silent' })
      if (typeof item?.description === 'string') return item.description.trim().slice(0, 500)
    } catch {
      /* Show first text line in malformed user documents. */
    }
  }
  return (
    text
      .slice(front?.[0].length || 0)
      .trim()
      .split('\n')[0]
      ?.replace(/^#+\s*/, '')
      .slice(0, 200) || ''
  )
}

// Include extra files and permissions in change detection, even where skills' native
// lock file only records a remote Git tree or ignores local additions.
export async function snapshot(dir: string, digestOnly = false) {
  if (!(await safeDir(dir))) invalid('技能已移除，请刷新列表。', 409)
  const files = new Map<string, Buffer>()
  const hash = createHash('sha256')
  let bytes = 0,
    count = 0
  async function walk(folder: string, prefix = '') {
    for (const entry of (await readdir(folder)).sort()) {
      const file = join(folder, entry)
      const path = prefix + entry
      const stat = await lstat(file)
      if (!validPath(path) || (!stat.isDirectory() && !stat.isFile()))
        invalid('技能中包含敏感文件、链接或特殊文件，请检查后重试。')
      if (++count > 1600 || path.length > 1024) invalid('技能包含过多文件或路径过长。')
      hash.update(JSON.stringify([path, stat.mode & 0o111, stat.isDirectory() ? null : stat.size]))
      if (stat.isDirectory()) await walk(file, path + '/')
      else {
        bytes += stat.size
        if (bytes > 32 * 1024 * 1024) invalid('单个技能超过 32 MB，无法安全预览。')
        const data = await readFile(file)
        hash.update(data)
        if (!digestOnly || path === 'SKILL.md') files.set(path, data)
      }
    }
  }
  await walk(dir)
  if (!files.has('SKILL.md')) invalid('技能缺少 SKILL.md。')
  return { digest: hash.digest('hex'), files }
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>
export function detail(name: string, current: Snapshot, old?: Snapshot): SkillDetail {
  const warnings: string[] = []
  const files: SkillFile[] = []
  const content = current.files.get('SKILL.md')!.toString('utf8')
  if (content.length > 256 * 1024) invalid('SKILL.md 过大，无法完整预览。')
  if (current.files.has('.claude-plugin/plugin.json'))
    warnings.push('含插件清单，可能同时添加钩子、智能体或 MCP 服务。')
  if (/^hooks\s*:/m.test(content) || /!\x60|^allowed-tools\s*:/m.test(content))
    warnings.push('技能包含钩子、工具授权或动态命令。')
  if ([...current.files.keys()].some((path) => /(^|\/)scripts\/|\.(sh|ps1|bat|js|ts|py|rb|mjs)$/i.test(path)))
    warnings.push('含可执行脚本，请先核实来源并检查内容。')
  let remaining = 300_000
  for (const path of new Set([...current.files.keys(), ...(old?.files.keys() ?? [])])) {
    const data = current.files.get(path),
      before = old?.files.get(path)
    const item: SkillFile = { path, size: data?.length ?? 0 }
    if (old && !(data && before?.equals(data))) {
      if (
        (before?.length ?? 0) + item.size > 96_000 ||
        remaining <= 0 ||
        data?.includes(0) ||
        before?.includes(0)
      ) {
        item.diff = data ? '内容有变化，文件过大或含二进制数据' : '已删除'
      } else {
        item.diff =
          createTwoFilesPatch(
            before ? path : '/dev/null',
            data ? path : '/dev/null',
            before?.toString() ?? '',
            data?.toString() ?? '',
            '',
            '',
            { context: 2, timeout: 100 },
          )?.slice(0, remaining) ?? '内容有变化，无法生成完整差异'
        remaining -= item.diff.length
      }
    } else if (!old && path !== 'SKILL.md' && data && !data.includes(0) && item.size <= remaining) {
      item.diff = data.toString()
      remaining -= item.diff.length
    }
    files.push(item)
  }
  return { name, content, files, warnings }
}

// Private installation receipts bind approval to an actual local destination. A cloned
// skills-lock.json alone cannot authorize replacing or deleting a user's files.
const record = z.object({ source: z.string(), revision: z.string().optional(), digest: z.string() })
export async function records() {
  const dir = join(homedir(), '.claude-code-desk')
  await safeDir(dir)
  const file = join(dir, 'skills.json')
  const raw = await readText(file)
  const items = z.record(z.string(), record).parse(parseSettings(raw))
  return { items, save: () => replace(file, raw, JSON.stringify(items, null, 2) + '\n') }
}

export async function list(cwd: string, filter?: SkillRef): Promise<SkillList> {
  const { items } = await records()
  const local = root(cwd, 'project')
  const skills: InstalledSkill[] = []
  let warning: string | undefined
  let states: Record<string, unknown> = {}
  try {
    states = {
      ...(await overrides(home(), 'settings.json')),
      ...(await overrides(local, 'settings.json')),
      ...(await overrides(local, 'settings.local.json')),
    }
  } catch {
    warning = '部分设置无法读取，技能启用状态可能不准确。'
  }
  for (const range of ['project', 'global'] as const) {
    if (filter && range !== filter.scope) continue
    const dir = destination(cwd, range)
    if (range === 'project' && dir === destination(cwd, 'global')) continue
    try {
      if (!(await safeDir(root(cwd, range))) || !(await safeDir(dir))) continue
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (filter && entry.name !== filter.name) continue
        if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
        const path = join(dir, entry.name)
        const name = entry.name
        const state = visibility.safeParse(states[name])
        const receipt = items[path]
        const row: InstalledSkill = {
          name,
          scope: range,
          path,
          description: '',
          visibility: state.success ? state.data : 'on',
          source: receipt?.source,
          revision: receipt?.revision,
          managed: !!receipt,
          modified: false,
        }
        if (!skillName.safeParse(name).success) row.readOnly = '请在本机管理此名称的技能'
        if (entry.isSymbolicLink()) {
          row.managed = false
          row.source = '外部链接'
          row.revision = undefined
        } else {
          try {
            const text = await readText(join(path, 'SKILL.md'))
            if (text === undefined) continue
            row.description = description(text)
            if (receipt) row.modified = (await snapshot(path, true)).digest !== receipt.digest
          } catch {
            row.readOnly = '目录含链接、受保护或不可读取的文件'
          }
        }
        skills.push(row)
      }
    } catch {
      warning = '部分技能目录不可读取，请检查访问权限和链接。'
    }
  }
  return { skills, warning }
}

export async function installed(cwd: string, ref: SkillRef, mode: 'managed' | 'visibility' | 'detail') {
  const row = (await list(cwd, ref)).skills[0]
  if (!row) invalid('没有找到该技能，请刷新后重试。', 404)
  if (mode !== 'detail' && row.readOnly) invalid(row.readOnly)
  if (mode === 'managed' && (!row.managed || row.modified))
    invalid('技能由外部管理或已有本地修改，请先核对文件。', 409)
  return row
}

export async function inspect(cwd: string, ref: SkillRef): Promise<SkillDetail> {
  const row = await installed(cwd, ref, 'detail')
  const fallback: SkillDetail = { name: row.name, content: row.description, files: [], warnings: [] }
  if (row.readOnly) return { ...fallback, content: row.description || '此目录仅供查看。' }
  if ((await exists(row.path))?.isSymbolicLink())
    return { ...fallback, content: '此技能由外部链接提供，未读取目标文件。' }
  try {
    const result = detail(row.name, await snapshot(row.path))
    const other = destination(cwd, row.scope === 'project' ? 'global' : 'project')
    if (other !== dirname(row.path) && (await exists(join(other, row.name))))
      result.warnings.push('项目和个人目录中均有此技能。个人技能优先，使用方式按名称设置。')
    return result
  } catch {
    // Do not expose arbitrary adjacent files or follow links for external installations.
    if (row.managed || !(await safeDir(row.path))) invalid('无法读取技能文件，请刷新后重试。')
    const content = await readText(join(row.path, 'SKILL.md'))
    return {
      ...fallback,
      content: content?.slice(0, 256 * 1024) || row.description,
      warnings: ['部分附带文件受保护或过大，已隐藏。'],
    }
  }
}
