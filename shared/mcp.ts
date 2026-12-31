// POST /api/mcp/<action>. All requests include project (workspace ID).
export const mcpScopes = ['local', 'project', 'user'] as const
export type McpScope = (typeof mcpScopes)[number]
export type McpConfig =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | {
      type: 'http' | 'sse' | 'ws'
      url: string
      headers?: Record<string, string>
      oauth?: { clientId: string; callbackPort?: number }
    }

// list { project } -> { servers: McpEntry[] }. Masked fields survive edits if left intact.
export const mcpMask = '••••••••'
export type McpEntry = {
  name: string
  scope: McpScope
  config: McpConfig
  shadowed?: boolean
  readOnly?: boolean // advanced, unsupported or managed configuration
  revision: string
}

// search { project, query: string, cursor?: string } -> McpSearch
export type McpTemplate = { label: string; config: McpConfig; notes: string[] }
export type McpCatalogItem = {
  name: string // full registry namespace
  suggestedName: string // default Claude Code server name
  description: string
  version: string
  repository?: string
  templates: McpTemplate[]
}
export type McpSearch = { servers: McpCatalogItem[]; cursor?: string }

// preview { project, scope, name?, config?, revision?, remove? } -> McpPreview
// New: config is a single config + name or { mcpServers: {...} }.
// Edit/remove: send existing name, scope, revision. Remove: omit config and set remove: true.
export type McpPreview = {
  token: string
  scope: McpScope
  action: 'add' | 'edit' | 'remove'
  servers: { name: string; config: McpConfig; warnings: string[] }[]
}
// apply { project, token } -> { ok:true }
// login { project, name } -> { ok:true } after Claude Code opens browser and authorization completes
