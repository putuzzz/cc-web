import type { SessionSummary } from './claude'
export type Project = { id: string; name: string; path: string }
export type Recent = SessionSummary & { project: Project }
export type WorkspaceInfo = {
  project: Project
  user: string
  nativePicker: boolean
  version: string
  loggedIn: boolean | null
  projects: Project[]
  recent: Recent[]
  more?: boolean
}
