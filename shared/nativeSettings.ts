import type { ClaudePreferences, Mode } from './claude'

export type NativeScope = 'global' | 'project'
export type NativeValues = Omit<ClaudePreferences, 'maxTurns' | 'maxBudgetUsd'> & {
  mode?: Mode
  agent?: string
}
export type NativeKey = keyof NativeValues
export type NativePatch = { [K in NativeKey]?: NativeValues[K] | null }
export type NativeLayer = {
  values: NativeValues
  revision: string
  protected: NativeKey[]
  error?: string
  instructionsError?: string
}
export type NativeDefaults = Pick<NativeValues, 'mode' | 'agent'> & { revision: string }
export type NativeSettings = {
  global: NativeLayer
  project: NativeLayer
  globalDir: string
  local: Pick<NativeLayer, 'values' | 'error' | 'protected'>
  defaults: NativeDefaults
}
