// Run after a production build. The Desk server and standalone CLI share only
// temporary files. Each check starts a fresh CLI without SDK launch overrides.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const home = await realpath(await mkdtemp(join(tmpdir(), 'cc-desk-native-')))
const cwd = join(home, 'project')
const configDir = join(home, 'custom-config')
const env = {
  HOME: home,
  PATH: process.env.PATH,
  TMPDIR: home,
  LANG: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: configDir,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ENABLE_TOOL_SEARCH: 'false', // Keep allowed tools visible in the first request.
  ANTHROPIC_API_KEY: 'temporary-native-test',
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost',
}

const calls = []
const mock = createServer(async (req, res) => {
  const path = req.url.split('?')[0]
  if (req.method !== 'POST' || !/^\/(?:(?:alpha|beta)\/)?v1\/messages$/.test(path))
    return res.writeHead(404).end()
  let data = ''
  req.setEncoding('utf8')
  for await (const chunk of req) data += chunk
  const { system, messages, model, stream, tools } = JSON.parse(data)
  if (tools?.length)
    calls.push({
      prompt: JSON.stringify({ system, messages }),
      tools: tools.map((t) => t.name),
      model,
      path,
      key: req.headers['x-api-key'],
      bearer: req.headers.authorization,
    })
  const message = {
    type: 'message',
    role: 'assistant',
    id: 'msg_' + crypto.randomUUID(),
    model,
    stop_sequence: null,
    stop_reason: 'end_turn',
    usage: { input_tokens: 12, output_tokens: 1 },
    content: [{ type: 'text', text: 'ok' }],
  }
  if (!stream) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(message))
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const emit = (event) => res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  emit({ type: 'message_start', message: { ...message, stop_reason: null, content: [] } })
  emit({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  emit({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
  emit({ type: 'content_block_stop', index: 0 })
  emit({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  })
  emit({ type: 'message_stop' })
  res.end()
})

async function checkCli(cliEnv = env) {
  calls.length = 0
  const cli = promisify(execFile)('claude', ['-p', 'Respond with ok.'], {
    cwd,
    env: cliEnv,
    timeout: 30000,
  })
  cli.child.stdin.end()
  const { stdout } = await cli
  assert.equal(stdout.trim(), 'ok')
  assert.ok(calls.length, 'Standalone Claude Code did not call the local Messages API')
  return calls[0]
}

const globalMarker = 'global-' + crypto.randomUUID()
const projectMarker = 'project-' + crypto.randomUUID()
const keys = { alpha: 'test-alpha-' + crypto.randomUUID(), beta: 'test-beta-' + crypto.randomUUID() }
function noProviderSecrets(text) {
  assert.ok(!Object.values(keys).some((key) => text.includes(key)), 'Provider secret exposed')
}
let server
async function stopDesk() {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const closed = once(server, 'exit', { signal: AbortSignal.timeout(3000) })
    process.kill(-server.pid, 'SIGTERM')
    await closed.catch(() => process.kill(-server.pid, 'SIGKILL'))
  }
}
try {
  await mkdir(cwd)
  await mkdir(configDir)
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + mock.address().port

  // Existing settings, free-form markdown, and conditional permission rules
  // must be left intact and must never be returned by the Desk settings API.
  const hidden = 'private-' + crypto.randomUUID()
  const original = {
    language: 'Français',
    env: { NATIVE_TEST_VALUE: hidden },
    permissions: { deny: ['Read(./private/**)'] },
  }
  await writeFile(join(configDir, 'settings.json'), JSON.stringify(original))
  await writeFile(join(cwd, 'CLAUDE.md'), 'Original project instructions\n')

  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--production'], {
    env: { ...env, PORT: String(port), CLAUDE_WORKSPACE: cwd },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const startup = Promise.withResolvers()
  server.stdout.on('data', (chunk) => {
    if (chunk.toString().includes(origin)) startup.resolve()
  })
  server.once('exit', (code) => startup.reject(Error('Server exited with code ' + code)))
  server.on('error', startup.reject)
  const timer = setTimeout(() => startup.reject(Error('Server startup timed out')), 15000).unref()
  await startup.promise
  clearTimeout(timer)
  const index = await fetch(origin)
  assert.ok(index.ok, 'Build the production app before running this test')
  const cookie = index.headers.get('set-cookie').split(';')[0]
  await index.text()
  async function request(path, body, method = body ? 'PATCH' : 'GET') {
    const r = await fetch(origin + '/api/' + path, {
      headers: { cookie, origin, 'content-type': 'application/json' },
      method,
      body: body && JSON.stringify(body),
    })
    const data = await r.text()
    noProviderSecrets(data)
    assert.ok(
      !data.includes(hidden) && !data.includes('Original project instructions'),
      'Raw file contents leaked',
    )
    assert.ok(r.ok, path + ' returned ' + r.status + ' ' + data.slice(0, 150))
    return JSON.parse(data)
  }
  const {
    project: { id: project },
  } = await request('bootstrap')
  const settings = () => request('claude/settings?project=' + project)
  const update = async (scope, patch) => {
    const { revision } = (await settings())[scope]
    return request('claude/settings', { project, scope, revision, patch })
  }
  assert.equal((await settings()).global.values.language, original.language)
  const global = await update('global', {
    language: '简体中文',
    instructions: globalMarker,
    disallowedTools: ['WebFetch'],
  })
  assert.equal(global.global.values.instructions, globalMarker)
  const local = await update('project', {
    language: '日本語',
    instructions: projectMarker,
    disallowedTools: ['Write'],
  })
  assert.equal(local.project.values.instructions, projectMarker)

  const overridden = await checkCli()
  assert.ok(overridden.prompt.includes('日本語') && !overridden.prompt.includes('简体中文'))
  assert.ok(overridden.prompt.includes(globalMarker) && overridden.prompt.includes(projectMarker))
  assert.ok(!overridden.tools.includes('WebFetch') && !overridden.tools.includes('Write'))
  const clear = { language: null, instructions: null, disallowedTools: null }
  await update('project', clear)
  const inherited = await checkCli()
  assert.ok(inherited.prompt.includes('简体中文') && !inherited.prompt.includes('日本語'))
  assert.ok(inherited.prompt.includes(globalMarker) && !inherited.prompt.includes(projectMarker))
  assert.ok(!inherited.tools.includes('WebFetch') && inherited.tools.includes('Write'))
  assert.equal(await readFile(join(cwd, 'CLAUDE.md'), 'utf8'), 'Original project instructions\n')
  await update('global', { ...clear, language: original.language })
  assert.deepEqual(JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8')), original)
  const restored = await checkCli()
  assert.ok(restored.prompt.includes(original.language) && !restored.prompt.includes(globalMarker))
  assert.ok(restored.tools.includes('WebFetch'))
  console.log(
    '✓ Standalone Claude Code loads global and project edits, combined instructions and deny rules, and restored inheritance',
  )
  await checkModels(project, request, original)
} finally {
  await stopDesk()
  mock.close()
  mock.closeAllConnections()
  await rm(home, { force: true, recursive: true, maxRetries: 3 })
}

async function checkModels(project, request, original) {
  const globalFile = join(configDir, 'settings.json')
  const localFile = join(cwd, '.claude/settings.local.json')
  const sharedFile = join(cwd, '.claude/settings.json')
  const sharedText = await readFile(sharedFile, 'utf8')
  const globalBefore = { ...original, model: 'company/original' }
  const localBefore = { env: { UNRELATED_TEST_SETTING: 'keep' }, permissions: { deny: ['Edit(./private/**)'] } }
  await writeFile(globalFile, JSON.stringify(globalBefore))
  await writeFile(localFile, JSON.stringify(localBefore))
  const common = 'company/shared'
  const other = 'company/second'
  const add = async (name, auth) => {
    const { providers } = await request(
      'providers',
      {
        name,
        auth,
        preset: 'custom',
        baseUrl: env.ANTHROPIC_BASE_URL + '/' + name + (name === 'beta' ? '/v1' : ''),
        apiKey: keys[name],
        models: [{ id: common }, { id: other }],
      },
      'POST',
    )
    const provider = providers.find((p) => p.name === name)
    assert.ok(provider.hasKey && !('apiKey' in provider))
    return provider
  }
  const alpha = await add('alpha', 'apiKey')
  const beta = await add('beta', 'bearer')
  const state = () => request('claude/model?project=' + project)
  const select = async (scope, provider, model = null) => {
    const { revision } = (await state())[scope]
    const result = await request('claude/model', {
      project,
      scope,
      revision,
      model,
      providerId: provider?.id,
      providerRevision: provider?.revision,
    })
    assert.deepEqual((await state()).effective, result.effective)
    assert.equal(result[scope].managed, !!provider)
    if (provider) {
      assert.equal(result[scope].model, model)
      assert.equal(result[scope].providerId, provider.id)
      assert.equal(result.effective.scope, scope)
      assert.equal(result.effective.model, model)
      assert.equal(result.effective.providerId, provider.id)
    } else if (scope === 'project') {
      assert.equal(result.effective.providerId, alpha.id)
      assert.equal(result.effective.model, common)
    } else {
      assert.equal(result.effective.providerId, undefined)
      assert.equal(result.effective.model, globalBefore.model)
    }
    assert.equal(await readFile(sharedFile, 'utf8'), sharedText, 'Shared project settings were modified')
    for (const entry of await readdir(cwd, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) noProviderSecrets(await readFile(join(entry.parentPath, entry.name), 'utf8'))
    }
  }
  // A standalone CLI must resolve both the host and its credentials from
  // native settings. Some CLI versions send the same helper token in both headers.
  const routedEnv = { ...env }
  delete routedEnv.ANTHROPIC_API_KEY
  delete routedEnv.ANTHROPIC_BASE_URL
  const verify = async (provider, model) => {
    const call = await checkCli(routedEnv)
    assert.equal(call.path, '/' + provider.name + '/v1/messages')
    assert.equal(call.model, model)
    const key = keys[provider.name]
    if (provider.auth === 'apiKey' || call.key !== undefined) assert.ok(call.key === key, 'Incorrect x-api-key')
    if (provider.auth === 'bearer' || call.bearer !== undefined)
      assert.ok(call.bearer === 'Bearer ' + key, 'Incorrect authorization')
  }
  await select('global', alpha, common)
  await verify(alpha, common)
  await select('project', beta, common)
  await verify(beta, common)
  await select('project', beta, other)
  await verify(beta, other)
  await select('project', null)
  assert.deepEqual(JSON.parse(await readFile(localFile, 'utf8')), localBefore)
  await verify(alpha, common)
  await select('global', null)
  assert.deepEqual(JSON.parse(await readFile(globalFile, 'utf8')), globalBefore)
  const restored = await checkCli()
  assert.equal(restored.model, globalBefore.model)
  assert.equal(restored.path, '/v1/messages')
  assert.ok(restored.key === env.ANTHROPIC_API_KEY)
  await select('project', beta, other)
  await stopDesk()
  await verify(beta, other)
  console.log(
    '✓ Independent CLI switches providers and model IDs, restores prior settings and runs with the Desk offline',
  )
}
