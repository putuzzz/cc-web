export type PluginScope = 'local' | 'project' | 'user'
export type PluginAction = 'install' | 'uninstall' | 'enable' | 'disable' | 'update'
export interface PluginItem {
  id: string
  name: string
  market: string
  namespace?: string
  description?: string
  version?: string
  source?: string
  mcpServers: string[]
  enabled?: boolean
  scope?: PluginScope | 'managed'
  readonly?: boolean
  issues?: number
  revision: string
}
export type PluginMarket = { name: string; source?: string }
export interface PluginCatalog {
  installed: PluginItem[]
  available: PluginItem[]
  total: number
  markets: PluginMarket[]
}
export interface PluginPreview {
  token: string
  item: PluginItem
  inventory: { label: string; names: string }[]
  command?: string
}
export type PluginApplyResult =
  { applied: true; unchanged?: boolean } | { applied: false; preview: PluginPreview }
