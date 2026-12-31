// POST /api/skills/<action>. Every body includes { project: string }.
export type SkillScope = 'project' | 'global'
export type SkillVisibility = 'on' | 'name-only' | 'user-invocable-only' | 'off'
export type SkillRef = { name: string; scope: SkillScope }
export type InstalledSkill = SkillRef & {
  description: string
  visibility: SkillVisibility
  source?: string
  revision?: string
  path: string
  managed: boolean
  modified: boolean
  readOnly?: string
}
export type SkillList = { skills: InstalledSkill[]; warning?: string }
export type SkillHit = { name: string; source: string; installs: number }
export type SkillSearch = { skills: SkillHit[] }
export type SkillCandidate = { name: string; description: string; path: string }
export type SkillSourceInfo = { id: string; source: string; revision?: string; skills: SkillCandidate[] }
export type SkillFile = { path: string; size: number; diff?: string }
export type SkillDetail = {
  name: string
  content: string
  files: SkillFile[]
  warnings: string[]
}
export type SkillPreview = {
  id: string
  source: string
  revision?: string
  scope: SkillScope
  target: string
  skills: SkillDetail[]
  unchanged: boolean
}
// list {} => SkillList
// search { query } => SkillSearch
// source { source } => SkillSourceInfo
// preview { id: source.id, names: string[], scope } => SkillPreview
// check { name, scope } => SkillPreview (update preview for one managed skill)
// detail { name, scope } => SkillDetail
// install { id: preview.id } => { ok: true } (also used for updates)
// visibility { name, scope, visibility } => { ok: true }
// remove { name, scope } => { ok: true }
// discard { id } => { ok: true } (cancel source or preview, optional)
