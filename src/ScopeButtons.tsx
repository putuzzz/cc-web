import { Folder, Globe } from 'lucide-react'
import type { NativeScope } from '../shared/nativeSettings'

export function ScopeButtons({
  scope,
  change,
  disabled,
  path,
}: {
  scope: NativeScope
  change: (value: NativeScope) => void
  disabled?: boolean
  path?: string
}) {
  return (
    <div role="group" aria-label="配置范围">
      <button
        type="button"
        aria-pressed={scope === 'global'}
        disabled={disabled}
        onClick={() => change('global')}
      >
        <Globe />
        全局
      </button>
      <button
        type="button"
        title={path}
        aria-pressed={scope === 'project'}
        disabled={disabled}
        onClick={() => change('project')}
      >
        <Folder />
        当前项目
      </button>
    </div>
  )
}
