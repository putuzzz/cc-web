import type { NativeScope } from './nativeSettings'

export type NativeModelLayer = {
  revision: string
  managed: boolean
  changed?: boolean
  model?: string
  providerId?: string
  error?: string
}
export type NativeModels = Record<NativeScope, NativeModelLayer> & {
  effective: Pick<NativeModelLayer, 'model' | 'providerId' | 'changed'> & {
    scope?: NativeScope
  }
}
