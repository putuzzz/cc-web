import { createHash } from 'node:crypto'
import type { Provider } from '../shared/providers'

export function providerBinding(provider: Pick<Provider, 'id' | 'baseUrl' | 'auth'>) {
  // A key can rotate in place. A different destination needs a new selection.
  return createHash('sha256')
    .update(JSON.stringify([provider.id, provider.baseUrl, provider.auth]))
    .digest('hex')
}

export function providerEnvironment(baseUrl: string, model: string) {
  return {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_CUSTOM_HEADERS: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CODE_USE_BEDROCK: '0',
    CLAUDE_CODE_USE_VERTEX: '0',
    CLAUDE_CODE_USE_FOUNDRY: '0',
    CLAUDE_CODE_USE_ANTHROPIC_AWS: '0',
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
  }
}
