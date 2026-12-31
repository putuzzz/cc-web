// npm run build && node tests/claude.browser.mjs
// Requires local Claude Code, Google Chrome, Node >= 22.13 and a POSIX shell.
// Use the production app, Claude CLI, SDK and browser with a local Messages API and targeted UI fixtures.
import assert from 'node:assert/strict'
import { testInteractions } from './interactions.browser.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createProbe } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const root = fileURLToPath(new URL('..', import.meta.url))
await access(join(root, 'dist/index.html'))
const home = await realpath(await mkdtemp(join(tmpdir(), 'cc-desk-browser-')))
const workspace = join(home, 'demo')
const denied = join(workspace, 'denied.md')
const approved = join(workspace, 'approved.md')
const firstPrompt = '选择配色并写入文件'
const secondPrompt = '继续刚才的对话'
const prefix = '已完成写入。'
const suffix = '配色已保存。'
const followUp = '上次使用的是焦糖橙。'
const firstReply = Promise.withResolvers()
const afterWrite = Promise.withResolvers()
const mobileStart = Promise.withResolvers()
const gate = Promise.withResolvers()
const cancelled = { type: 'text', text: '这句话应该被停止。' }
let interrupted = false
const calls = []
const failures = []
const sharedModel = 'company/test-model-1'
const routed = []
const settingsReply = { type: 'text', text: '已应用工作台设置。' }
let settingsInput

// The CLI may also issue small auxiliary requests. Only full model turns
// containing tool definitions advance the scripted conversation.
const steps = [
  {
    type: 'tool_use',
    id: 'toolu_color',
    name: 'AskUserQuestion',
    input: {
      questions: [
        {
          header: '配色',
          question: '选择一种主题色',
          multiSelect: false,
          options: [
            { label: '焦糖橙', description: '暖色' },
            { label: '天空蓝', description: '冷色' },
          ],
        },
      ],
    },
  },
  { type: 'tool_use', id: 'toolu_deny', name: 'Write', input: { file_path: denied, content: 'blocked' } },
  { type: 'tool_use', id: 'toolu_save', name: 'Write', input: { file_path: approved, content: '焦糖橙' } },
  { type: 'text', text: prefix + suffix },
  { type: 'text', text: followUp },
]

async function messages(req, res) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  const path = req.url.split('?')[0]
  if (path === '/alpha/v1/models' && req.method === 'GET') {
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: sharedModel }, { id: 'company/second' }] }))
    return
  }
  if (!/^\/(?:(?:alpha|beta)\/)?v1\/messages$/.test(path)) {
    res.writeHead(404).end()
    return
  }
  const { messages, tools, model, stream, system } = JSON.parse(body)
  if (tools?.length && model === sharedModel)
    routed.push({ path, key: req.headers['x-api-key'], bearer: req.headers.authorization })
  if (tools?.length) calls.push(messages)
  const step = tools?.length ? steps[calls.length - 1] : undefined
  if (step === settingsReply) settingsInput = { system, messages, toolNames: tools.map((t) => t.name) }
  if (step === steps[0]) await firstReply.promise
  if (step === steps[3]) await afterWrite.promise
  if (step === cancelled) await mobileStart.promise
  const block = step ?? { type: 'text', text: 'ok' }
  const result = {
    id: 'msg_' + crypto.randomUUID(),
    type: 'message',
    role: 'assistant',
    model,
    stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 8, cache_creation_input_tokens: 10, cache_read_input_tokens: 80 },
    content: [block],
  }
  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const emit = (event) => res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  const delta = (text) => emit({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  emit({ type: 'message_start', message: { ...result, content: [], stop_reason: null } })
  emit({
    type: 'content_block_start',
    index: 0,
    content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} },
  })
  if (block.type === 'tool_use') {
    emit({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
    })
  } else if (step === steps[3]) {
    delta(prefix)
    await gate.promise // Held until Playwright has observed the partial answer in the DOM.
    delta(suffix)
  } else if (step === cancelled) {
    // This response deliberately never finishes. Verify cancellation reaches the CLI's HTTP stream.
    res.once('close', () => {
      interrupted = true
    })
    delta('等待取消')
    return
  } else delta(block.text)
  emit({ type: 'content_block_stop', index: 0 })
  emit({
    type: 'message_delta',
    delta: { stop_reason: result.stop_reason, stop_sequence: null },
    usage: { output_tokens: 8 },
  })
  emit({ type: 'message_stop' })
  res.end()
}

const mock = createServer((req, res) => {
  messages(req, res).catch((error) => {
    failures.push(error.message)
    res.destroy()
  })
})
let browser, app

async function availablePort() {
  const offset = Math.floor(Math.random() * 100)
  for (let i = 0; i < 100; i++) {
    const port = 5200 + ((offset + i) % 100)
    const probe = createProbe().listen(port, '127.0.0.1')
    try {
      await once(probe, 'listening')
      await new Promise((resolve) => probe.close(resolve))
      return port
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
    }
  }
  throw Error('All local test ports are in use.')
}

try {
  await mkdir(workspace)
  await writeFile(join(workspace, 'sample-note.md'), '文件引用示例')
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const port = await availablePort()
  const origin = 'http://127.0.0.1:' + port
  // Count CLI launches without capturing prompts, arguments or credentials.
  // This checks reuse directly rather than relying on wall-clock thresholds.
  const cli = join(home, 'counted-claude')
  await writeFile(
    cli,
    `#!/bin/sh
case " $* " in
  *" stream-json "*) echo start >> "$HOME/cli-starts" ;;
esac
exec claude "$@"
`,
    { mode: 0o700 },
  )
  const starts = async () => (await readFile(join(home, 'cli-starts'), 'utf8')).trim().split('\n').length
  // Never inherit provider credentials, npm user configuration or a real session directory.
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: home,
    LANG: 'en_US.UTF-8',
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
  }
  app = spawn('npm', ['start'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      PORT: String(port),
      npm_config_userconfig: '/dev/null',
      CLAUDE_WORKSPACE: workspace,
      CLAUDE_CODE_PATH: cli,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ANTHROPIC_API_KEY: 'local-browser-test-only',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + mock.address().port,
    },
  })
  const startup = Promise.withResolvers()
  app.stdout.on('data', (chunk) => {
    if (chunk.toString().includes(origin)) startup.resolve()
  })
  app.on('error', startup.reject)
  app.once('exit', (code) => startup.reject(Error('npm start exited with code ' + code)))
  app.stderr.on('data', (chunk) => process.stderr.write(chunk))
  const timeout = setTimeout(() => startup.reject(Error('Startup timed out')), 15_000).unref()
  await startup.promise
  clearTimeout(timeout)

  browser = await chromium.launch({ channel: 'chrome', env, headless: true })
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } })
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => failures.push(error.message))
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().includes('/api/'))
      failures.push(response.status() + ' ' + response.url())
  })
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/')
      ? route.continue()
      : route.abort(),
  )
  await page.goto(origin)
  const field = page.getByRole('textbox', { name: '向 Claude 发送消息' })
  const approval = page.locator('.approval')
  const projectHistory = page.locator('.history[data-group="project"]')
  const allHistory = page.locator('.history[data-group="all"]')
  const recent = projectHistory.locator('.recent-open')
  const allRecent = allHistory.locator('.recent-open')
  const recentMenu = projectHistory.getByRole('button', { name: '更多会话操作', exact: true })
  const replies = page.locator('.message.assistant .prose')
  const lastAnswer = page.locator('.message.assistant').last()
  const lastStats = lastAnswer.locator('.message-actions .turn-summary .stats')
  const composer = page.locator('.conversation .compose-area .composer')
  const checkComposerGrowth = async () => {
    const height = () => composer.evaluate((el) => el.offsetHeight)
    await expect(field).toHaveValue('')
    await expect.poll(height).toBeLessThanOrEqual(104)
    const compact = await height()
    await field.fill('第一行\n第二行')
    await expect.poll(height).toBeGreaterThan(compact + 16)
    await field.clear()
    await expect.poll(height).toBe(compact)
  }
  const generation = page.locator('.messages .streaming')
  const activity = generation.getByRole('status')
  const activityTime = generation.locator('.activity-time')
  const staticLogos = page.locator('.messages img[src="/star.svg"]')
  const rays = generation.locator('.activity-star path')
  const expectIdle = async () => {
    await expect(generation).toHaveCount(0)
    await expect(staticLogos).toHaveCount(0)
    await expect(page.locator('.message .author')).toHaveCount(0)
  }
  const expectGenerating = async (label = '正在生成回复') => {
    await expect(activity).toBeVisible()
    await expect(activity).toHaveText(label)
    await expect(activityTime).toHaveText('0 秒')
    await expect(activity).toHaveCSS('animation-name', 'none')
    await expect(activity).toHaveCSS('background-image', 'none')
    await expect(staticLogos).toHaveCount(0)
    await expect(generation.locator('.spin')).toHaveCount(0)
    await expect(rays).toHaveCount(2)
    await expect(rays.first()).toHaveCSS('animation-name', 'star-burst')
    await expect(rays.last()).toHaveCSS('animation-name', 'star-burst')
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const sessionAction = (name) => page.getByRole('menuitem', { name, exact: true }).or(button(name))
  const newChat = page.getByRole('button', { name: /^新建对话/ })
  const sidebar = page.locator('.sidebar')
  const brand = sidebar.locator('.brand')
  await expect(page).toHaveTitle('cc-web')
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', 'data:,')
  const searchButton = brand.getByRole('button', { name: '搜索对话', exact: true })
  const collapseButton = brand.getByRole('button', { name: '收起侧栏', exact: true })
  const searchDialog = page.getByRole('dialog', { name: '搜索对话' })
  const searchInput = searchDialog.getByRole('textbox')
  const archiveButton = searchDialog.getByRole('button', { name: '当前项目归档', exact: true })
  const checkSearchPlacement = async () => {
    await expect(brand).toHaveText('cc-web')
    await expect(brand.locator('img, :scope > svg')).toHaveCount(0)
    await expect(searchButton).toBeVisible()
    await expect(searchButton).toHaveText('')
    await expect(searchButton.locator('svg')).toBeVisible()
    await expect(collapseButton).toBeVisible()
    const search = await searchButton.boundingBox()
    const collapse = await collapseButton.boundingBox()
    assert(search.x + search.width <= collapse.x, 'Search precedes the collapse button')
    assert(Math.abs(search.y + search.height / 2 - collapse.y - collapse.height / 2) < 2)
    assert(await brand.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await expect(sidebar.getByRole('button', { name: '筛选对话' })).toHaveCount(0)
    await expect(sidebar.locator('.recents-head').getByRole('button', { name: '搜索对话' })).toHaveCount(0)
  }
  await expect(page.locator('.project')).toHaveAttribute('title', workspace)
  await expect(recent).toHaveCount(0)
  await checkSearchPlacement()
  const nightSky = page.locator('.landscape .night-sky')
  const daySky = page.locator('.landscape g.day-sky')
  await button('切换为深色').click()
  await expect(nightSky).toBeVisible()
  await expect(daySky).toBeHidden()
  await button('切换为浅色').click()
  await expect(daySky).toBeVisible()
  await expect(nightSky).toBeHidden()

  await expect(page.getByText(/^(了解项目|审查代码|修复 Bug|开发功能)$/)).toHaveCount(0)
  await expect(button('发送')).toBeDisabled()
  await button('项目文件与变更').click()
  await expect(page.locator('.files-panel')).toBeVisible()
  await button('进入沉浸模式').click()
  await expect(page.locator('.sidebar')).not.toBeVisible()
  await expect(page.locator('.files-panel')).not.toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.sidebar')).toBeVisible()
  await expect(page.locator('.files-panel')).toBeVisible()
  await button('项目文件与变更').click()
  await field.fill('检查 @sample')
  await expect(page.getByRole('option', { name: /sample-note.md/ })).toBeVisible()
  await field.press('Tab')
  await expect(field).toHaveValue(/^检查 @sample-note\.md\s*$/)
  await field.fill('/hel')
  await expect(page.getByRole('option', { name: /help/ })).toBeVisible()
  await field.press('Enter')
  await expect(field).toHaveValue(/^\/help\s*$/)
  await field.press('Enter')
  await expect(page.getByRole('dialog', { name: '键盘快捷键' })).toBeVisible()
  await expect(page.getByText('打开终端')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('')
  await expect(button('终端')).toHaveCount(0)
  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.term-panel')).toHaveCount(0)
  const guide = page.getByRole('dialog', { name: 'Claude Code 命令' })
  await button('MCP 服务').click()
  await button('查看管理命令').click()
  await expect(guide.locator('code')).toHaveText(['claude', '/mcp'])
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copiedCommand = text
      delete navigator.clipboard.writeText
    }
  })
  await guide.getByRole('button', { name: '复制' }).last().click()
  await expect.poll(() => page.evaluate(() => window.copiedCommand)).toBe('/mcp')
  await button('返回').click()
  await expect(page.getByRole('dialog', { name: 'MCP 服务' })).toBeVisible()
  await page.keyboard.press('Escape')
  await field.fill('/permissions')
  await button('发送').click()
  await expect(guide.locator('code')).toHaveText(['claude', '/permissions'])
  await page.keyboard.press('Escape')
  assert.equal(calls.length, 0)
  console.log('✓ Clean home, focus mode, @file and /command completion without accidental submission')

  await field.fill(firstPrompt)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expectGenerating('正在处理请求')
  await expect(activityTime).toHaveText('1 秒', { timeout: 3000 })
  await expect.poll(() => calls.length, { timeout: 15_000 }).toBe(1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(rays.first()).toHaveCSS('animation-name', 'none')
  await expect(activity).toHaveCSS('animation-name', 'none')
  await expect(activity).toHaveText('正在处理请求')
  assert.equal(await starts(), 1, 'The first prompt should use the existing discovery process')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  firstReply.resolve()

  await expect(approval).toContainText('选择一种主题色', { timeout: 15_000 })
  await expectIdle()
  const submit = approval.getByRole('button', { name: '提交' })
  await expect(submit).toBeDisabled()
  await approval.getByRole('radio', { name: /焦糖橙/ }).check()
  await submit.click()
  await expect(approval).toContainText('denied.md')
  await approval.getByRole('button', { name: '添加反馈' }).click()
  await approval.getByPlaceholder(/拒绝时/).fill('禁止创建该文件')
  await approval.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(approval).toContainText('approved.md')
  await approval.getByRole('button', { name: '允许一次' }).click()
  await expectGenerating('正在整理结果')
  afterWrite.resolve()
  await expect(replies).toHaveText([prefix])
  await expectGenerating()
  await expect(page.getByRole('button', { name: '停止生成' })).toBeVisible()
  gate.resolve()
  await expect(replies).toHaveText([prefix + suffix])
  await expect(lastStats).toBeVisible()
  await expectIdle()
  await expect(page.locator('.tool-call')).toHaveCount(3)
  await expect(recent).toHaveCount(1)
  await expect(page.locator('.top-title')).toContainText(firstPrompt)
  await expect(composer).toHaveCSS('width', '800px')
  await expect(page.locator('.messages')).toHaveCSS('width', '800px')
  await checkComposerGrowth()
  await expect(page.locator('.turn-change-label')).toContainText('已修改 1 个文件')
  await expect(page.locator('.turn-change-label .turn-delta')).toHaveText('+1−0')
  const actionRows = await lastAnswer
    .locator('.copy-action, .turn-change-label, .stats')
    .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().top))
  assert.equal(new Set(actionRows).size, 1, 'Desktop actions, changes and usage should share a row')
  await page.locator('.turn-change-label').click()
  await expect(page.locator('.changed-files button')).toHaveCount(1)
  await page.locator('.changed-files button').click()
  await expect(page.locator('.ccf-preview')).toContainText('焦糖橙')
  await button('项目文件与变更').click()
  await button('上下文用量').click()
  await expect(page.locator('.context-tokens')).toContainText(/.+ \/ .+ tokens/)
  await page.keyboard.press('Escape')
  await page.locator('.stats').click()
  await expect(page.locator('.turn-breakdown')).toContainText('累计费用')
  await expect(page.locator('.turn-breakdown')).toContainText(
    /会话准备\d+(\.\d+)? (毫秒|秒)就绪后等待\d+(\.\d+)? (毫秒|秒)/,
  )
  const costs = lastAnswer.locator('.usage-highlights dd')
  await expect(costs.last()).toHaveText('80%')
  await lastAnswer.getByRole('button', { name: '缓存命中率' }).click()
  await expect(lastAnswer.locator('.usage-note')).toContainText('320 ÷ 总输入量 400')
  await expect(lastAnswer.locator('.usage-counts dd')).toHaveText(['40', '320', '40', '32'])
  await lastAnswer.getByRole('button', { name: '模型费率' }).click()
  await button('添加费率').click()
  const pricingDialog = page.getByRole('dialog', { name: '模型费率' })
  const rateModel = await pricingDialog.getByLabel('模型 ID').inputValue()
  assert.ok(rateModel)
  await expect(pricingDialog.getByLabel('适用连接')).toHaveValue('local')
  await pricingDialog.locator('input[name=input]').fill('2')
  await page.keyboard.press('Escape')
  await button('继续编辑').click()
  await expect(pricingDialog.locator('input[name=input]')).toHaveValue('2')
  await pricingDialog.getByLabel('计价币种').selectOption('CNY')
  for (const [key, value] of Object.entries({ input: '1', output: '3', cacheRead: '0.5', cacheWrite: '2' }))
    await pricingDialog.locator('input[name=' + key + ']').fill(value)
  await button('保存费率').click()
  await button('完成').click()
  await expect(costs).toHaveText(['¥0.000376', '¥0.000376', '80%'])
  console.log('✓ Successfully edited files, opened file preview, checked context window and turn statistics')
  assert.equal((await readFile(approved, 'utf8')).trim(), '焦糖橙')
  await assert.rejects(access(denied), { code: 'ENOENT' })
  const resultOf = (turn, id) => calls[turn].flatMap((m) => m.content).find((p) => p.tool_use_id === id)
  assert.match(JSON.stringify(resultOf(1, 'toolu_color')), /焦糖橙/)
  assert.match(JSON.stringify(resultOf(2, 'toolu_deny')), /禁止创建该文件/)
  console.log('✓ AskUserQuestion, Write denied, Write accepted, streamed text')

  await page.reload()
  await recent.click()
  await expect(replies).toHaveText([prefix + suffix])
  await expect(page.locator('.tool-call')).toHaveCount(3)
  const rejectedTool = page.locator('.tool-call').filter({ hasText: 'denied.md' })
  await rejectedTool.locator('summary').click()
  await expect(rejectedTool.getByText(/禁止创建该文件/)).toBeVisible()
  await field.fill(secondPrompt)
  await field.press('Enter')
  await expect(replies).toHaveText([prefix + suffix, followUp], { timeout: 15_000 })
  await expect(lastStats).toBeVisible()
  await expect(recent).toHaveCount(1)
  assert.equal(calls.length, steps.length)
  assert.equal(await starts(), 1, 'Reloading the conversation should preserve the ready CLI')
  await lastStats.click()
  await expect(costs).toHaveText(['¥0.000094', '¥0.00047', '80%'])
  await button('设置').click()
  await page.getByRole('dialog').getByRole('button', { name: '模型费率' }).click()
  await pricingDialog.locator('button.price-entry').filter({ hasText: rateModel }).click()
  await button('删除').click()
  await button('确认删除').click()
  await button('完成').click()
  await page.keyboard.press('Escape')
  await expect(costs.first()).toContainText('$')
  await lastStats.click()
  console.log('✓ Cache hit rate, per-turn and cumulative costs, custom price persistence and reset')
  const context = JSON.stringify(calls.at(-1))
  for (const text of [firstPrompt, prefix + suffix, secondPrompt]) assert.ok(context.includes(text))
  assert.deepEqual(failures, [])
  console.log('✓ Reloaded history and continued with the previous Claude context')

  const title = '配色测试记录'
  await recent.hover()
  await expect(recent).toHaveCSS('height', '32px')
  await expect(page.locator('.sidebar nav button').first()).toHaveCSS('height', '36px')
  await recentMenu.click()
  await sessionAction('重命名').click()
  await page.getByRole('dialog').getByRole('textbox').fill(title)
  await button('保存').click()
  await expect(recent).toContainText(title)
  await expect(allRecent).toContainText(title)
  await recent.hover()
  await recentMenu.click()
  await sessionAction('归档').click()
  await expect(recent).toHaveCount(0)
  await expect(allRecent).toHaveCount(0)
  await searchButton.click()
  await expect(searchInput).toBeFocused()
  await searchDialog.getByRole('button', { name: '当前项目', exact: true }).click()
  await expect(searchInput).toBeFocused()
  await searchInput.fill(title)
  await archiveButton.click()
  const archive = page.getByRole('dialog', { name: '已归档的对话' })
  await expect(archive).toContainText(title)
  await archive.locator('.archive-row .menu-item').filter({ hasText: title }).click()
  const archivePreview = page.getByRole('dialog', { name: '查看对话' })
  await expect(archivePreview).toContainText('只读')
  await archivePreview.getByRole('button', { name: '返回', exact: true }).click()
  await archive.getByRole('button', { name: '返回', exact: true }).click()
  await expect(searchInput).toHaveValue(title)
  await expect(searchInput).toBeFocused()
  await expect(searchDialog.locator('.scope-filter [aria-pressed=true]')).toHaveText('当前项目')
  await archiveButton.click()
  await archive.getByRole('button', { name: /恢复/ }).click()
  await page.keyboard.press('Escape')
  await expect(recent).toContainText(title)
  await expect(allRecent).toContainText(title)
  await page.keyboard.press('Meta+k')
  await searchDialog.getByRole('button', { name: '项目正文' }).click()
  await searchInput.fill(secondPrompt)
  await expect(searchDialog.locator('.results button')).toContainText(title)
  await expect(searchDialog.locator('.results button')).toContainText(secondPrompt)
  await page.keyboard.press('Escape')
  await recent.click()
  await expect(replies).toHaveText([prefix + suffix, followUp])
  await newChat.click()
  await expect(page.locator('.welcome h1')).toBeVisible()
  await expect(field).toHaveValue('')
  console.log('✓ Renamed, archived and restored a Claude session, then opened a new thread')

  // Exercise the real picker rather than relying on where the library mounts its file input.
  await button('添加附件或上下文').click()
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('上传图片或文本').click()])
  const text = '附件内容仅应出现一次'
  const sampleImage = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  await picker.setFiles([
    { name: '配色.txt', mimeType: 'text/plain', buffer: Buffer.from(text) },
    { name: 'remove.txt', mimeType: 'text/plain', buffer: Buffer.from('不得发送') },
    { name: 'pixel.png', mimeType: 'image/png', buffer: sampleImage },
  ])
  await button('3 个附件').click()
  await expect(page.getByText('配色.txt', { exact: true })).toBeVisible()
  await expect(page.getByText('pixel.png', { exact: true })).toBeVisible()
  await expect(page.getByTitle('预览 pixel.png').locator('img')).toHaveJSProperty('naturalWidth', 1)
  await page.getByTitle('移除 remove.txt').click()
  await expect(page.getByText('remove.txt', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('')
  const analyzed = '已收到图片和文本。'
  steps.push({ type: 'text', text: analyzed })
  const [sent] = await Promise.all([
    page.waitForRequest('**/api/claude/run'),
    page.getByRole('button', { name: /^发送(附件)?$/ }).click(),
  ])
  const { prompt, images, sessionId } = sent.postDataJSON()
  assert.equal(sessionId, undefined)
  assert.equal(prompt.split(text).length, 2)
  assert.ok(!prompt.includes('不得发送'))
  assert.deepEqual(images, ['data:image/png;base64,' + sampleImage.toString('base64')])
  await expect(replies).toHaveText([analyzed], { timeout: 15_000 })
  await expect(lastStats).toBeVisible()
  assert.equal(await starts(), 2, 'A new thread must have its own CLI')
  await expect(recent).toHaveCount(2)
  const contextWithFiles = JSON.stringify(calls.at(-1))
  assert.ok(contextWithFiles.includes(text) && !contextWithFiles.includes(firstPrompt))
  assert.ok(calls.at(-1).some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image')))
  console.log('✓ Added image/text files, removed an attachment and sent just the remaining attachments')

  steps.push(cancelled)
  await page.setViewportSize({ width: 390, height: 844 })
  await field.fill('现在停止')
  await button('发送').click()
  await expectGenerating('正在处理请求')
  mobileStart.resolve()
  await expect(replies.last()).toContainText('等待取消', { timeout: 15_000 })
  assert.equal(await starts(), 2, 'The stop action should be tested on a reused CLI')
  await expectGenerating()
  const previousReply = page.locator('.message.assistant').first()
  await expect(previousReply.locator('.copy-action')).toBeVisible()
  await expect(previousReply.getByRole('button', { name: '在新分支中重新生成' })).toBeDisabled()
  await button('停止生成').click()
  await expect(button('停止生成')).toHaveCount(0)
  await expectIdle()
  await expect(field).toBeEditable()
  await expect.poll(() => interrupted, { timeout: 5000 }).toBe(true)
  await page.setViewportSize({ width: 1360, height: 880 })
  await recent.filter({ hasText: title }).click()
  await expect(replies).toHaveText([prefix + suffix, followUp])
  await expectIdle()
  assert.equal(calls.length, steps.length)
  assert.deepEqual(failures, [])
  console.log('✓ Stopped a live CLI stream and switched back to the original thread')

  await button('当前会话操作').click()
  await sessionAction('创建分支').click()
  await expect(page.getByText(/发送下一条消息后将创建会话分支/)).toBeVisible()
  const checkResume = async (enabled) => {
    await field.fill('/rewind')
    await button('发送').click()
    if (enabled) {
      await expect(guide.locator('code')).toHaveText([/^claude --resume [\da-f-]{36}$/i, '/rewind'])
      await expect(guide).not.toContainText(branchRun.sessionId)
      await page.keyboard.press('Escape')
    } else {
      await expect(page.locator('.toast')).toContainText('请先发送消息创建分支')
      await expect(guide).toHaveCount(0)
    }
    await expect(field).toHaveValue('')
  }
  await checkResume(false)
  const branchCode = 'const color = "#d77553"'
  const branchPrompt = '在独立分支中生成配色代码'
  steps.push({ type: 'text', text: '**推荐配色**\n\n```ts\n' + branchCode + '\n```' })
  await field.fill(branchPrompt)
  const [branchRequest] = await Promise.all([page.waitForRequest('**/api/claude/run'), field.press('Enter')])
  const branchRun = branchRequest.postDataJSON()
  assert.equal(branchRun.fork, true)
  await expect(replies.last().locator('strong')).toHaveText('推荐配色', { timeout: 15_000 })
  await expect(replies.last().locator('pre code')).toHaveText(branchCode)
  await expect(lastStats).toBeVisible()
  await expect(recent).toHaveCount(3)
  const branchContext = JSON.stringify(calls.at(-1))
  assert.ok(branchContext.includes(followUp) && branchContext.includes(branchPrompt))
  const source = await page.request.get(
    origin + '/api/claude/sessions/' + branchRun.sessionId + '?project=' + branchRun.project,
  )
  assert.equal(source.status(), 200)
  const sourceText = await source.text()
  assert.ok(sourceText.includes(followUp) && !sourceText.includes(branchPrompt))
  assert.equal(calls.length, steps.length)
  assert.deepEqual(failures, [])
  console.log('✓ Forked a session without mutating its source and rendered Markdown with fenced code')

  const turn = async (action, answer) => {
    steps.push({ type: 'text', text: answer })
    const [req] = await Promise.all([page.waitForRequest('**/api/claude/run'), action()])
    await expect(replies.last()).toHaveText(answer, { timeout: 15_000 })
    await expect(lastStats).toBeVisible()
    assert.equal(calls.length, steps.length)
    return req.postDataJSON()
  }
  const checkContext = (includes, excludes) => {
    const content = JSON.stringify(calls.at(-1))
    for (const part of includes) assert.ok(content.includes(part), 'Missing from branch: ' + part)
    for (const part of excludes) assert.ok(!content.includes(part), 'Unexpected in branch: ' + part)
  }
  const clickMessageAction = async (role, index, name) => {
    const row = page.locator('.message.' + role).nth(index)
    await row.hover()
    await row.getByRole('button', { name, exact: true }).click()
  }
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    clickMessageAction('assistant', -1, '导出 Markdown'),
  ])
  assert.match(download.suggestedFilename(), /\.md$/)
  assert.equal((await readFile(await download.path(), 'utf8')).trim(), steps.at(-1).text)
  await download.delete()
  console.log('✓ Exported the original Markdown, including fenced code')

  const alternative = '这是第二轮的另一种回答。'
  const regen = await turn(() => clickMessageAction('assistant', 1, '在新分支中重新生成'), alternative)
  assert.ok(regen.fork && regen.resumeSessionAt)
  assert.equal(regen.prompt, secondPrompt)
  checkContext([firstPrompt, suffix, secondPrompt], [followUp, branchPrompt])
  await expect(replies).toHaveText([prefix + suffix, alternative])
  await button('上一个分支').click()
  await expect(replies.last().locator('pre code')).toHaveText(branchCode)
  await button('下一个分支').click()
  await expect(replies).toHaveText([prefix + suffix, alternative])
  const continuation = '继续重新生成的回答'
  await field.fill(continuation)
  const afterRegen = await turn(() => field.press('Enter'), '分支续写成功。')
  assert.ok(afterRegen.sessionId && afterRegen.sessionId !== regen.sessionId)
  assert.ok(!afterRegen.fork)
  checkContext([firstPrompt, alternative, continuation], [followUp, branchPrompt])
  console.log('✓ Regenerated an earlier answer, navigated both branches and continued the selected transcript')

  const updated = '这次换成海蓝色'
  const editor = page.getByRole('textbox', { name: '编辑消息内容' })
  await clickMessageAction('user', 2, '编辑消息')
  await expect(editor).toHaveValue(continuation)
  await editor.fill(updated)
  const edited = await turn(() => button('保存并发送').click(), '已更新配色。')
  assert.ok(edited.fork && edited.resumeSessionAt)
  assert.equal(edited.sessionId, afterRegen.sessionId)
  assert.equal(edited.prompt, updated)
  checkContext([firstPrompt, alternative, updated], [followUp, branchPrompt, continuation])
  await clickMessageAction('user', 0, '编辑消息')
  await expect(editor).toHaveValue(firstPrompt)
  await button('取消编辑').click()
  await expect(editor).toHaveCount(0)
  const resetRun = await turn(() => clickMessageAction('assistant', 0, '在新分支中重新生成'), '全新首轮。')
  assert.ok(!resetRun.fork && !resetRun.sessionId && !resetRun.resumeSessionAt)
  checkContext([firstPrompt], [suffix, secondPrompt, updated])
  await expect(replies).toHaveText(['全新首轮。'])
  assert.deepEqual(failures, [])
  console.log(
    '✓ Edited at a live checkpoint, cancelled another edit and regenerated the first turn in isolation',
  )

  const selectReply = async () => {
    await replies.last().locator('p').selectText()
    await button('引用').click()
    await expect(page.locator('.quote-draft')).toHaveText('全新首轮。')
  }
  await selectReply()
  await button('移除引用').click()
  await expect(page.locator('.quote-draft')).toHaveCount(0)
  await selectReply()
  const question = '解释这段话'
  await field.fill(question)
  const quoted = await turn(() => field.press('Enter'), '这是对引用的回复。')
  assert.equal(quoted.prompt.split('全新首轮。').length, 2)
  assert.ok(quoted.prompt.includes(question))
  await expect(page.locator('.quote-sent')).toHaveText('全新首轮。')
  await clickMessageAction('user', 1, '编辑消息')
  await expect(editor).toHaveValue(question)
  await expect(page.locator('.edit-composer .quote-draft')).toHaveText('全新首轮。')
  await button('取消编辑').click()
  console.log('✓ Selected, dismissed, sent and reopened a quote in the native edit composer')

  // Simulate a fault before the CLI assigns an id. The next submission must
  // fork at the requested point, even if the selected row holds the original id.
  await page.route(
    '**/api/claude/run',
    (route) =>
      route.fulfill({
        contentType: 'application/x-ndjson',
        body: JSON.stringify({ type: 'error', message: '无法创建分支' }) + '\n',
      }),
    { times: 1 },
  )
  const [broken] = await Promise.all([
    page.waitForRequest('**/api/claude/run'),
    clickMessageAction('assistant', 1, '在新分支中重新生成'),
  ])
  await expect(page.locator('.problem')).toHaveText('无法创建分支')
  await expect(button('重试')).toBeVisible()
  await checkResume(false)
  await field.fill('换一个角度回答')
  const recovered = await turn(() => field.press('Enter'), '已在正确位置恢复。')
  assert.ok(recovered.fork && recovered.resumeSessionAt)
  assert.equal(recovered.sessionId, quoted.sessionId)
  assert.equal(recovered.resumeSessionAt, broken.postDataJSON().resumeSessionAt)
  checkContext(['全新首轮。', '换一个角度回答'], [question, '这是对引用的回复。'])
  await checkResume(true)
  assert.deepEqual(failures, [])
  console.log('✓ Recovered an uninitialized fork and offered CLI instructions only for a usable transcript')

  const shortId = branchRun.sessionId.slice(0, 6)
  await expect(
    projectHistory.locator('.recent[data-session-id="' + branchRun.sessionId + '"]').filter({ hasText: title }),
  ).toHaveCount(1)
  const release = Promise.withResolvers()
  await page.route('**/api/claude/sessions/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  })
  await button('当前会话操作').click()
  await Promise.all([page.waitForRequest((req) => req.method() === 'PATCH'), sessionAction('归档').click()])
  try {
    await page.keyboard.press('Control+k')
    await searchInput.fill(shortId)
    await expect(searchDialog.locator('.results button')).toHaveCount(1)
    await searchDialog.locator('.results button').click()
    await expect(replies).toHaveText([prefix + suffix, followUp])
  } finally {
    release.resolve()
  }
  await expect(page.getByText('已归档', { exact: true })).toBeVisible()
  await expect(replies).toHaveText([prefix + suffix, followUp])
  await field.fill('继续原始记录')
  const original = await turn(() => field.press('Enter'), '已经回到原始记录。')
  assert.equal(original.sessionId, branchRun.sessionId)
  checkContext([firstPrompt, followUp], [alternative, updated, branchPrompt, question])
  assert.deepEqual(failures, [])
  console.log('✓ A delayed archive response did not reset or redirect the newly selected session')

  await page.setViewportSize({ width: 390, height: 844 })
  await button('切换为深色').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await button('展开侧栏').click()
  await expect(sidebar).toBeVisible()
  await checkSearchPlacement()
  await expect(projectHistory.locator('.recent .icon-btn').first()).toBeVisible()
  await expect(allHistory.locator('.recent .icon-btn').first()).toBeVisible()
  const smallTargets = await sidebar
    .locator('button:visible')
    .evaluateAll((buttons) =>
      buttons.filter((b) => b.offsetHeight < 42 || b.offsetWidth < 42).map((b) => b.outerHTML),
    )
  assert.deepEqual(smallTargets, [], 'Mobile sidebar touch targets')
  await searchButton.click()
  await expect(sidebar).toBeHidden()
  await expect(archiveButton).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(searchDialog).toBeHidden()
  await button('展开侧栏').click()
  await collapseButton.click()
  await expect(sidebar).toBeHidden()
  const searchFile = join(workspace, 'SearchBox.tsx')
  const oldCode = 'const delay = 0\nconst limit = 10'
  const newCode = 'const delay = 250\nconst limit = 20'
  await writeFile(searchFile, oldCode)
  steps.push(
    {
      type: 'tool_use',
      id: 'toolu_read1',
      name: 'Read',
      input: { file_path: join(workspace, 'sample-note.md') },
    },
    { type: 'tool_use', id: 'toolu_read2', name: 'Read', input: { file_path: searchFile } },
    {
      type: 'tool_use',
      id: 'toolu_edit',
      name: 'Edit',
      input: { file_path: searchFile, old_string: oldCode, new_string: newCode },
    },
    { type: 'text', text: '搜索参数已更新。' },
  )
  const mobilePrompt = '优化搜索框的输入体验，减少重复请求。'
  await field.fill(mobilePrompt)
  await button('发送').click()
  await expect(approval.locator('h3')).toContainText('SearchBox.tsx', { timeout: 15_000 })
  await expectIdle()
  const reads = lastAnswer.locator('.execution-group').filter({ hasText: '已读取 2 个文件' })
  await expect(reads).toHaveCount(1)
  await expect(lastAnswer.locator('.tool-call:visible')).toHaveCount(0)
  await reads.locator(':scope > summary').click()
  await expect(lastAnswer.locator('.tool-call:visible')).toHaveCount(2)
  await reads.locator(':scope > summary').click()
  await expect(approval.locator('.diff-delete')).toContainText('const delay = 0')
  await expect(approval.locator('.diff-insert')).toContainText('const delay = 250')
  await button('查看参数').click()
  await expect(approval).toContainText('old_string')
  await button('返回预览').click()
  await button('允许一次').click()
  await expect(replies.last()).toHaveText('搜索参数已更新。', { timeout: 15_000 })
  await expect(button('停止生成')).toHaveCount(0)
  await expectIdle()
  assert.equal((await readFile(searchFile, 'utf8')).trim(), newCode)
  await expect(lastAnswer.locator('.execution-group').first()).toContainText('执行过程')
  const changes = lastAnswer.locator('.turn-change-label')
  await expect(changes.locator('.turn-delta')).toHaveText('+2−2')
  await changes.click()
  await lastAnswer.locator('.changed-files button').click()
  await expect(page.locator('.ccf-preview')).toContainText('const delay = 250')
  await button('关闭工作区').click()
  await changes.click()
  await expect(lastAnswer.locator('.changed-files')).toBeHidden()
  await lastStats.click()
  await expect(lastAnswer.locator('.turn-breakdown')).toBeVisible()
  await expect(lastAnswer.locator('.turn-breakdown')).toContainText('首个事件')
  await expect(costs.last()).toHaveText('80%')
  await expect(lastAnswer.locator('.usage-source button')).toBeVisible()
  await lastStats.click()
  await expect(lastAnswer.locator('.turn-breakdown')).toBeHidden()
  await checkComposerGrowth()

  const userMenu = page.locator('.message.user').last().getByRole('button', { name: '更多消息操作' })
  // Capture this copy without changing the host clipboard.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copiedMessage = text
      delete navigator.clipboard.writeText
    }
  })
  await userMenu.click()
  await page.getByRole('menuitem', { name: '复制消息' }).click()
  await expect.poll(() => page.evaluate(() => window.copiedMessage)).toBe(mobilePrompt)
  await userMenu.click()
  await page.getByRole('menuitem', { name: '编辑消息' }).click()
  await expect(editor).toHaveValue(mobilePrompt)
  await button('取消编辑').click()
  await expect(userMenu).toBeVisible()
  console.log('✓ Compact composer, mobile user copy/edit, file preview and expandable turn statistics')

  await lastAnswer.getByRole('button', { name: '更多消息操作' }).click()
  await expect(page.getByRole('menuitem', { name: '导出 Markdown' })).toBeVisible()
  await page.keyboard.press('Escape')
  await button('进入沉浸模式').click()
  await expect(button('项目文件与变更')).toHaveCount(0)
  await button('退出沉浸模式').click()
  await expect(button('项目文件与变更')).toBeVisible()
  for (const width of [320, 360, 375, 390, 430, 512, 680, 768, 841, 1024, 1366]) {
    await page.setViewportSize({ width, height: width < 375 ? 575 : 800 })
    const problems = await page.evaluate(() => {
      const selectors =
        '.top,.top-start,.top-end,.viewport,.message-body,.message-actions,.composer-tools,.choice.mode span,.turn-summary'
      return Array.from(document.querySelectorAll(selectors))
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => el.className)
    })
    assert.deepEqual(problems, [], 'Overflow at width ' + width + ' in ' + problems)
  }

  const modelTrigger = page.locator('.choice.model')
  const defaultRow = page.locator('.model-row').filter({ hasText: '跟随默认' })
  const customRow = page.locator('.model-row').filter({ hasText: '回归测试模型' })
  const modelScope = page.getByRole('group', { name: '配置范围' })
  const nativeModel = () =>
    page.evaluate(async (id) => (await fetch('/api/claude/model?project=' + id)).json(), branchRun.project)
  const tuningTitles = page.locator('.model-tuning .model-caption')
  const compatibility = page.locator('.tuning-notice').filter({ hasText: '可能不兼容' })
  await modelTrigger.click()
  await expect(modelScope.getByText('当前项目')).toHaveAttribute('aria-pressed', 'true')
  await modelScope.getByText('全局').click()
  assert.equal((await nativeModel()).global.managed, false)
  await button('模型管理').click()
  await expect(modelScope.getByText('全局')).toHaveAttribute('aria-pressed', 'true')
  await button('添加模型').click()
  await page.getByRole('textbox', { name: '模型 ID' }).fill('gateway/test-model[1m]')
  await page.getByLabel(/显示名称/).fill('回归测试模型')
  await button('保存并使用').click()
  await button('收藏模型').click()
  await expect(tuningTitles).toHaveText(['推理强度', '扩展思考'])
  await expect(compatibility).toHaveCount(0)
  await page.getByRole('radio', { name: '高', exact: true }).click()
  await expect(compatibility.locator('svg')).toBeVisible()
  await page.getByRole('radio', { name: '自适应', exact: true }).click()
  await button('完成').click()
  await expect(modelTrigger).toContainText('回归测试模型')
  const savedGlobal = await nativeModel()
  assert.equal(savedGlobal.global.model, 'gateway/test-model[1m]')
  assert.equal(savedGlobal.project.managed, false)
  await expect(modelTrigger).not.toContainText('高')

  await modelTrigger.click()
  await expect(customRow).toBeVisible()
  await expect(page.locator('.quick-models').getByLabel(/推理强度|扩展思考/)).toHaveCount(0)
  await customRow.click()

  const inferenceTrigger = page.getByRole('button', { name: /^推理与思考/ })
  const inferenceValues = inferenceTrigger.locator('.inference-value')
  const inference = page.locator('.inference-options')
  const tuningOption = (group, name) =>
    inference.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio', { name, exact: true })
  await expect(inferenceValues).toHaveText(['高', '自适应'])
  await inferenceTrigger.click()
  await expect(tuningTitles).toHaveText(['推理强度', '扩展思考'])
  await expect(compatibility.locator('svg')).toBeVisible()
  await expect(tuningOption('推理强度', '高')).toBeChecked()
  await expect(tuningOption('扩展思考', '自适应')).toBeChecked()
  await tuningOption('推理强度', '高').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(tuningOption('推理强度', '中')).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(tuningOption('扩展思考', '自适应')).toBeFocused()
  await tuningOption('扩展思考', '默认').click()
  await expect(inferenceValues).toHaveText(['中', '默认'])
  await expect(compatibility).toBeVisible()
  await tuningOption('推理强度', '默认').click()
  await expect(inferenceValues).toHaveText(['默认', '默认'])
  await expect(compatibility).toHaveCount(0)
  await tuningOption('推理强度', '低').click()
  await tuningOption('扩展思考', '关闭').click()
  await expect(inferenceValues).toHaveText(['低', '关闭'])
  await expect(tuningOption('推理强度', '低')).toBeChecked()
  await expect(tuningOption('扩展思考', '关闭')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(inference).toBeHidden()
  await expect(inferenceTrigger).toBeFocused()

  await page.setViewportSize({ width: 390, height: 844 })
  await modelTrigger.click()
  await defaultRow.click()
  await expect(modelTrigger).not.toContainText('回归测试模型')
  assert.equal((await nativeModel()).global.managed, false)
  await page.reload()
  await modelTrigger.click()
  await expect(defaultRow).toHaveAttribute('aria-pressed', 'true')
  await customRow.click()
  await expect(inferenceValues).toHaveText(['低', '关闭'], { useInnerText: true })
  for (const value of await inferenceValues.all()) {
    await expect(value).toBeVisible()
    await expect(value.locator('svg')).toBeVisible()
  }
  await inferenceTrigger.click()
  await expect(tuningOption('推理强度', '低')).toBeChecked()
  await expect(tuningOption('扩展思考', '关闭')).toBeChecked()
  await expect(tuningOption('推理强度', '最高')).toBeVisible()
  await expect(compatibility.locator('svg')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inferenceTrigger).toHaveAttribute('aria-expanded', 'false')
  await expect(inferenceTrigger).toBeFocused()
  await modelTrigger.click()
  await button('模型管理').click()
  await customRow.click()
  await expect(button('取消收藏')).toBeVisible()
  await button('编辑模型').click()
  await button('删除').click()
  await button('确认删除').click()
  await button('完成').click()
  await modelTrigger.click()
  await expect(defaultRow).toHaveAttribute('aria-pressed', 'true')
  await expect(customRow).toHaveCount(0)
  console.log('✓ Restored desktop model preferences after mobile reload and reset to default on deletion')

  // Keep the same model ID and transcript across engines. Only the provider
  // selection should change the CLI's route and authorization.
  const api = (path, body, method = body ? 'POST' : 'GET') =>
    page.evaluate(
      async ({ path, body, method }) => {
        const res = await fetch('/api/' + path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        })
        if (!res.ok) throw Error(path + ' failed with HTTP ' + res.status)
        if (path !== 'claude/run') return res.json()
        const lines = (await res.text()).trim().split('\n')
        return JSON.parse(lines.at(-1))
      },
      { path, body, method },
    )
  const draft = (name, auth) => ({
    name,
    auth,
    preset: 'custom',
    apiKey: 'fake-' + name + '-' + crypto.randomUUID(),
    baseUrl: 'http://127.0.0.1:' + mock.address().port + '/' + name,
    models: [{ id: sharedModel }],
  })
  const alpha = draft('alpha', 'bearer')
  const beta = draft('beta', 'apiKey')
  assert.deepEqual(await api('providers/test', { provider: alpha, model: sharedModel }), { ok: true })
  assert.deepEqual((await api('providers')).providers, [])
  // The quick picker is open in the mobile viewport after removing a legacy model.
  await button('模型管理').click()
  await button('服务商').click()
  await button('DeepSeek').click()
  await expect(page.getByLabel('API 地址')).toHaveValue('https://api.deepseek.com/anthropic')
  await button('deepseek-v4-pro').click()
  await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue('deepseek-v4-pro')
  await button('返回').click()
  await button('放弃修改').click()
  await button('自定义服务商').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByLabel('服务商名称').fill('测试网关')
  await page.getByLabel('API 地址').fill(alpha.baseUrl)
  await page.getByLabel('API 密钥', { exact: true }).fill(alpha.apiKey)
  await button('获取模型').click()
  const catalog = page.getByRole('group', { name: '服务商返回的模型' })
  await catalog.getByLabel('筛选模型 ID').fill(sharedModel)
  await catalog.getByRole('button', { name: sharedModel, exact: true }).click()
  await catalog.getByRole('button', { name: '选用 1 个' }).click()
  await button('返回').click()
  await button('继续编辑').click()
  await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue(sharedModel)
  await button('测试连接').click()
  await expect(page.getByText('测试成功，模型已响应。')).toBeVisible()
  await expect(button('保存并使用')).toBeInViewport()
  await button('保存并使用').click()
  await button('完成').click()
  await page.reload()
  await expect(modelTrigger).toContainText(sharedModel)
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(alpha.apiKey))
  const [savedProvider] = (await api('providers')).providers
  const savedLocal = await nativeModel()
  assert.equal(savedLocal.project.providerId, savedProvider.id)
  assert.equal(savedLocal.project.model, sharedModel)
  assert.equal(savedLocal.global.managed, false)
  const beforePreparation = await starts()
  const [prepared] = await Promise.all([
    page.waitForResponse('**/api/claude/prepare'),
    field.fill('使用自定义服务商'),
  ])
  assert.equal(prepared.status(), 200)
  const hint = prepared.request().postDataJSON()
  assert.deepEqual(hint, {
    project: branchRun.project,
    model: sharedModel,
    mode: 'default',
    providerId: savedProvider.id,
    providerRevision: savedProvider.revision,
  })
  await expect.poll(starts).toBeGreaterThan(beforePreparation)
  const readyStarts = await starts()
  await api('claude/prepare', hint)
  assert.equal(calls.length, steps.length, 'Preparation must not submit a prompt')
  assert.equal(routed.length, 0)
  steps.push({ type: 'text', text: '服务商已响应' })
  const [http] = await Promise.all([page.waitForRequest('**/api/claude/run'), button('发送').click()])
  const submitted = http.postDataJSON()
  assert.equal(submitted.model, sharedModel)
  assert.equal(submitted.providerId, savedProvider.id)
  assert.equal(submitted.providerRevision, savedProvider.revision)
  assert.ok(!http.postData().includes(alpha.apiKey))
  await expect(replies.last()).toHaveText('服务商已响应', { timeout: 18000 })
  await expect(button('停止生成')).toHaveCount(0)
  assert.equal(await starts(), readyStarts, 'Repeated hints and the first send share one prepared CLI')
  assert.deepEqual(routed.shift(), {
    path: '/alpha/v1/messages',
    key: undefined,
    bearer: 'Bearer ' + alpha.apiKey,
  })
  await page.setViewportSize({ width: 1360, height: 880 })
  await modelTrigger.click()
  await defaultRow.click()
  await button('取消').click()
  await expect(modelTrigger).toContainText(sharedModel)
  // Select the same provider in a second scope. Removing it later must
  // release both references, including the masked global one.
  await modelTrigger.click()
  await modelScope.getByText('全局').click()
  const [applied] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/claude/model') && r.request().method() === 'PATCH'),
    page.locator('.quick-models input').press('Enter'),
  ])
  const linked = await applied.json()
  assert.equal(linked.global.providerId, savedProvider.id)
  assert.equal(linked.effective.scope, 'project')
  await modelTrigger.click()
  await modelScope.getByText('当前项目').click()
  await button('模型管理').click()
  await button('添加模型').click()
  await expect(page.locator('#model-provider')).toHaveValue(savedProvider.id)
  await page.getByLabel('模型 ID', { exact: true }).fill('company/second')
  await page.getByLabel(/显示名称/).fill('团队模型')
  await button('仅保存').click()
  await expect(button('使用此模型')).toBeVisible()
  await page.locator('.provider-link').click()
  await expect(page.getByLabel('API 密钥', { exact: true })).toHaveValue('')
  await expect(page.locator('#test-model option')).toHaveCount(2)
  await button('删除服务商').click()
  await button('确认删除').click()
  await button('继续当前对话').click()
  await button('完成').click()
  await expect(modelTrigger).not.toContainText(sharedModel)
  assert.equal((await nativeModel()).project.managed, false)
  assert.equal((await nativeModel()).global.managed, false)
  assert.deepEqual((await api('providers')).providers, [])
  console.log(
    '✓ Added, tested and used a provider via the mobile UI, then added another model and removed the provider on desktop',
  )

  const [created] = (await api('providers', alpha)).providers
  const { hasKey, ...edit } = created
  assert.ok(hasKey && !('apiKey' in edit))
  await api('providers', { ...edit, name: 'Alpha renamed' })
  await api('providers', beta)
  const [a, b] = (await api('providers')).providers
  assert.notEqual(a.revision, created.revision)
  assert.ok(b.hasKey && !('apiKey' in b))
  let providerSession
  for (const [provider, path, key, bearer] of [
    [a, '/alpha/v1/messages', undefined, 'Bearer ' + alpha.apiKey],
    [b, '/beta/v1/messages', beta.apiKey, undefined],
    [undefined, '/v1/messages', 'local-browser-test-only', undefined],
  ]) {
    steps.push({ type: 'text', text: 'Response from ' + path })
    const done = await api('claude/run', {
      project: branchRun.project,
      runId: crypto.randomUUID(),
      sessionId: providerSession,
      prompt: 'Verify route ' + path,
      model: sharedModel,
      providerId: provider?.id,
      providerRevision: provider?.revision,
    })
    assert.equal(done.type, 'done', done.message)
    assert.deepEqual(routed.shift(), { path, key, bearer })
    assert.ok(done.sessionId)
    if (providerSession) {
      assert.equal(done.sessionId, providerSession)
      checkContext(['Response from /alpha/v1/messages'], [firstPrompt])
    }
    providerSession = done.sessionId
  }
  for (const { id, revision } of [a, b]) await api('providers/' + id, { revision }, 'DELETE')
  assert.deepEqual((await api('providers')).providers, [])
  console.log('✓ Probed and switched providers on one CLI transcript, then restored local credentials')

  // Make both history lists scrollable without creating extra CLI transcripts.
  const sessions = Array.from({ length: 12 }, (_, i) => ({
    id: crypto.randomUUID(),
    title: '侧栏历史记录 ' + (i + 1),
    updatedAt: Date.now() - i * 60_000,
  }))
  await page.route('**/api/claude/sessions?*', (route) => route.fulfill({ json: { sessions } }), { times: 1 })
  await page.reload()
  await expect(recent).toHaveCount(sessions.length)
  await expect(allRecent).toHaveCount(sessions.length)
  await expect(sidebar.getByRole('button', { name: /^(查看全部|收起|定位当前)$/ })).toHaveCount(0)
  await expect(recent.last()).not.toBeInViewport()
  await expect(allRecent.last()).not.toBeInViewport()
  await allRecent.last().scrollIntoViewIfNeeded()
  await expect(allRecent.last()).toBeInViewport()
  await expect(allRecent.last()).toContainText(sessions.at(-1).title)
  await expect(recent.first()).toBeInViewport()
  await recent.last().scrollIntoViewIfNeeded()
  await expect(recent.last()).toBeInViewport()
  await expect(recent.last()).toContainText(sessions.at(-1).title)
  await expect(allRecent.last()).toBeInViewport()
  await expect(sidebar.locator('.sidebar-status')).toContainText(/Claude Code\s*v\d+\./)
  await expect(sidebar.locator('.avatar')).toHaveCount(0)
  await expect(sidebar.locator('nav')).not.toContainText('搜索对话')
  await expect(button('快捷键')).toHaveCount(0)
  await expect(page.locator('.workspace footer')).toHaveCount(0)
  await expect(searchDialog).toBeHidden()
  await searchButton.click()
  await searchInput.fill(sessions.at(-1).title)
  await expect(searchDialog.locator('.results button')).toHaveCount(1)
  await page.keyboard.press('Escape')
  console.log('✓ Both history groups scroll independently to the last session without a preview limit')

  assert.equal(calls.length, steps.length)
  assert.deepEqual(failures, [])
  console.log('✓ Mobile timeline, Edit preview and permission, action menu, focus mode and responsive layout')
  await checkClaudeSettings(browser, origin, branchRun.project, starts)
  await checkCompact(browser, origin)
  await testInteractions(browser, origin)
} finally {
  firstReply.resolve()
  afterWrite.resolve()
  mobileStart.resolve()
  gate.resolve()
  await browser?.close().catch(() => {})
  if (app?.pid && app.exitCode === null) {
    const closed = once(app, 'exit', { signal: AbortSignal.timeout(3000) })
    process.kill(-app.pid, 'SIGTERM')
    await closed.catch(() => process.kill(-app.pid, 'SIGKILL'))
  }
  mock.close()
  mock.closeAllConnections()
  await rm(home, { force: true, recursive: true, maxRetries: 3 })
}

async function checkClaudeSettings(browser, origin, project, starts) {
  const p = await browser.newPage()
  const field = p.getByLabel('向 Claude 发送消息')
  const marker = 'Project instruction ' + crypto.randomUUID()
  await p.goto(origin)
  await field.waitFor()
  await p.evaluate(
    ({ project, marker }) => {
      const settings = JSON.parse(localStorage.getItem('ccdesk.settings'))
      settings.claude = {
        language: '简体中文',
        outputStyle: 'Explanatory',
        maxTurns: 1,
        disallowedTools: ['WebFetch', 'Write'],
      }
      settings.projectDefaults = { [project]: { instructions: marker } }
      localStorage.setItem('ccdesk.settings', JSON.stringify(settings))
    },
    { project, marker },
  )
  await p.reload()
  steps.push(settingsReply)
  await field.fill('核对工作台设置')
  await p.getByRole('button', { name: '发送', exact: true }).click()
  await expect(p.locator('.message.assistant .stats')).toBeVisible({ timeout: 15000 })
  await expect(p.locator('.message.assistant .prose')).toHaveText(settingsReply.text)
  // Inspect the model request made by the real CLI, including dynamic system
  // sections that can be emitted as messages instead of the top-level prompt.
  assert.ok(settingsInput)
  const { system, messages, toolNames } = settingsInput
  const prompt = JSON.stringify({ system, messages })
  assert.ok(prompt.includes(marker), 'The active project instructions reach the model')
  assert.ok(prompt.includes('简体中文'), 'The response language reaches the model')
  assert.ok(prompt.includes('Output Style: Explanatory'), 'The CLI renders the selected style')
  assert.ok(toolNames.length > 0 && !toolNames.includes('Write') && !toolNames.includes('WebFetch'))
  const before = await starts()
  const next = { type: 'text', text: '继续使用同一套设置。' }
  steps.push(next)
  await field.fill('继续')
  await field.press('Enter')
  await expect(p.locator('.message.assistant .prose').last()).toHaveText(next.text, { timeout: 15000 })
  await expect(p.locator('.message.assistant .stats')).toHaveCount(2)
  assert.equal(await starts(), before, 'Follow-ups with the same instructions reuse the running CLI')
  steps.push({
    type: 'tool_use',
    id: 'toolu_limit',
    name: 'Read',
    input: { file_path: join(workspace, 'sample-note.md') },
  })
  await field.fill('验证最大轮数')
  await field.press('Enter')
  await expect(p.getByText(/已达到本次任务的最大轮数/)).toBeVisible({ timeout: 15000 })
  assert.equal(calls.length, steps.length)
  await p.close()
  console.log(
    '✓ Claude Code applies the selected language, output style, project instructions, reuse and turn/tool limits',
  )
}

async function checkCompact(browser, origin) {
  const p = await browser.newPage({ viewport: { width: 1360, height: 820 } })
  p.setDefaultTimeout(12_000)
  const field = p.getByLabel('向 Claude 发送消息')
  const button = (name) => p.getByRole('button', { name, exact: true })
  const ring = button('上下文用量')
  const summary = p.locator('.compact-boundary')
  const requests = []
  p.on('request', (r) => {
    if (r.url().endsWith('/api/claude/run')) requests.push(r.postDataJSON())
  })
  await p.goto(origin)
  const title = '记录一下压缩测试的主题色'
  steps.push({ type: 'text', text: '当前的主题色是橙色。' })
  await field.fill(title)
  await button('发送').click()
  await expect(p.locator('.message.assistant .stats')).toBeVisible({ timeout: 15000 })
  await field.fill('这是未发送的草稿')
  await button('添加附件或上下文').click()
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), button('上传图片或文本').click()])
  await picker.setFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('未发送的附件'),
  })
  await expect(p.locator('.draft-file')).toContainText('draft.txt')
  await ring.click()
  await expect(button('压缩上下文')).toBeEnabled()
  await button('压缩上下文').click()
  await expect(summary).toContainText('已压缩上下文', { timeout: 20000 })
  await expect(summary).not.toContainText(/<system-reminder>|\.jsonl|previous conversation/)
  await expect(field).toHaveValue('这是未发送的草稿')
  await expect(p.locator('.draft-file')).toContainText('draft.txt')
  await expect(p.locator('.message.user')).toHaveCount(1)
  assert.equal(requests.length, 2)
  const command = requests[1]
  assert.ok(command.sessionId)
  assert.equal(command.prompt, '/compact')
  assert.deepEqual(command.images, [])
  assert.equal(command.fork, false)
  await ring.click()
  await expect(button('压缩上下文')).toBeDisabled()
  const used = await p.locator('.context-tokens').innerText()
  await p.keyboard.press('Escape')
  await p.reload()
  await p
    .locator('.history[data-group="project"] .recent[data-session-id="' + command.sessionId + '"] .recent-open')
    .click()
  await expect(summary).toContainText('已压缩上下文')
  await expect(summary).not.toContainText(/<system-reminder>|\.jsonl|previous conversation/)
  await expect(p.locator('.message.user')).toHaveCount(0)
  await expect(p.locator('.messages')).not.toContainText('<local-command-stdout>')
  await p.setViewportSize({ width: 375, height: 780 })
  await ring.click()
  await expect(p.locator('.context-tokens')).toHaveText(used)
  await expect(button('压缩上下文')).toBeInViewport({ ratio: 1 })
  await p.keyboard.press('Escape')
  await field.fill('继续刚才的对话')
  await button('发送').click()
  await expect(p.locator('.message.assistant .stats')).toBeVisible({ timeout: 15000 })
  assert.equal(requests[2].sessionId, command.sessionId)
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /未发送的草稿|未发送的附件/)
  await ring.click()
  await expect(button('压缩上下文')).toBeEnabled()
  await p.close()
  console.log(
    '✓ Native /compact keeps drafts and attachments, restores usage after reload and continues the same session on mobile',
  )
}
