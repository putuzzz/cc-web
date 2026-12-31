import type { ProviderAuth } from './providers'

export type ProviderPreset = {
  id: string
  name: string
  baseUrl: string
  auth: ProviderAuth
  models: string[]
  docs: string
  note?: string
}

// Base URLs are for Anthropic Messages. The CLI appends /v1/messages.
// The examples are editable suggestions, never an allowlist or an account entitlement.
export const providerPresets: ProviderPreset[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    auth: 'apiKey',
    models: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
    docs: 'https://platform.claude.com/docs/en/models/overview',
    note: '使用 Claude API 密钥，费用按 API 用量结算。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    auth: 'bearer',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    docs: 'https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/claude_code/',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/anthropic',
    auth: 'bearer',
    models: ['kimi-k3.1-pro', 'kimi-k3', 'kimi-k3.1-pro-highspeed'],
    docs: 'https://platform.kimi.com/docs/guide/claude-code-kimi',
    note: '使用 Kimi 开放平台中国站的 API 密钥。',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    auth: 'bearer',
    models: ['glm-5.4', 'glm-5.3-flash'],
    docs: 'https://docs.bigmodel.cn/cn/coding-plan/tool/claude',
  },
  {
    id: 'qwen',
    name: '阿里云百炼',
    // Shared Beijing endpoint. See https://help.aliyun.com/zh/model-studio/base-url
    baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic',
    auth: 'bearer',
    models: ['qwen3.7-max', 'qwen3.6-flash'],
    docs: 'https://help.aliyun.com/zh/model-studio/claude-code',
    note: '默认使用北京地域按量计费地址。订阅套餐需要对应的专属地址和密钥。',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    baseUrl: 'https://api.minimax.cn/anthropic',
    auth: 'bearer',
    models: ['MiniMax-M4'],
    docs: 'https://platform.minimax.cn/docs/m-plan/claude-code',
    note: '使用中国站密钥。MiniMax M4 始终启用思考。',
  },
  {
    id: 'volcengine',
    name: '火山方舟',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/compatible',
    auth: 'bearer',
    models: ['doubao-seed-2-1-pro-260915', 'doubao-seed-2-1-lite-260915'],
    docs: 'https://docs.volcengine.com/docs/ark/ai-tools-claude-code?lang=zh',
    note: '使用按量计费密钥，填写方舟控制台已开通的模型 ID。',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    auth: 'bearer',
    models: ['anthropic/claude-sonnet-5.6', 'openai/gpt-5.4', 'google/gemini-3.5-flash'],
    docs: 'https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration',
    note: '使用 OpenRouter 密钥。GPT、Gemini 等模型的工具调用兼容性因路由而异。',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    auth: 'none',
    models: ['qwen3.5', 'qwen3-coder'],
    docs: 'https://docs.ollama.com/integrations/claude-code',
    note: '先启动本机 Ollama，填写已下载且支持工具调用的模型名。',
  },
]
