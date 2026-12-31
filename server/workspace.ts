import { listSessions, getSessionInfo, type SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Express } from 'express'
import type { Project, Recent, WorkspaceInfo } from '../shared/workspace.ts'

const execute = promisify(execFile)
const claude = process.env.CLAUDE_CODE_PATH || 'claude'
const directories = new Map<string, Project>()
function describe(path: string): Project {
  return {
    id: createHash('sha256').update(path).digest('hex').slice(0, 24),
    path,
    name: basename(path) || path,
  }
}
async function allow(path: string) {
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw Error('请选择文件夹')
  const project = describe(canonical)
  directories.set(project.id, project)
  return project
}
export async function resolveWorkspace(id: string) {
  const project = directories.get(id)
  if (!project || (await realpath(project.path)) !== project.path) {
    throw Object.assign(Error('请先重新打开这个项目'), { status: 403 })
  }
  return project.path
}

async function recentSessions(limit = 150, pinned: string[] = []) {
  const sessions: SDKSessionInfo[] = await listSessions({ limit: limit + 1 }).catch(() => [])
  const more = sessions.length > limit
  if (more) sessions.pop()
  const missing = pinned.filter((id) => !sessions.some((s) => s.sessionId === id))
  for (let i = 0; i < missing.length; i += 6) {
    const extra = await Promise.all(
      missing.slice(i, i + 6).map((id) => getSessionInfo(id).catch(() => undefined)),
    )
    for (const s of extra) if (s) sessions.push(s)
  }
  const recent: Recent[] = []
  const projects = new Map(directories)
  for (const s of sessions) {
    if (!s.cwd || !isAbsolute(s.cwd) || s.archived) continue
    const project = describe(s.cwd)
    const title = (s.customTitle || s.summary || s.firstPrompt || '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
    if (!title) continue
    projects.set(project.id, project)
    recent.push({ id: s.sessionId, project, title, updatedAt: s.lastModified, branch: s.gitBranch })
  }
  return { projects: [...projects.values()], recent, more }
}
async function status() {
  const run = (args: string[]) =>
    execute(claude, args, { timeout: 6000, maxBuffer: 32768 })
      .then((r) => r.stdout.trim())
      .catch((error) => (typeof error.stdout === 'string' ? error.stdout.trim() : ''))
  const [version, auth] = await Promise.all([run(['--version']), run(['auth', 'status', '--json'])])
  let loggedIn: boolean | null = null
  try {
    loggedIn = JSON.parse(auth).loggedIn ?? null
  } catch {
    /* Providers without status support. */
  }
  return { version: version.split(' ')[0], loggedIn }
}
export async function registerWorkspace(app: Express) {
  const project = await allow(resolve(process.env.CLAUDE_WORKSPACE || '.'))
  const nativePicker = process.platform === 'darwin'
  let currentStatus = status()
  app.get('/api/bootstrap', async (req, res) => {
    if (req.query.refresh) currentStatus = status()
    const limit = Math.max(150, Math.min(5000, Number.parseInt(String(req.query.limit), 10) || 150))
    const pinned = [
      ...new Set(
        String(req.query.pinned ?? '')
          .split(',')
          .filter((id) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)),
      ),
    ].slice(0, 100)
    const [connection, history] = await Promise.all([currentStatus, recentSessions(limit, pinned)])
    res.json({
      project,
      nativePicker,
      user: userInfo().username,
      ...connection,
      ...history,
    } satisfies WorkspaceInfo)
  })
  app.post('/api/project', async (req, res) => {
    let path = req.body?.path
    if (nativePicker && req.body?.pick === true) {
      try {
        path = (
          await execute(
            '/usr/bin/osascript',
            [
              '-e',
              req.body.purpose === 'skill'
                ? 'POSIX path of (choose folder with prompt "选择包含 SKILL.md 的技能目录或仓库")'
                : 'POSIX path of (choose folder with prompt "选择受信任的 Claude Code 项目")',
            ],
            { timeout: 120000 },
          )
        ).stdout.trim()
        if (req.body.purpose === 'skill') return void res.json({ path })
      } catch {
        res.json({ cancelled: true })
        return
      }
    }
    if (typeof path !== 'string' || !path.trim()) return void res.status(400).json({ error: '请输入项目目录' })
    path = path.trim().replace(/^~(?=\/|$)/, homedir())
    if (!isAbsolute(path)) return void res.status(400).json({ error: '请输入绝对路径' })
    try {
      res.json({ project: await allow(path) })
    } catch {
      res.status(400).json({ error: '无法打开此目录，请检查路径和访问权限' })
    }
  })
}
