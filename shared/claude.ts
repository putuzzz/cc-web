// JSON contract for the local Claude Code bridge. All paths relative to /api/claude.
import type { ModelUsage } from './pricing'
export type Mode = 'default' | 'plan' | 'acceptEdits' | 'auto' | 'dontAsk'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ToolInput = Record<string, unknown>
// Latest context occupancy and effective window, both in tokens. Unlike the
// turn's billable input/output totals, this does not sum multiple tool calls.
export type ContextUsage = { used: number; limit: number }
// Project-relative paths. Counts are absent if the CLI cannot supply a
// reliable patch or before/after snapshots for this file.
export type FileChange = { path: string; snapshot?: string; additions?: number; deletions?: number }
export type McpInfo = {
  name: string
  status: string
  source?: string
  scope?: string
  version?: string
  issue?: string
  tools?: { name: string; description?: string; readOnly?: boolean; destructive?: boolean }[]
}
export type Model = {
  value: string
  displayName: string
  description: string
  resolvedModel?: string
  supportsEffort?: boolean
  supportedEffortLevels?: Effort[]
  supportsAdaptiveThinking?: boolean
  supportsThinkingOff?: boolean
  supportsAutoMode?: boolean
}
export type Command = { name: string; description: string; argumentHint: string; builtin?: boolean }

// GET /capabilities?project=... returns Capabilities
export type Capabilities = {
  version: string
  outputStyles?: string[]
  models: Model[]
  commands: Command[]
  agents: { name: string; description: string; model?: string }[]
  mcp: McpInfo[]
  mcpError?: string
}

// GET /sessions?project=... returns { sessions: SessionSummary[] }
// PATCH /sessions/:id body { project, title?: string, archived?: boolean } returns { ok: true }
export type SessionSummary = {
  id: string
  title: string
  updatedAt: number
  branch?: string
  archived?: boolean
}

// GET /sessions/:id?project=... returns { messages: HistoryMessage[] }
export type HistoryMessage = {
  id: string
  role: 'user' | 'assistant'
  compacted?: boolean
  usage?: ModelUsage[]
  parts: (
    | { type: 'text' | 'thinking'; text: string }
    | { type: 'image'; dataUrl: string }
    | {
        type: 'tool'
        id: string
        name: string
        input: ToolInput
        result?: string
        isError?: boolean
        parentId?: string
        outcome?: 'skipped' | 'denied' | 'stopped' | 'unknown'
        startedAt?: number
        durationMs?: number
      }
  )[]
}

// Optional workbench overrides. Missing keys inherit Claude Code's settings.
export type ClaudePreferences = {
  language?: string
  outputStyle?: string
  instructions?: string
  autoCompactEnabled?: boolean
  autoCompactWindow?: number
  autoMemoryEnabled?: boolean
  includeGitInstructions?: boolean
  hideCommitAttribution?: boolean
  hidePrAttribution?: boolean
  maxTurns?: number
  maxBudgetUsd?: number
  disallowedTools?: ('Bash' | 'Edit' | 'Write' | 'WebFetch' | 'WebSearch')[]
}

// POST /prepare accepts only new-session launch settings, never conversation data.
export type SessionOptions = {
  project: string
  claude?: ClaudePreferences
  inheritMode?: boolean
  model?: string
  providerId?: string
  providerRevision?: string
  agent?: string
  mode?: Mode
  effort?: Effort
  thinking?: boolean
}

// POST /run JSON body, response is newline-delimited JSON (one RunEvent per line).
export type RunRequest = SessionOptions & {
  resumable?: boolean
  runId: string // crypto.randomUUID()
  prompt: string
  images?: string[] // base64 data URLs
  sessionId?: string // resume
  fork?: boolean
  // Only valid when forking. Keep the source session intact.
  resumeSessionAt?: string
}

export type PermissionEvent = {
  type: 'permission'
  requestId: string
  toolId: string
  name: string // AskUserQuestion, ExitPlanMode, Bash, ...
  input: ToolInput
  reason?: string
}
export type RunEvent =
  | { type: 'init'; sessionId: string; model: string; tools: string[]; mcp: McpInfo[]; commands: string[] }
  | { type: 'text' | 'thinking'; text: string } // delta, append
  | { type: 'tool'; id: string; name: string; input: ToolInput; parentId?: string }
  | { type: 'result'; id: string; result: string; isError: boolean } // tool result
  | PermissionEvent
  | {
      type: 'permission_closed'
      requestId: string
      toolId?: string
      outcome?: 'skipped' | 'denied' | 'stopped'
    }
  | { type: 'status'; text: string; phase?: string; attempt?: number }
  | {
      type: 'done'
      compacted?: boolean
      checkpoint?: string
      context?: ContextUsage
      changes?: FileChange[]
      sessionId: string
      usage?: ModelUsage[]
      snapshot?: ModelUsage[]
      inputTokens: number
      outputTokens: number
      durationMs: number
      turns: number
    }
  | { type: 'error'; message: string; changes?: FileChange[] }

// POST /permission JSON body. POST /stop accepts { runId }. Both return { ok: true }.
export type Decision = {
  runId: string
  requestId: string
  allow: boolean
  skip?: boolean // AskUserQuestion only
  answers?: Record<string, string> // AskUserQuestion: full question -> selected label(s), joined with ", "
  message?: string // feedback if denied
}
