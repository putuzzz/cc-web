import { useState } from 'react'
import { SkillManager } from './SkillManager'
import { McpManager } from './McpManager'
import { PluginManager } from './PluginManager'
import type { ManagerProps } from './extensionUI'
import './extensions.css'

export default function ExtensionManager(
  props: Omit<ManagerProps, 'plugins'> & { mode: 'skills' | 'mcp' | 'plugins' },
) {
  const [plugin, open] = useState<string | undefined>(props.mode === 'plugins' ? '' : undefined)
  if (plugin !== undefined)
    return (
      <PluginManager
        project={props.project.id}
        key={props.project.id}
        initialPlugin={plugin === '@discover' ? undefined : plugin || undefined}
        initialDiscover={plugin === '@discover'}
        onClose={props.close}
        onBack={props.mode === 'plugins' ? props.close : () => open(undefined)}
        onChanged={() => props.refresh()}
      />
    )
  const Manager = props.mode === 'skills' ? SkillManager : McpManager
  return <Manager {...props} plugins={(name) => open(name ?? '')} />
}
