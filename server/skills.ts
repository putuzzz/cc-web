import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Express } from 'express'
import type { SkillSource, SkillsConfig } from 'skills'
import { z } from 'zod'
import type { SkillPreview, SkillScope, SkillSearch, SkillSourceInfo } from '../shared/skills'
import { resolveWorkspace } from './workspace.ts'
import {
  detail,
  destination,
  exists,
  inspect,
  installed,
  invalid,
  list,
  readText,
  records,
  replace,
  root,
  safeDir,
  scope,
  setVisibility,
  SkillError,
  skillName,
  snapshot,
  visibility,
} from './skillsFiles.ts'

const [major, minor] = process.versions.node.split('.').map(Number)
const outdated = major < 22 || (major === 22 && minor < 20)
const agents = ['claude-code']
const updateNode = '安装和搜索技能需要 Node.js 22.20 或更高版本。'
const repository = /^\w[\w.-]*\/\w[\w.-]*(?:@\w[\w.-]*)?$/
const stale = '安装内容或配置已变化，请重新预览。'

async function library() {
  if (outdated) invalid(updateNode)
  return import('skills')
}

async function sourcePath(cwd: string, input: string) {
  if (/[\x00-\x1f\\]/.test(input) || input.split('/').includes('..'))
    invalid('请使用完整路径或有效的仓库地址。')
  const expanded = input.replace(/^~(?=\/|$)/, homedir())
  if (isAbsolute(expanded) || expanded.startsWith('./') || expanded === '.') {
    const path = resolve(cwd, expanded)
    if (!(await safeDir(path))) invalid('找不到本地技能目录。')
    return path
  }
  if (repository.test(input)) return input
  if (/^git@[a-z0-9.-]+:[\w./-]+$/i.test(input)) return input
  const url = URL.parse(input)
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /\s/.test(input)
  )
    invalid('请输入 GitHub 仓库、HTTPS Git 地址、SSH 仓库或本地目录。地址中不能包含密钥。')
  return input
}

type Source = {
  cwd: string
  handle: SkillSource
  config: SkillsConfig
  info: SkillSourceInfo
  timer: NodeJS.Timeout
  update: boolean
}
type Change = { name: string; before?: string; digest: string }
type Plan = { source: Source; scope: SkillScope; changes: Change[]; lock: string | undefined }

async function configFor(cwd: string) {
  return (await (await library()).loadConfig({ cwd })).config
}

async function open(cwd: string, input: string) {
  const source = await sourcePath(cwd, input)
  const config = await configFor(cwd)
  const api = await library()
  const handle = await api.resolveSource(source, { cwd, config, signal: AbortSignal.timeout(90_000) })
  const skills = handle.skills
    .filter((item) => skillName.safeParse(item.name).success)
    .map(({ name, description, path }) => ({ name, description: description.slice(0, 500), path: path ?? '.' }))
  if (!skills.length) {
    await handle.dispose()
    invalid('未发现可安装的技能，请检查 SKILL.md 的名称与描述。')
  }
  const info: SkillSourceInfo = { id: randomUUID(), source, revision: handle.source.commit, skills }
  return { cwd, handle, info, config }
}

async function copySkills(source: Source, names: string[], cwd: string, range: SkillScope, lockfile: boolean) {
  const { installSkills } = await library()
  const result = await installSkills(source.handle, {
    cwd,
    config: source.config,
    agents,
    skills: names,
    scope: range,
    mode: 'copy',
    lockfile: lockfile && source.config.lockfile !== false,
    gitignore: false,
    telemetry: false,
    symlinks: 'reject',
    duplicates: 'error',
  })
  if (
    result.failed.length ||
    result.installed.length !== names.length ||
    !names.every((name) =>
      result.installed.some((item) => item.skill === name && item.path === join(destination(cwd, range), name)),
    )
  )
    invalid('部分技能无法安装，请检查访问权限、同名冲突与 skills.config.yaml。')
}

// Reuse the library's selection, filtering and symlink checks. The only files shown in
// the preview are the ones the package actually copies to a throwaway Claude project.
async function stage<T>(source: Source, names: string[], inspect: (dir: string) => Promise<T>) {
  const tmp = await mkdtemp(join(tmpdir(), 'cc-skill-'))
  try {
    await copySkills(source, names, tmp, 'project', false)
    return await inspect(destination(tmp, 'project'))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

async function target(cwd: string, range: SkillScope) {
  await safeDir(root(cwd, range))
  const dir = destination(cwd, range)
  if (range === 'project' && destination(cwd, 'global') === dir)
    invalid('当前目录与个人技能目录重合，请选择「个人 · 所有项目」或切换项目。')
  await safeDir(dir)
  const api = await library()
  if (
    range === 'global' &&
    api.getSupportedAgents().find((agent) => agent.id === 'claude-code')?.globalSkillsDir !== dir
  )
    invalid('技能目录与 Claude Code 配置不一致，请检查 CLAUDE_CONFIG_DIR。')
  const { lockFiles } = await api.listSkills({ cwd, agents, scope: range })
  const lockfile = lockFiles[range]
  await safeDir(dirname(lockfile))
  return { dir, lockfile, lock: await readText(lockfile) }
}

function version(commit: string | undefined, changes: Change[]) {
  if (commit) return commit
  const hash =
    changes.length === 1
      ? changes[0].digest
      : createHash('sha256')
          .update(JSON.stringify(changes.map((c) => [c.name, c.digest])))
          .digest('hex')
  return 'SHA-256 · ' + hash.slice(0, 12)
}

async function preview(source: Source, range: SkillScope, names: string[]) {
  if (
    !names.length ||
    new Set(names).size !== names.length ||
    names.some((name) => !source.info.skills.some((item) => item.name === name))
  )
    invalid('请重新选择要安装的技能。')
  const { cwd } = source
  const { dir, lock } = await target(cwd, range)
  const changes: Change[] = []
  const view: SkillPreview = {
    id: randomUUID(),
    scope: range,
    source: source.info.source,
    revision: source.info.revision,
    target: dir,
    skills: [],
    unchanged: true,
  }
  const other = destination(cwd, range === 'global' ? 'project' : 'global')
  await stage(source, names, async (stageDir) => {
    for (const name of names) {
      const folder = join(dir, name)
      const next = await snapshot(join(stageDir, name))
      let previous
      if (source.update) {
        const item = await installed(cwd, { name, scope: range }, 'managed')
        if (item.source !== source.info.source) invalid(stale, 409)
        previous = await snapshot(folder)
      } else if (await exists(folder)) invalid(`已存在同名技能「${name}」，请在详情中检查更新。`, 409)
      if (previous?.digest !== next.digest) view.unchanged = false
      const info = detail(name, next, previous)
      if (dir !== other && (await exists(join(other, name))))
        info.warnings.push('其他范围已有同名技能，Claude Code 会优先使用个人技能。')
      changes.push({ name, digest: next.digest, before: previous?.digest })
      view.skills.push(info)
    }
  })
  if (!view.unchanged && range === 'project' && source.config.lockfile !== false)
    view.skills[0].warnings.push('将同步更新项目的 skills-lock.json，记录技能来源和版本。')
  view.revision = version(source.info.revision, changes)
  return { plan: { source, scope: range, changes, lock }, view }
}

async function preflight(cwd: string, range: SkillScope, changes: Change[], source?: Source) {
  const config = await configFor(cwd)
  if (source) {
    if (JSON.stringify(source.config) !== JSON.stringify(config)) invalid(stale, 409)
    // Local handles point to mutable directories, unlike remote temporary clones.
    if (source.handle.source.type === 'local') {
      await stage(
        source,
        changes.map((change) => change.name),
        async (staged) => {
          for (const { name, digest } of changes) {
            if ((await snapshot(join(staged, name), true)).digest !== digest) invalid(stale, 409)
          }
        },
      )
    }
  }
  const { dir, lockfile, lock } = await target(cwd, range)
  const store = await records()
  const shared = join(range === 'project' ? cwd : homedir(), '.agents')
  await safeDir(shared)
  await safeDir(join(shared, 'skills'))
  for (const change of changes) {
    const path = join(dir, change.name)
    // The package can also clean its shared canonical copy when uninstalling.
    // Never allow this to affect a different agent's skill.
    if (await exists(join(shared, 'skills', change.name)))
      invalid('此名称被其他客户端共享，请在原安装工具中管理。', 409)
    if (change.before) {
      if (store.items[path]?.digest !== change.before || (await snapshot(path, true)).digest !== change.before)
        invalid(stale, 409)
    } else if (await exists(path)) invalid(stale, 409)
  }
  return { store, config, dir, lockfile, lock }
}

// A concurrent external skills CLI may have installed a different skill. Never
// replace its lock entries with our old snapshot while rolling back this batch.
async function restoreLock(path: string, original: string | undefined, names: string[]) {
  const current = await readText(path)
  if (current === original) return
  if (!current) invalid(stale, 409)
  const schema = z.looseObject({ skills: z.record(z.string(), z.unknown()) })
  const state = schema.parse(JSON.parse(current))
  const previous = original ? schema.parse(JSON.parse(original)).skills : {}
  for (const name of names) {
    if (Object.hasOwn(previous, name)) state.skills[name] = previous[name]
    else delete state.skills[name]
  }
  const next =
    !original && !Object.keys(state.skills).length ? undefined : JSON.stringify(state, null, 2) + '\n'
  await replace(path, current, next)
}

// Receipt and lock writes are part of the same operation. Keep independent backups
// of the selected folders, never the entire .claude directory or user settings.
async function apply(cwd: string, range: SkillScope, changes: Change[], plan?: Plan) {
  const { store, config, dir, lockfile, lock } = await preflight(cwd, range, changes, plan?.source)
  if (plan && lock !== plan.lock) invalid(stale, 409)
  const names = changes.map((change) => change.name)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const backup = await mkdtemp(join(dirname(dir), '.skill-backup-'))
  let keepBackup = false
  try {
    for (const { name, before } of changes) {
      if (before) await cp(join(dir, name), join(backup, name), { recursive: true })
    }
    try {
      if (plan) {
        const { source } = plan
        await copySkills(source, names, cwd, range, true)
        for (const change of changes) {
          const { name, digest } = change
          const path = join(dir, name)
          if ((await snapshot(path, true)).digest !== digest) invalid(stale, 409)
          store.items[path] = {
            source: source.info.source,
            revision: version(source.info.revision, [change]),
            digest,
          }
        }
      } else {
        const result = await (
          await library()
        ).removeSkills(names, { cwd, config, scope: range, agents, telemetry: false })
        if (result.failed.length || result.removed.length !== 1 || (await exists(join(dir, names[0]))))
          invalid('移除失败，请检查是否有其他工具共用该技能。')
        delete store.items[join(dir, names[0])]
      }
      await store.save()
    } catch (error) {
      try {
        for (const { name, before } of changes) {
          const path = join(dir, name)
          await rm(path, { recursive: true, force: true })
          if (before) await rename(join(backup, name), path)
        }
        await restoreLock(lockfile, lock, names)
      } catch {
        keepBackup = true
        invalid(`自动恢复失败，备份保留在 ${backup}。`, 500)
      }
      throw error
    }
  } finally {
    if (!keepBackup) await rm(backup, { recursive: true, force: true })
  }
}

const id = z.uuid()
const ref = { name: skillName, scope }
const base = z.object({ project: z.string().min(1).max(4096) })
const knownErrors: Record<string, string> = {
  SKILLS_DUPLICATE_SKILL_NAME: '来源中有同名技能，请改用明确的子目录。',
  SKILLS_SKILL_CONTAINS_SYMLINKS: '技能包含符号链接，请先移除链接。',
  SKILLS_SEARCH_FAILED: '无法连接技能目录，请重试或从本地导入。',
  SKILLS_GIT_AUTH_FAILED: '仓库认证失败，请检查本机 Git 的访问权限。',
  SKILLS_GIT_CLONE_TIMEOUT: '读取仓库超时，请稍后重试或从本机目录导入。',
  SKILLS_GIT_CLONE_FAILED: '无法读取 Git 仓库，请检查地址、网络和访问权限。',
  SKILLS_SOURCE_FETCH_FAILED: '无法获取技能来源，请检查仓库地址或本机路径。',
  SKILLS_NO_TARGET_AGENTS: '当前安装策略未允许 Claude Code，请检查技能配置。',
  SKILLS_INVALID_LOCAL_LOCK: '项目的 skills-lock.json 格式有误，请修复后重试。',
  SKILLS_INVALID_GLOBAL_LOCK: '个人技能的锁文件无法读取，请检查本机技能配置。',
  SKILLS_NO_VALID_SKILLS: '没有找到有效的 SKILL.md，请检查名称和描述。',
  SKILLS_CONFIG_PARSE_ERROR: '技能配置格式有误，请检查 skills.config.yaml。',
}

export function registerSkills(
  app: Express,
  changed: (cwd: string, global: boolean) => void,
  workspace = resolveWorkspace,
) {
  const sources = new Map<string, Source>()
  const plans = new Map<string, Plan>()
  let saving = false

  function discard(source: Source) {
    clearTimeout(source.timer)
    sources.delete(source.info.id)
    for (const [key, plan] of plans) if (plan.source === source) plans.delete(key)
    void source.handle.dispose().catch(() => {})
  }
  async function acquire(cwd: string, input: string, update = false) {
    const data = await open(cwd, input)
    const oldest = sources.values().next().value
    if (sources.size >= 12 && oldest) discard(oldest)
    const source: Source = { ...data, update, timer: setTimeout(() => discard(source), 600_000).unref() }
    sources.set(source.info.id, source)
    return source
  }
  async function makePreview(source: Source, range: SkillScope, names: string[]) {
    const { view, plan } = await preview(source, range, names)
    if (!sources.has(source.info.id)) invalid(stale, 409)
    for (const [key, other] of plans) if (other.source === source) plans.delete(key)
    plans.set(view.id, plan)
    return view
  }
  async function mutation(cwd: string, global: boolean, operation: () => Promise<void>) {
    if (saving) invalid('正在保存其他技能，请稍后重试。', 409)
    saving = true
    try {
      await operation()
      changed(cwd, global)
      return { ok: true }
    } finally {
      saving = false
    }
  }
  function post<T extends z.ZodRawShape>(
    action: string,
    shape: T,
    fn: (cwd: string, input: z.output<z.ZodObject<T>>) => Promise<unknown>,
  ) {
    app.post('/api/skills/' + action, async (req, res) => {
      const project = base.safeParse(req.body)
      const payload = z.object(shape).safeParse(req.body)
      if (!project.success || !payload.success) invalid('请核对技能名称、来源和安装范围。')
      const cwd = await workspace(project.data.project)
      try {
        res.json(await fn(cwd, payload.data))
      } catch (error) {
        if (error instanceof SkillError) throw error
        const code = error instanceof Error && 'code' in error ? String(error.code) : ''
        // Library diagnostics may contain private clone URLs or terminal output.
        invalid(
          knownErrors[code] ||
            (action === 'search'
              ? '技能目录暂时不可用，请稍后重试。'
              : '技能操作失败，请检查来源、访问权限与本地配置。'),
        )
      }
    })
  }
  post('list', {}, async (cwd) => {
    const data = await list(cwd)
    if (outdated) data.warning = updateNode
    return data
  })
  post('search', { query: z.string().trim().min(1).max(120) }, async (cwd, { query }): Promise<SkillSearch> => {
    const found = await (
      await library()
    ).searchSkills(query, { cwd, limit: 30, signal: AbortSignal.timeout(12_000) })
    return {
      skills: found.skills
        .filter((hit) => repository.test(hit.source) && skillName.safeParse(hit.name).success)
        .map(({ name, source, installs }) => ({ name, source, installs: installs || 0 })),
    }
  })
  post(
    'source',
    { source: z.string().trim().min(1).max(2048) },
    async (cwd, data) => (await acquire(cwd, data.source)).info,
  )
  post('preview', { id, scope, names: z.array(skillName).min(1).max(32) }, async (cwd, data) => {
    const source = sources.get(data.id)
    if (!source || source.cwd !== cwd || source.update) invalid('来源已过期，请重新选择。', 409)
    return makePreview(source, data.scope, data.names)
  })
  post(
    'detail',
    {
      scope,
      name: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[^.\/\\][^\/\\]*$/),
    },
    inspect,
  )
  post('check', ref, async (cwd, data) => {
    const skill = await installed(cwd, data, 'managed')
    const source = await acquire(cwd, skill.source!, true)
    try {
      return await makePreview(source, data.scope, [data.name])
    } catch (error) {
      discard(source)
      throw error
    }
  })
  post('install', { id }, async (cwd, data) => {
    const plan = plans.get(data.id)
    if (!plan || plan.source.cwd !== cwd) invalid('预览已过期，请重新确认安装。', 409)
    return mutation(cwd, plan.scope === 'global', async () => {
      plans.delete(data.id)
      // Closing the modal may send a concurrent discard. The apply operation now
      // owns the source and releases it itself, including on rollback.
      clearTimeout(plan.source.timer)
      sources.delete(plan.source.info.id)
      try {
        await apply(cwd, plan.scope, plan.changes, plan)
      } finally {
        discard(plan.source)
      }
    })
  })
  post('visibility', { ...ref, visibility }, async (cwd, data) =>
    mutation(cwd, false, async () => {
      await installed(cwd, data, 'visibility')
      await setVisibility(cwd, data.name, data.visibility)
    }),
  )
  post('remove', ref, async (cwd, data) =>
    mutation(cwd, data.scope === 'global', async () => {
      const item = await installed(cwd, data, 'managed')
      const { digest } = await snapshot(item.path, true)
      await apply(cwd, data.scope, [{ name: data.name, before: digest, digest }])
    }),
  )
  post('discard', { id }, async (cwd, data) => {
    const source = sources.get(data.id)
    const plan = plans.get(data.id)
    if (source?.cwd === cwd) discard(source)
    if (plan?.source.cwd === cwd) {
      plans.delete(data.id)
      if (plan.source.update) discard(plan.source)
    }
    return { ok: true }
  })
}
