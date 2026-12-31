// Only these public fields may cross the browser boundary in a response.
export type ProviderAuth = 'apiKey' | 'bearer' | 'none'
export type ProviderModel = { id: string; name?: string }
export type Provider = {
  id: string
  name: string
  preset: string
  baseUrl: string
  auth: ProviderAuth
  hasKey: boolean
  models: ProviderModel[]
  revision: string
}

// Existing providers require both id and revision. Leave apiKey blank to keep
// the current credential on the same endpoint.
export type ProviderDraft = Omit<Provider, 'id' | 'revision' | 'hasKey'> & {
  id?: string
  revision?: string
  apiKey?: string
}
