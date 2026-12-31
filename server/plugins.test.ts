import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import express, { type ErrorRequestHandler } from 'express'
import { registerPlugins } from './plugins.ts'
import type { PluginCatalog, PluginPreview } from '../shared/plugins.ts'

// A CLI fixture avoids accessing the developer's account or modifying configured marketplaces.
const script = `#!/usr/bin/env node
const fs=require('node:fs')
const args=process.argv.slice(2)
function output(v) { console.log(JSON.stringify(v)) }
if (args[0]!=='plugin') process.exit(1)
const id='docs@sample'
const version=fs.readFileSync('version','utf8')
if(args[1]==='marketplace') output([{name:'sample', url:'https://user:secret@host/catalog?key=secret'}])
else if(args[1]==='list'){
  const installed=[
    {id,version,scope:'project',enabled:true, mcpServers:{git:{headers:{authorization:'secret'}}}},
    {id:'wrong@sample',scope:'local',projectPath:'/some-other-project',enabled:true},
    {id:'policy@sample',scope:'managed',requiredByOrganization:true,enabled:true}
  ]
  output(args.includes('--available') ? {installed,available:[{pluginId:'actions@sample',version,source:{source:'command',command:'do not return this'}}]}:installed)
} else if(args[1]==='details'){
  console.log('Component inventory')
  console.log('  Skills (1)  find-docs')
  console.log('  Hooks (2)  secret')
  console.log('  MCP servers (1)  git')
  console.log('\\nPermissions\\n  secret')
}else{
  fs.appendFileSync('calls',JSON.stringify(args)+'\\n')
  if(args[1]==='install' && !args.includes('--accept-command')){
    console.log('CLI instructions containing secret')
    output({outcome:'failed',shownCommand:{pluginId:args[2],command:'demo --generate',sha256:'a'.repeat(64)}})
    process.exitCode=1
  }else output({outcome:'ok'})
}
`

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'cc-plugins-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const cli = join(cwd, 'test-cli')
  const version = join(cwd, 'version')
  await writeFile(cli, script, { mode: 0o700 })
  await writeFile(version, '1')
  const app = express()
  app.use(express.json())
  const changed: boolean[] = []
  registerPlugins(
    app,
    (_, global) => changed.push(global),
    () => cli,
    async (id) => (id === 'workspace' ? cwd : '/other-workspace'),
  )
  app.use(((err, _req, res, _next) =>
    res.status(err.status || 500).json({ error: err.message })) as ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const call = async <T>(method: string, body: object = {}, status = 200): Promise<T> => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/plugins/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'workspace', ...body }),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    assert(!JSON.stringify(result).includes('secret'))
    return result
  }
  return { call, version, changed, calls: () => readFile(join(cwd, 'calls'), 'utf8').catch(() => '') }
}

test('插件只展示当前项目与已脱敏的清单，确认绑定版本、范围与工作区', async (t) => {
  const { call, version, changed, calls } = await fixture(t)
  const { installed, markets } = await call<PluginCatalog>('list')
  assert.equal(installed.length, 2)
  assert.deepEqual(installed[0].mcpServers, ['git'])
  assert.equal(markets[0].source, 'https://host/catalog')
  assert.equal(installed[1].readonly, true)
  const { id, scope, revision } = installed[0]
  const data = { id, scope, revision, action: 'uninstall' }
  await call('preview', { ...data, id: '--all' }, 422)
  await call('preview', { ...data, scope: 'user' }, 409)
  const { token, inventory } = await call<PluginPreview>('preview', data)
  assert.deepEqual(
    inventory.map((i) => i.names),
    ['find-docs', '2 项', 'git'],
  )
  await call('apply', { project: 'other', token }, 409)
  await writeFile(version, '2')
  await call('apply', { token }, 409)
  assert.equal(await calls(), '')
  await writeFile(version, '1')
  const preview = await call<PluginPreview>('preview', data)
  await call('apply', { token: preview.token })
  assert.deepEqual(JSON.parse(await calls()), [
    'plugin',
    'uninstall',
    id,
    '--scope',
    'project',
    '--json',
    '--keep-data',
  ])
  assert.deepEqual(changed, [false])
})

test('市场命令必须单独确认，只接受 CLI 提供的相同命令指纹，拒绝重复授权', async (t) => {
  const { call, changed, calls } = await fixture(t)
  const { available } = await call<PluginCatalog>('list', { discover: true, query: 'actions' })
  assert(!JSON.stringify(available).includes('do not return'))
  const { id, revision } = available[0]
  const { token } = await call<PluginPreview>('preview', { id, revision, action: 'install', scope: 'user' })
  assert.equal(await calls(), '')
  const { preview } = await call<{ preview: PluginPreview }>('apply', { token })
  assert.equal(preview.command, 'demo --generate')
  assert.deepEqual(changed, [])
  await call('apply', { token }, 409)
  await call('apply', { token: preview.token, digest: 'b'.repeat(64) }, 422)
  await call('apply', { token: preview.token })
  await call('apply', { token: preview.token }, 409)
  const args = ['plugin', 'install', id, '--scope', 'user', '--json']
  assert.deepEqual(
    (await calls())
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)),
    [args, [...args, '--accept-command', 'a'.repeat(64)]],
  )
  assert.deepEqual(changed, [true])
})
