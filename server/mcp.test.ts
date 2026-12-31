import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mcpMask } from '../shared/mcp.ts'
import { applyMcp, previewMcp, runMcpCli } from './mcp.ts'
import { masked, parseConfig, records } from './mcpConfig.ts'
import { registryPage } from './mcpRegistry.ts'

// Isolate all writes and use a stub process. No real Claude sessions or MCP
// servers are started, and the tests do not need an account or network.
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desk-mcp-')))
  const config = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = root
  t.after(async () => {
    if (config === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = config
    await rm(root, { recursive: true, force: true })
  })
  const cwd = join(root, 'project')
  await mkdir(cwd)
  const cli = join(root, 'cli.mjs')
  await writeFile(
    cli,
    `#!/usr/bin/env node
import { appendFileSync,readFileSync,writeFileSync,existsSync } from 'node:fs'
const [cmd,action,name,...args]=process.argv.slice(2)
const home=process.env.CLAUDE_CONFIG_DIR
if(cmd!=='mcp') process.exit(2)
if(name==='--help'){ console.log('read from stdin'); process.exit(0) }
appendFileSync(home+'/args',JSON.stringify(process.argv.slice(2))+'\\n')
if(action==='login') process.exit(0)
const scope=args.at(-1)
if(args.at(-2)!=='--scope') process.exit(3)
const path=scope==='project'?'.mcp.json':home+'/.claude.json'
const data=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{}
const target=scope==='local'?((data.projects??={})[process.cwd()]??={}):data
const servers=target.mcpServers??={}
if(action==='remove') delete servers[name]
else if(action==='add-json' && args[0]==='-'&&!servers[name]) {
  const value=JSON.parse(readFileSync(0,'utf8'))
  if(value.command==='will-fail'){
    console.error('private-message-that-must-not-leak')
    process.exit(4)
  }
  servers[name]=value
} else process.exit(5)
writeFileSync(path,JSON.stringify(data))`,
    { mode: 0o700 },
  )
  return { cwd, root, cli }
}
const project = 'example'
const service = {
  type: 'http',
  url: 'https://example.invalid/mcp',
  headers: { Authorization: 'Bearer never-return-this' },
} as const

test('MCP plans are non-executing, scope-aware and mask credentials through edit and remove', async (t) => {
  const { root, cwd, cli } = await fixture(t)
  for (const scope of ['local', 'project', 'user'] as const) {
    const config =
      scope === 'project' ? { command: 'echo', args: ['hello'], env: { KEY: '${EXAMPLE_KEY}' } } : service
    const plan = await previewMcp(cwd, { project, scope, name: 'test', config })
    if (scope === 'local') await assert.rejects(readFile(join(root, 'args')), { code: 'ENOENT' })
    assert.doesNotMatch(JSON.stringify(plan.preview), /never-return-this/)
    await applyMcp(plan, cli)
  }
  const rows = (await records(cwd)).map((s) => s.entry)
  assert.deepEqual(
    rows.map((e) => [e.scope, e.shadowed]),
    [
      ['local', false],
      ['project', true],
      ['user', true],
    ],
  )
  assert.doesNotMatch(JSON.stringify(rows), /never-return-this/)
  await assert.rejects(previewMcp(cwd, { project, name: 'test', scope: 'local', config: service }), /已存在/)
  const e = rows[0]
  assert.ok('url' in e.config)
  assert.deepEqual(e.config.headers, { Authorization: mcpMask })
  const updated = await previewMcp(cwd, {
    project,
    ...e,
    config: { ...e.config, headers: { Authorization: mcpMask, 'X-Other': 'a' } },
  })
  await applyMcp(updated, cli)
  const current = await records(cwd)
  assert.deepEqual(current[0].raw, { ...service, headers: { ...service.headers, 'X-Other': 'a' } })
  await assert.rejects(previewMcp(cwd, { project, ...e, remove: true }), /已更新/)
  for (const { entry } of current)
    await applyMcp(await previewMcp(cwd, { project, ...entry, remove: true }), cli)
  assert.deepEqual(await records(cwd), [])
  await runMcpCli(cli, cwd, ['login', 'oauth'])
  const args = await readFile(join(root, 'args'), 'utf8')
  assert.doesNotMatch(args, /never-return-this/)
  assert.match(args, /\["mcp","login","oauth"\]/)
})

test('MCP previews reject leaked secrets, stale writes, credential redirects and linked configs', async (t) => {
  const { cwd, root, cli } = await fixture(t)
  assert.throws(() => parseConfig(service, 'project'), /团队配置/)
  assert.throws(() => parseConfig({ ...service, url: 'http://example.invalid' }, 'local'), /HTTPS/)
  assert.throws(
    () => parseConfig({ ...masked(service), url: 'https://elsewhere.invalid' }, 'local', service),
    /重新输入/,
  )
  assert.throws(() => parseConfig({ command: 'command', args: ['--api-key', 'dontsend'] }, 'user'), /凭证/)
  assert.doesNotMatch(
    JSON.stringify(masked({ command: 'x', args: ['--token', 'dontsend'], env: { X: 'dontsend' } })),
    /dontsend/,
  )
  const input = {
    scope: 'project' as const,
    project,
    name: 'sample',
    config: { command: 'definitely-absent-cmd', args: ['${MISSING_TEST_VARIABLE}'] },
  }
  const plan = await previewMcp(cwd, input)
  assert.match(plan.preview.servers[0].warnings.join(' '), /未找到.*缺少环境变量/)
  const file = join(cwd, '.mcp.json')
  const manual = JSON.stringify({ mcpServers: { sample: { command: 'hand-written' } } })
  await writeFile(file, manual)
  await assert.rejects(applyMcp(plan, cli), /已变化/)
  assert.equal(await readFile(file, 'utf8'), manual)
  await rm(file)
  await symlink(join(root, 'private'), file)
  await assert.rejects(previewMcp(cwd, input), /无法安全读取/)
})

test('MCP batch import and edit roll back only owned entries after native failures', async (t) => {
  const { cwd, cli } = await fixture(t)
  const file = join(cwd, '.mcp.json')
  const current = { mcpServers: { existing: { command: 'untouched' } } }
  await writeFile(file, JSON.stringify(current))
  const body = { project, scope: 'project' as const }
  const plan = await previewMcp(cwd, {
    ...body,
    config: { mcpServers: { first: { command: 'echo' }, second: { command: 'will-fail' } } },
  })
  await assert.rejects(applyMcp(plan, cli), (e) => e instanceof Error && !e.message.includes('private-message'))
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), current)
  const { entry } = (await records(cwd))[0]
  const edit = await previewMcp(cwd, { project, ...entry, config: { command: 'will-fail' } })
  await assert.rejects(applyMcp(edit, cli), /Claude Code/)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), current)
})

test('MCP refuses destructive edits if the native CLI cannot restore from stdin', async (t) => {
  const { cwd, root } = await fixture(t)
  const file = join(cwd, '.mcp.json')
  const current = { mcpServers: { prior: { command: 'echo' } } }
  await writeFile(file, JSON.stringify(current))
  const [{ entry }] = await records(cwd)
  const edit = await previewMcp(cwd, { project, ...entry, config: { command: 'node' } })
  const legacy = join(root, 'legacy.mjs')
  await writeFile(
    legacy,
    `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
if(process.argv.includes('remove')) writeFileSync('.mcp.json','{}')
console.log('MCP configuration')
`,
    { mode: 0o700 },
  )
  await assert.rejects(applyMcp(edit, legacy), /2\.1\.327/)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), current)
})

test('MCP marketplace filters retired records, preserves namespace and prepares pinned command templates', () => {
  const entry = (status: string) => ({
    _meta: { 'io.modelcontextprotocol.registry/official': { status, isLatest: true } },
    server: {
      name: 'io.github.example/test',
      version: '1.0',
      repository: { url: 'javascript:bad' },
      remotes: [
        {
          type: 'streamable-http',
          url: 'https://example.invalid',
          headers: [{ name: 'Authorization', value: 'Bearer {token}' }],
        },
      ],
      packages: [
        {
          registryType: 'npm',
          identifier: '@scope/pkg',
          version: '2.0.1',
          runtimeHint: 'bad',
          transport: { type: 'stdio' },
          packageArguments: [{ type: 'positional', isRequired: true, valueHint: 'path' }],
        },
        { registryType: 'pypi', identifier: 'example', version: '1.0', transport: { type: 'stdio' } },
        {
          registryType: 'oci',
          identifier: 'ghcr.io/example/demo:v3',
          transport: { type: 'stdio' },
          environmentVariables: [{ name: 'KEY', isRequired: true }],
        },
        { registryType: 'npm', identifier: '--untrusted-option', version: '1.0', transport: { type: 'stdio' } },
      ],
    },
  })
  const { servers, cursor } = registryPage({
    servers: [entry('deprecated'), entry('active'), null],
    metadata: { nextCursor: 'next' },
  })
  assert.equal(cursor, 'next')
  assert.equal(servers.length, 1)
  const [s] = servers
  assert.equal(s.name, 'io.github.example/test')
  assert.equal(s.repository, undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(s.templates.map((x) => x.config))), [
    { type: 'http', url: 'https://example.invalid', headers: { Authorization: 'Bearer ${MCP_INPUT_TOKEN}' } },
    { type: 'stdio', command: 'npx', args: ['-y', '@scope/pkg@2.0.1', '${MCP_INPUT_PATH}'] },
    { type: 'stdio', command: 'uvx', args: ['--from', 'example==1.0', 'example'] },
    {
      type: 'stdio',
      command: 'docker',
      args: ['run', '--rm', '-i', '-e', 'KEY', 'ghcr.io/example/demo:v3'],
      env: { KEY: '${MCP_INPUT_KEY}' },
    },
  ])
})
