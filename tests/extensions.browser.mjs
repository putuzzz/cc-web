// Exercises a production build with the local Claude Code CLI. No user settings, API requests or external services.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const home = await realpath(await mkdtemp(join(tmpdir(), 'cc-ext-')))
const cwd = join(home, 'project')
const source = join(home, 'source')
const env = {
  HOME: home,
  PATH: process.env.PATH,
  TMPDIR: home,
  LANG: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  CLAUDE_WORKSPACE: cwd,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_API_KEY: 'local-test',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1,localhost',
}
const errors = []
let browser, server, page
const screenshots = process.env.EXT_SCREENSHOTS
async function inspect(name) {
  const modal = page.locator('.extensions')
  await expect(modal).toBeVisible()
  const overflow = await modal.evaluate((el) =>
    [el, ...el.querySelectorAll('.ext-scroll,.ext-detail,footer,.ext-filter,.ext-nav,.dialog-heading')]
      .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 2)
      .map((node) => node.className),
  )
  assert.deepEqual(overflow, [], name)
  if (screenshots) await modal.screenshot({ path: join(screenshots, name + '.png') })
}
try {
  await mkdir(cwd)
  for (const skill of ['code-review', 'frontend-design']) {
    await mkdir(join(source, skill), { recursive: true })
    await writeFile(
      join(source, skill, 'SKILL.md'),
      '---\nname: ' +
        skill +
        '\ndescription: ' +
        (skill === 'code-review' ? '审查改动，检查潜在问题与测试覆盖。' : '设计清晰易用的前端页面。') +
        '\n---\nOnly use this skill when asked.\n',
    )
  }
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  // Local stdio fixture serves just a handshake and a tools list.
  const fixture = join(home, 'fixture.mjs')
  await writeFile(
    fixture,
    `import {createInterface} from 'node:readline'
 for await(const line of createInterface({input:process.stdin})){
   const {method,id,params}=JSON.parse(line)
   if(id==null)continue
   const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'demo',version:'1.0'}}:method==='tools/list'?{tools:[{name:'sample_read',description:'读取示例',inputSchema:{type:'object',properties:{}}}]}:{}
   console.log(JSON.stringify({id,jsonrpc:'2.0',result}))
 }`,
  )
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--production'], {
    env: { ...env, PORT: String(port) },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await once(server.stdout, 'data')
  browser = await chromium.launch({ channel: 'chrome', headless: true, env })
  page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/'))
      errors.push(r.status() + ' ' + r.url() + ' ' + (await r.text().catch(() => '')))
  })
  await page.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(origin + '/')
      ? r.continue()
      : r.abort(),
  )
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const tab = (name) => page.getByRole('tab', { name, exact: true })
  const dialog = page.getByRole('dialog')
  await page.goto(origin)
  await btn('技能').click()
  await btn('导入').click()
  await page.getByPlaceholder('例如 anthropics/skills').fill(source)
  await btn('读取技能').click()
  await page.getByRole('button', { name: /安装到 ·/ }).click()
  await btn('个人 · 所有项目').click()
  await page.getByRole('button', { name: /安装到 · 个人/ }).click()
  await btn('当前项目 · 可共享').click()
  await page.getByRole('checkbox', { name: /code-review/ }).check()
  await inspect('select-skills')
  await btn('预览安装').click()
  await expect(dialog).toContainText('Only use this skill')
  await inspect('preview-skill')
  await btn('安装 1 个技能').click()
  await expect(btn('管理 code-review')).toBeVisible()
  await expect(btn('管理 frontend-design')).toHaveCount(0)
  await expect(dialog.locator('.ext-row').filter({ hasText: 'code-review' })).toContainText('已启用', {
    timeout: 20000,
  })
  await inspect('installed-skills')
  const skillPath = join(source, 'code-review', 'SKILL.md')
  await writeFile(skillPath, (await readFile(skillPath, 'utf8')) + 'Check code comments.\n')
  await btn('管理 code-review').click()
  await btn('检查更新').click()
  await expect(dialog.locator('.ext-diff')).toContainText('+Check code comments.')
  await btn('确认更新').click()
  await expect(btn('管理 code-review')).toBeVisible()
  assert.match(await readFile(join(cwd, '.claude/skills/code-review/SKILL.md'), 'utf8'), /Check code comments/)
  await btn('管理 code-review').click()
  await page.getByRole('button', { name: /使用方式 ·/ }).click()
  await btn('已停用').click()
  await expect(page.getByRole('button', { name: /使用方式 · 已停用/ })).toBeVisible()
  await btn('返回').click()
  await expect(dialog.locator('.ext-row').filter({ hasText: 'code-review' })).toContainText('已停用')
  await btn('管理 code-review').click()
  await page.getByRole('button', { name: /使用方式 ·/ }).click()
  await btn('允许自动使用').click()
  await expect(page.getByRole('button', { name: /使用方式 · 允许/ })).toBeVisible()
  await btn('返回').click()
  await tab('发现技能').click()
  await expect(dialog.locator('.ext-filter')).toHaveCount(1)
  await inspect('discover-skills')
  await page.getByRole('button', { name: /浏览插件市场/ }).click()
  await expect(tab('插件市场')).toHaveAttribute('aria-selected', 'true')
  await btn('返回').click()
  await tab('命令').click()
  await page.getByPlaceholder('搜索命令…').fill('help')
  await page.getByPlaceholder('搜索命令…').press('Enter')
  await expect(page.getByRole('textbox', { name: '向 Claude 发送消息' })).toHaveValue(/^\/help\s*$/)
  console.log('✓ Local multi-skill selection, preview, install, SDK refresh, visibility and command insertion')
  await btn('MCP 服务').click()
  await btn('添加').click()
  await tab('远程服务').click()
  await btn('API Key').click()
  await page.getByLabel('请求头值 1').fill('mock-private-token')
  await page.getByPlaceholder('例如 github').fill('demo')
  await page.getByPlaceholder('https://example.com/mcp').fill('https://example.com/mcp')
  await inspect('new-http')
  await btn('预览配置').click()
  await expect(btn('确认添加')).toBeVisible()
  assert.ok(!(await dialog.innerText()).includes('mock-private-token'))
  await btn('取消').click()
  await tab('本地命令').click()
  await page.getByPlaceholder(/可执行文件名/).fill(process.execPath)
  await page.getByLabel(/参数 · 每行一个/).fill(fixture)
  await inspect('new-command')
  await btn('预览配置').click()
  await btn('确认添加').click()
  await expect(btn('查看 demo')).toBeVisible()
  await expect(dialog.locator('.ext-row')).toContainText('已连接', { timeout: 20000 })
  await inspect('mcp-list')
  await btn('查看 demo').click()
  await expect(dialog).toContainText('sample_read')
  await inspect('mcp-detail')
  await btn('停用服务').click()
  await expect(btn('启用服务')).toBeVisible({ timeout: 20000 })
  await btn('启用服务').click()
  await expect(btn('重新连接')).toBeVisible({ timeout: 20000 })
  await btn('重新连接').click()
  await expect(dialog.getByRole('status')).toHaveCount(0, { timeout: 20000 })
  await expect(dialog).toContainText('sample_read')
  await btn('编辑配置').click()
  await btn('添加环境变量').click()
  await page.getByLabel('环境变量名称 1').fill('DEMO')
  await page.getByLabel('环境变量值 1').fill('sample')
  await btn('预览配置').click()
  await btn('确认保存修改').click()
  await btn('查看 demo').click()
  await expect(dialog).toContainText('DEMO')
  await btn('移除').click()
  await btn('确认移除').click()
  await expect(dialog).toContainText('还没有配置 MCP 服务', { timeout: 20000 })
  console.log('✓ Masked remote preview, local stdio handshake, tools, toggle, reconnect, edit and last removal')
  await page.setViewportSize({ width: 360, height: 760 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await tab('发现服务').click()
  await inspect('discover-mobile')
  // An identically named server from another namespace must not be picked.
  await page.route('**/api/mcp/search', async (route) => {
    const { query } = route.request().postDataJSON()
    const item = {
      name: 'io.github.github/github-mcp-server',
      suggestedName: 'github-mcp-server',
      description: 'Example server',
      version: '1.0',
      templates: [{ label: 'HTTP', config: { type: 'http', url: 'https://example.com/mcp' }, notes: [] }],
    }
    assert.equal(query, item.name)
    await route.fulfill({ json: { servers: [{ ...item, name: 'other/github-mcp-server' }, item] } })
  })
  await page.getByRole('button', { name: /GitHub.*github-mcp-server/ }).click()
  await expect(dialog).toContainText('io.github.github/github-mcp-server')
  await page.getByRole('button', { name: /HTTP.*example/ }).click()
  await expect(page.getByPlaceholder('https://example.com/mcp')).toHaveValue('https://example.com/mcp')
  await btn('返回').click()
  await btn('返回').click()
  await btn('添加').click()
  await btn('API Key').click()
  await inspect('small-http')
  await tab('粘贴 JSON').click()
  await page
    .getByLabel('JSON 配置')
    .fill(
      JSON.stringify({ mcpServers: { demo: { type: 'stdio', command: process.execPath, args: [fixture] } } }),
    )
  await btn('预览配置').click()
  await expect(btn('确认添加')).toBeVisible()
  await inspect('preview-json')
  await btn('取消').click()
  await btn('关闭').click()
  await page.setViewportSize({ width: 1200, height: 840 })
  await btn('技能').click()
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(btn('管理 code-review')).toBeVisible()
  await inspect('small-skills')
  await btn('管理 code-review').click()
  await inspect('small-skill-detail')
  await btn('卸载').click()
  await btn('确认卸载').click()
  await expect(btn('管理 code-review')).toHaveCount(0)
  await expect
    .poll(() =>
      readFile(join(cwd, '.claude/skills/code-review/SKILL.md')).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false)
  assert.deepEqual(errors, [])
  console.log('✓ Mobile dark theme, JSON import preview and managed uninstall')
} catch (e) {
  console.error(
    errors,
    await page
      ?.getByRole('dialog')
      .innerText({ timeout: 1000 })
      .catch(() => ''),
  )
  throw e
} finally {
  await browser?.close()
  if (server?.pid)
    try {
      process.kill(-server.pid, 'SIGTERM')
    } catch {}
  await rm(home, { recursive: true, force: true })
}
