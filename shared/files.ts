export interface FileEntry {
  name: string
  directory: boolean
}

export interface FileTree {
  entries: FileEntry[]
  truncated: boolean
}

export interface FileSearch {
  files: string[]
  truncated: boolean
}

/** Only the selected project and a verified path may resolve a transient turn patch. */
export interface FileTarget {
  path: string
  line?: number
  snapshot?: string
  fromTurn?: boolean
}

export interface GitChange {
  path: string
  status: string
  staged: boolean
  unstaged: boolean
}

export interface GitSummary {
  branch: string | null
  changes: GitChange[]
  truncated: boolean
}

export interface GitBranch {
  name: string
  remote: boolean
  upstream?: string
  occupied?: boolean
  /** For a remote ref, the tracking branch to switch to or create. */
  localName?: string
  blocked?: string
}

export interface GitBranches {
  current: string | null
  /** Opaque revision covering HEAD, available refs and the working tree's dirty state. */
  head: string
  dirty: boolean
  subdirectory?: boolean
  branches: GitBranch[]
}

export interface FilePreview {
  kind: 'text' | 'image' | 'binary'
  content: string
  size: number
  truncated: boolean
  revision?: string
}

export interface FileDiff {
  revision?: string
  sections: {
    kind: 'staged' | 'unstaged' | 'untracked' | 'turn'
    text: string
    truncated: boolean
  }[]
}
