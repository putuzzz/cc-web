import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import {
  query,
  type CanUseTool,
  type Options,
  type Query,
  type SDKSessionInfo,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { RunRequest } from '../shared/claude'

// One open input pipe per CLI. A result ends a turn, not the iterator.
// The permission handler belongs to the active HTTP request only.
export class ClaudeSession {
  private readonly input = new PassThrough({ objectMode: true })
  private pending?: ReturnType<Query['next']>
  readonly client: Query
  private approve?: CanUseTool
  version = ''

  constructor(
    options: Options,
    private readonly gateway?: { activate: () => void; close: () => void },
  ) {
    this.client = query({
      prompt: this.input,
      options: {
        ...options,
        canUseTool: (...args) =>
          this.approve?.(...args) ?? Promise.resolve({ behavior: 'deny', message: '本轮对话已结束。' }),
      },
    })
  }

  submit(content: SDKUserMessage['message']['content'], approve: CanUseTool) {
    this.approve = approve
    this.gateway?.activate()
    this.input.write({
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content },
    } satisfies SDKUserMessage)
  }

  next() {
    const message = this.pending ?? this.client.next()
    this.pending = undefined
    return message
  }

  waitForInput(discard: () => void) {
    this.approve = undefined
    // If the CLI exits or starts producing unsolicited output while parked,
    // don't let that output become the answer to a future prompt.
    this.pending = this.client.next()
    this.pending.then(discard, discard)
  }

  close = () => {
    this.approve = undefined
    this.gateway?.close()
    this.client.close()
    this.input.end()
  }
}

// Only compare launch options and file metadata. Never read credentials or
// include prompts, attachments or permission decisions in a cache key.
export async function sessionConfig(cwd: string, data: Partial<RunRequest>) {
  // A budget is cumulative per query(), so each send needs its own process.
  if (data.claude?.maxBudgetUsd !== undefined) return
  // Custom instructions are never sent to /prepare. After an actual run,
  // allow follow-ups on this transcript without putting prompt text in the key.
  const settingsKey = data.claude && createHash('sha256').update(JSON.stringify(data.claude)).digest('hex')
  const user = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const files = [
    join(user, 'settings.json'),
    join(user, 'skills'),
    join(cwd, '.claude/skills'),
    join(user, 'CLAUDE.md'),
    join(cwd, '.claude/settings.json'),
    join(cwd, '.claude/settings.local.json'),
    join(cwd, '.claude/CLAUDE.md'),
    join(cwd, '.mcp.json'),
    join(cwd, 'CLAUDE.md'),
  ]
  const revisions = await Promise.all(
    files.map(async (file) => {
      try {
        const info = await stat(file)
        return [info.ino, info.mtimeMs, info.size]
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return null
      }
    }),
  ).catch(() => undefined)
  if (!revisions) return
  return JSON.stringify([
    cwd,
    revisions,
    data.model ?? 'default',
    data.providerId,
    data.providerRevision,
    data.agent,
    data.mode ?? 'default',
    !!data.inheritMode,
    data.effort,
    data.thinking,
    settingsKey,
  ])
}

function key(config: string, info?: SDKSessionInfo) {
  if (!info) return config
  return [config, info.sessionId, info.lastModified, info.fileSize].join(':')
}

export class IdleSession {
  private idle?: { session: ClaudeSession; key: string; timer: NodeJS.Timeout }
  // Invalidating an in-flight turn must not interrupt it or let it replace a newer idle process.
  revision = 0

  invalidate() {
    this.revision++
    this.clear()
  }

  get occupied() {
    return !!this.idle
  }

  hasBlank(config: string) {
    return this.idle?.key === key(config)
  }

  clear = () => {
    if (!this.idle) return
    clearTimeout(this.idle.timer)
    this.idle.session.close()
    this.idle = undefined
  }

  take(config?: string, info?: SDKSessionInfo) {
    const idle = this.idle
    if (!idle) return
    if (!config || idle.key !== key(config, info)) {
      this.clear()
      return
    }
    clearTimeout(idle.timer)
    this.idle = undefined
    return idle.session
  }

  park(session: ClaudeSession, config: string, info?: SDKSessionInfo) {
    this.clear()
    // Allow reading time between turns. Unused blank processes expire sooner.
    const timer = setTimeout(this.clear, info ? 300_000 : 90_000).unref()
    this.idle = { session, key: key(config, info), timer }
    session.waitForInput(() => {
      if (this.idle?.timer === timer) this.clear()
    })
  }
}
