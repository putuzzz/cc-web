// Bundled as a standalone, dependency-free apiKeyHelper in the user's private
// directory. Never import code from the CLI's (potentially untrusted) cwd.
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import type { Provider } from '../shared/providers'
import { providerBinding } from './providerRoute.ts'

function settingsUrl(file: string) {
  if (!existsSync(file)) return
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error()
  const errors: ParseError[] = []
  const settings = parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  })
  if (errors.length) throw Error()
  return settings?.env?.ANTHROPIC_BASE_URL as string | undefined
}

function credential() {
  const binding = process.argv[2]
  const file = join(__dirname, 'providers.json')
  if (!lstatSync(file).isFile()) throw Error()
  const entries: (Provider & { apiKey?: string })[] = JSON.parse(readFileSync(file, 'utf8'))
  const provider = entries.find((p) => providerBinding(p) === binding)
  if (!provider?.apiKey || !/^[\x21-\x7e]+$/.test(provider.apiKey)) throw Error()

  // The helper's own env can still contain the *user* URL during a project
  // request. Resolve the settings files before handing out a credential.
  const global = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const cwd = process.cwd()
  const local = (root: string) => settingsUrl(join(root, '.claude/settings.local.json'))
  let url =
    local(cwd) ?? settingsUrl(join(cwd, '.claude/settings.json')) ?? settingsUrl(join(global, 'settings.json'))
  for (let root = cwd; ; root = dirname(root)) {
    if (existsSync(join(root, '.git'))) {
      if (root !== cwd && root !== homedir()) url = local(root) ?? url
      break
    }
    if (root === dirname(root)) break
  }
  if (url !== provider.baseUrl.replace(/\/v1$/, '')) throw Error()
  return provider.apiKey
}

try {
  process.stdout.write(credential())
} catch {
  // Even a JSON parse error can contain a fragment of a key.
  process.stderr.write('服务商连接已变化，请在 cc-web 重新选择模型。\n')
  process.exitCode = 1
}
