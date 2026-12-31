import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import pkg from '../package.json' with { type: 'json' }
// Browser-only fixtures for timing-sensitive actions. No model or project data
// leaves the page, even when the test deliberately tries to submit.
const project = { id: 'demo', name: 'projectX-very-long-multilingual-版本面板', path: '/workspace/projectX' }
const other = { id: 'other', name: 'outside', path: '/workspace/other' }
const sessions = Array.from({ length: 35 }, (_, i) => ({
  id: crypto.randomUUID(),
  title: '会话记录 ' + (i + 1),
  updatedAt: Date.now() - 1000 * i,
}))
const otherSession = { ...sessions[0], title: '其他项目', id: crypto.randomUUID() }

async function testHomeGreeting(browser, origin, mockApi) {
  // Keep the clock and local preferences separate from the streaming tests.
  const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' })
  try {
    await page.route('**/api/**', mockApi)
    await page.clock.install({ time: new Date('2026-07-08T17:58:00+08:00') })
    await page.goto(origin)
    const heading = page.locator('.welcome h1')
    const composer = page.getByLabel('向 Claude 发送消息')
    await expect(heading).toContainText('下午好')
    await expect(heading).not.toContainText('demo')
    await composer.fill('保留这条草稿')
    await page.clock.pauseAt(new Date('2026-07-08T17:59:59+08:00'))
    await page.clock.runFor(1100)
    await page.clock.resume()
    await expect(heading).toContainText('晚上好')
    await expect(composer).toHaveValue('保留这条草稿')

    const setName = async (value) => {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.getByRole('textbox', { name: /首页称呼/ }).fill(value)
      await page.keyboard.press('Escape')
    }
    await setName('小夏')
    await expect(heading).toContainText('小夏')
    await page.reload()
    await expect(heading).toContainText('小夏')
    await page.setViewportSize({ width: 320, height: 568 })
    await expect(heading).toBeInViewport()
    assert(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.getByRole('button', { name: '展开侧栏' }).click()
    await setName('')
    await expect(heading).toContainText('晚上好')
    await expect(heading).not.toContainText('小夏')
    console.log('✓ Local greetings update without disturbing drafts and support an optional saved name')
  } finally {
    await page.close()
  }
}

async function testHomeMotion(browser, origin, mockApi) {
  for (const touch of [false, true]) {
    const page = await browser.newPage({
      viewport: touch ? { width: 390, height: 844 } : { width: 1360, height: 790 },
      hasTouch: touch,
      reducedMotion: 'no-preference',
    })
    try {
      let sends = 0
      await page.route('**/api/**', (route) => {
        if (new URL(route.request().url()).pathname === '/api/claude/run') sends++
        return mockApi(route)
      })
      await page.goto(origin)
      const art = page.locator('.landscape')
      const animations = () => art.evaluate((el) => el.getAnimations({ subtree: true }).length)
      const play = page.locator('button.landscape-play')
      const composer = page.getByLabel('向 Claude 发送消息')
      if (touch) await page.getByRole('button', { name: '切换为深色' }).click()
      await expect(play).toBeInViewport({ ratio: 1 })
      await expect(play).toHaveAccessibleName(/\S/)
      await expect.poll(animations).toBeGreaterThan(0)
      await expect(art).not.toHaveAttribute('data-trick')
      if (!touch) {
        const box = await art.boundingBox()
        const eyes = art.locator('.clawd-gaze')
        await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2)
        await expect
          .poll(() => eyes.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41))
          .toBeGreaterThan(0)
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: true })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        const active = () =>
          art.evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === 'running'))
        await expect.poll(active).toBe(false)
        await page.evaluate(() => {
          delete document.hidden
          document.dispatchEvent(new Event('visibilitychange'))
        })
        await expect.poll(active).toBe(true)
        await play.press('Enter')
        await expect(art).toHaveAttribute('data-trick')
        await expect(art).not.toHaveAttribute('data-trick')
      }
      await composer.fill('保留插画下的草稿')
      await expect(art).toHaveAttribute('data-quiet')
      const top = (await composer.boundingBox()).y
      if (touch) await play.tap()
      else await play.click()
      await expect(art).toHaveAttribute('data-trick')
      await expect(composer).toBeFocused()
      await expect(composer).toHaveValue('保留插画下的草稿')
      assert(Math.abs((await composer.boundingBox()).y - top) < 1)
      await composer.fill('')
      await expect(art).not.toHaveAttribute('data-quiet')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(play).toBeHidden()
      await expect(art).toBeVisible()
      await expect.poll(animations).toBe(0)
      assert.equal(sends, 0)
    } finally {
      await page.close()
    }
  }
  console.log('✓ Home illustration supports keyboard, click, tap, draft focus and reduced motion')
}

async function testProjectGit(browser, origin, mockApi) {
  const desktop = { width: 1440, height: 900 }
  const page = await browser.newPage({ viewport: desktop })
  try {
    const git = {
      branch: 'feature/search',
      changes: ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, status: 'M', staged: false, unstaged: true })),
      truncated: false,
    }
    const branches = [
      { name: git.branch, remote: false },
      { name: 'main', remote: false },
      { name: 'feature/docs', remote: false, occupied: true },
      { name: 'origin/release', remote: true, localName: 'release' },
    ]
    const switches = []
    const head = 'a'.repeat(64)
    await page.route('**/api/**', (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/files/git') return route.fulfill({ json: git })
      if (pathname === '/api/files/branches')
        return route.fulfill({ json: { current: git.branch, dirty: !!git.changes.length, head, branches } })
      if (pathname === '/api/files/switch-branch') {
        const data = route.request().postDataJSON()
        switches.push(data)
        git.branch = data.remote ? 'release' : data.branch
        if (data.remote) branches.unshift({ name: git.branch, remote: false, upstream: data.branch })
        return route.fulfill({ json: git })
      }
      return mockApi(route)
    })
    await page.goto(origin)
    const projectButton = page.locator('.top .project')
    const branch = page.locator('.top .branch')
    const badge = page.locator('.top .branch-badge')
    const menu = page.locator('.projects')
    const mobileGit = menu.locator('.project-git')
    const mobileChanges = menu.locator('.project-changes')
    const picker = page.locator('.git-picker')
    const search = picker.getByLabel('搜索分支')
    const panel = page.locator('.ccf-panel')
    const close = panel.getByRole('button', { name: '关闭工作区' })
    const refresh = panel.getByRole('button', { name: '刷新' })

    await expect(branch).toBeVisible()
    await expect(branch).toContainText(git.branch)
    await expect(badge).toHaveText('3')
    await expect(badge).toBeInViewport({ ratio: 1 })
    await projectButton.click()
    await expect(menu.getByText('打开其他项目')).toBeVisible()
    await expect(mobileGit).toBeHidden()
    await page.keyboard.press('Escape')
    await branch.click()
    await expect(panel).toBeHidden()
    await expect(picker.locator('[aria-current=true]')).toContainText(git.branch)
    await expect(picker.getByTitle('feature/docs')).toBeDisabled()
    await expect(picker.getByTitle('origin/release')).toBeVisible()
    await expect(search).toBeFocused()
    await search.fill('missing')
    await expect(picker).toContainText('没有匹配的分支')
    await search.fill('main')
    await search.press('Enter')
    await expect(page.locator('.git-confirm')).toContainText('未提交')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(switches.length, 0)
    await picker.getByTitle('main').click()
    await page.getByRole('button', { name: '确认切换' }).click()
    await expect(branch).toContainText('main')
    assert.deepEqual(switches, [{ project: project.id, branch: 'main', remote: false, expectedHead: head }])
    await expect(panel).toBeHidden()
    await badge.click()
    await expect(panel.locator('.ccf-branch')).toContainText(git.branch)
    await expect(panel.locator('.ccf-entry')).toHaveCount(3)
    await panel
      .locator('.ccf-branch')
      .getByRole('button', { name: /切换分支/ })
      .click()
    await expect(picker.locator('[aria-current=true]')).toContainText('main')
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await close.click()

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(branch).toBeHidden()
    await projectButton.click()
    await expect(mobileGit).toBeVisible()
    await expect(mobileGit).toContainText(git.branch)
    await expect(mobileChanges).toContainText('3 个改动')
    await mobileGit.click()
    await expect(menu).toBeHidden()
    await expect(panel).toBeHidden()
    await expect(picker.getByTitle('origin/release')).toBeInViewport({ ratio: 1 })
    expect((await page.locator('.dialog-branches').boundingBox()).width).toBe(390)
    await picker.getByTitle('origin/release').click()
    await expect(page.locator('.git-confirm')).toContainText('新分支将跟踪')
    await page.getByRole('button', { name: '创建并切换', exact: true }).click()
    await expect(page.locator('.dialog-branches')).toBeHidden()
    assert.deepEqual(switches[1], {
      project: project.id,
      branch: 'origin/release',
      remote: true,
      expectedHead: head,
    })
    await projectButton.click()
    await expect(mobileGit).toContainText('release')
    await mobileChanges.click()
    await expect(panel.locator('.ccf-entry')).toHaveCount(3)
    await panel.getByRole('button', { name: /切换分支/ }).click()
    await expect(picker.locator('[aria-current=true]')).toContainText('release')
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(panel).toBeVisible()
    git.changes = []
    await refresh.click()
    await expect(panel).toContainText('没有可显示的改动')
    await close.click()

    await page.setViewportSize(desktop)
    await expect(branch).toBeVisible()
    await expect(badge).toBeHidden()
    await branch.click()
    await picker.getByTitle('main').click()
    await expect(branch).toContainText('main')
    await page.getByRole('button', { name: '项目文件与变更' }).click()
    await panel.getByRole('button', { name: '改动', exact: true }).click()
    git.branch = null
    await refresh.click()
    await expect(panel).toContainText('当前目录没有 Git 仓库')
    await close.click()
    await expect(branch).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
    await projectButton.click()
    await expect(menu.getByText('打开其他项目')).toBeVisible()
    await expect(mobileGit).toBeHidden()
    console.log(
      '✓ Git branch search, local and remote switching, confirmations and independent changes on desktop and mobile',
    )
  } finally {
    await page.close()
  }
}

async function testSettings(browser, origin, mockApi) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 820 } })
  page.setDefaultTimeout(6000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const tab = (name) => page.getByRole('tab', { name, exact: true }).click()
  const choose = async (label, option) => {
    await page.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
    await expect(page.getByRole('combobox', { name: label, exact: true })).toBeFocused()
  }
  const field = page.getByLabel('向 Claude 发送消息')
  const settings = page.locator('.dialog-settings')
  const withinPanel = async () => {
    const pane = page.getByRole('tabpanel')
    expect(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }

  const launches = [],
    runs = [],
    writes = []
  const files = { global: { language: 'English' }, project: {} }
  let revision = 0
  const save = async () => {
    await button('保存').click()
    await expect(page.getByText('已保存 · 新会话生效')).toBeVisible()
  }
  try {
    await page.route('**/api/**', (route) => {
      const r = route.request()
      const url = new URL(r.url())
      if (url.pathname === '/api/claude/settings') {
        if (r.method() === 'PATCH') {
          const body = r.postDataJSON()
          if (body.revision !== String(revision))
            return route.fulfill({ status: 409, json: { error: '配置已在其他地方修改，请重新读取后再保存。' } })
          for (const [key, value] of Object.entries(body.patch)) {
            if (value === null) delete files[body.scope][key]
            else files[body.scope][key] = value
          }
          writes.push(body)
          revision++
        }
        const defaults = { revision: String(revision) }
        if (url.searchParams.get('project') !== other.id)
          Object.assign(defaults, { agent: files.project.agent, mode: files.project.mode })
        const layer = (values) => ({ values, revision: String(revision), protected: [] })
        return route.fulfill({
          json: url.searchParams.has('defaults')
            ? defaults
            : {
                global: layer(files.global),
                project: layer(files.project),
                local: layer({}),
                defaults,
                globalDir: '~/.claude',
              },
        })
      }
      if (r.url().endsWith('/api/claude/prepare')) launches.push(r.postDataJSON())
      if (r.url().endsWith('/api/claude/run')) {
        runs.push(r.postDataJSON())
        return route.fulfill({ status: 409, json: { error: '仅验证请求' } })
      }
      if (r.url().endsWith('/api/project')) return route.fulfill({ json: { project: other } })
      return mockApi(route)
    })
    await page.goto(origin)
    await button('设置').click()
    await withinPanel()
    const maxTurns = page.getByLabel('单次最大轮数')
    await maxTurns.fill('7')
    await maxTurns.blur()
    await maxTurns.fill('')
    await maxTurns.pressSequentially('10001')
    await expect(maxTurns).toHaveAttribute('aria-invalid', 'true')
    await maxTurns.blur()
    await expect(maxTurns).toHaveValue('7')
    await page.getByLabel('单次预算（美元）').fill('1.5')

    await tab('对话与记忆')
    const language = page.getByRole('combobox', { name: '回复语言' })
    await expect(language).toHaveText('English')
    await choose('回复语言', '简体中文')
    await choose('输出风格', '简洁')
    await choose('自动记忆', '关闭')
    const windowSize = page.getByLabel('压缩窗口')
    await windowSize.fill('99999')
    await expect(windowSize).toHaveAttribute('aria-invalid', 'true')
    await windowSize.fill('150000')
    await choose('自动压缩', '关闭')
    await expect(windowSize).toBeDisabled()
    await page.keyboard.press('Escape')
    await button('取消').click()
    await tab('执行与权限')
    await button('运行命令').click()
    await choose('Git 操作指引', '关闭')
    await page.getByRole('switch', { name: '隐藏提交中的 Claude 署名' }).click()
    assert.equal(writes.length, 0)
    await save()
    assert.deepEqual(writes[0].patch, {
      language: '简体中文',
      outputStyle: 'Concise',
      autoMemoryEnabled: false,
      autoCompactEnabled: false,
      autoCompactWindow: 150000,
      disallowedTools: ['Bash'],
      includeGitInstructions: false,
      hideCommitAttribution: true,
    })
    await button('当前项目').click()
    await expect(button('运行命令')).toBeDisabled()
    await choose('权限模式', '计划模式')
    await choose('默认智能体', 'code-reviewer')
    await tab('对话与记忆')
    await expect(language).toHaveText('继承 · 简体中文')
    await choose('回复语言', '日本語')
    await page.getByLabel('附加指令').fill('给出测试结果')
    await save()
    assert.deepEqual(writes[1].patch, {
      mode: 'plan',
      agent: 'code-reviewer',
      language: '日本語',
      instructions: '给出测试结果',
    })
    assert.equal(writes[1].scope, 'project')
    await button('关闭').click()
    await page.reload()
    await expect(button('计划模式')).toBeVisible()
    await expect(button('移除智能体')).toBeVisible()
    await field.fill('验证设置')
    await page.waitForTimeout(300)
    assert.equal(launches.length, 0)
    await button('发送').click()
    await expect.poll(() => runs.length).toBe(1)

    // Files are read by the native CLI, never duplicated in SDK overrides.
    const shared = { maxTurns: 7, maxBudgetUsd: 1.5 }
    assert.deepEqual(runs[0].claude, shared)
    assert.equal(runs[0].inheritMode, true)
    assert.equal(runs[0].mode, 'plan')
    assert.equal(runs[0].agent, 'code-reviewer')
    await page.locator('.project').click()
    await page.locator('.projects button').filter({ hasText: other.name }).click()
    await button('打开项目').click()
    await expect(page.locator('.project')).toContainText(other.name)
    await expect(button('默认权限')).toBeVisible()
    await expect(button('移除智能体')).toHaveCount(0)
    await field.fill('其他项目')
    await button('发送').click()
    await expect.poll(() => runs.length).toBe(2)
    assert.deepEqual(runs[1].claude, shared)
    await page.reload()
    await button('切换为深色').click()
    await page.setViewportSize({ width: 320, height: 568 })
    await button('展开侧栏').click()
    await button('设置').click()
    await withinPanel()
    await tab('对话与记忆')
    await withinPanel()

    await choose('自动压缩', '开启')
    await expect(windowSize).toHaveValue('150000')
    revision++
    await button('保存').click()
    await expect(page.getByRole('alert')).toContainText('重新读取')
    await button('重新读取配置').click()
    await button('重新读取').click()
    await button('当前项目').click()
    await expect(page.getByLabel('附加指令')).toHaveValue('给出测试结果')
    await withinPanel()
    await button('恢复本页默认').click()
    await button('取消').click()
    await expect(page.getByLabel('附加指令')).toHaveValue('给出测试结果')
    await button('恢复本页默认').click()
    await button('确认清除').click()
    await expect(language).toHaveText('继承 · 简体中文')
    await expect(page.getByLabel('附加指令')).toHaveValue('')
    await tab('执行与权限')
    await withinPanel()
    await save()
    await button('恢复本页默认').click()
    await button('确认清除').click()
    await save()
    assert.deepEqual(files.project, {})
    assert.equal(files.global.language, '简体中文')
    await tab('通用')
    await maxTurns.fill('')
    await page.getByLabel('单次预算（美元）').fill('')
    await button('关闭').click()
    await expect(button('默认权限')).toBeVisible()
    await field.fill('恢复后')
    await expect.poll(() => launches.length).toBe(1)
    assert.equal(launches[0].claude, undefined)
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem('ccdesk.settings'))
      settings.claude = { language: 'Deutsch', maxTurns: 3 }
      localStorage.setItem('ccdesk.settings', JSON.stringify(settings))
    })
    await page.reload()
    await button('展开侧栏').click()
    await button('设置').click()
    await tab('对话与记忆')
    await button('导入旧偏好').click()
    await expect(language).toHaveText('Deutsch')
    assert.equal(files.global.language, '简体中文')
    await save()
    assert.equal(files.global.language, 'Deutsch')
    const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('ccdesk.settings')).claude)
    assert.deepEqual(migrated, { maxTurns: 3 })
    console.log(
      '✓ Native scopes, explicit saves, conflict handling, browser migration, project inheritance, mobile reset and launch privacy',
    )
  } finally {
    await page.close()
  }
}

export async function testInteractions(browser, origin) {
  const p = await browser.newPage({ viewport: { width: 1360, height: 790 } })
  p.setDefaultTimeout(8000)
  const errors = []
  p.on('pageerror', (e) => {
    errors.push(e.message)
    console.error('PAGE ERROR', e.stack?.slice(0, 400))
  })

  await p.addInitScript(() => {
    const fetchOriginal = window.fetch
    window.requests = []
    window.fetch = async (url, opts) => {
      if (typeof url !== 'string' || !url.endsWith('/api/claude/run')) return fetchOriginal(url, opts)
      const request = JSON.parse(opts.body)
      window.requests.push(request)
      if (request.prompt.startsWith('模拟未受理'))
        return new Response(JSON.stringify({ error: '请先刷新连接' }), { status: 409 })
      const sessionId = request.fork ? crypto.randomUUID() : request.sessionId || crypto.randomUUID()
      return new Response(
        new ReadableStream({
          start(c) {
            window.drop = () => c.close()
            window.flush = (events) => {
              for (const ev of events) {
                c.enqueue(new TextEncoder().encode(JSON.stringify({ ...ev, sessionId }) + '\n'))
                if (ev.type === 'done' || ev.type === 'error') c.close()
              }
            }
            opts.signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')))
            window.flush([{ type: 'init', seq: 1, tools: [], commands: [], mcp: [], model: 'default' }])
          },
        }),
      )
    }
  })
  let stops = 0,
    projects = 0
  const wait = (ms) => p.waitForTimeout(ms)
  const mockApi = async (r) => {
    const u = new URL(r.request().url())
    if (u.pathname === '/api/claude/stop') stops++
    if (u.pathname === '/api/project') {
      projects++
      await wait(500)
    }
    if (u.pathname === '/api/files/search') await wait(400)
    const data = {
      '/api/bootstrap': {
        user: 'demo',
        project,
        projects: [project, other],
        recent: [{ ...otherSession, project: other }, ...sessions.map((s) => ({ ...s, project }))],
        loggedIn: true,
        version: '2.1.352',
      },
      '/api/claude/settings': {
        defaults: { revision: 'sample' },
        globalDir: '~/.claude',
        global: { values: {}, protected: [], revision: '0' },
        project: { values: {}, protected: [], revision: '0' },
        local: { values: {}, protected: [] },
      },
      '/api/claude/model': {
        global: { managed: false, revision: 'global' },
        project: { managed: false, revision: 'project' },
        effective: {},
      },
      '/api/claude/capabilities': {
        commands: [],
        agents: [{ name: 'code-reviewer', description: '审查代码' }],
        models: [
          { value: 'default', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet', description: '' },
        ],
        mcp: [
          { name: 'scope', status: 'connected' },
          { name: 'paused', status: 'disabled' },
          { name: 'issue', status: 'failed' },
        ],
        version: '2.1.352',
      },
      '/api/files/git': { branch: 'feature/search', changes: [] },
      '/api/claude/sessions': {
        sessions: u.searchParams.get('project') === other.id ? [otherSession] : sessions,
      },
      '/api/project': { project: other },
      '/api/providers': { providers: [] },
      '/api/files/search': { files: u.searchParams.get('q') === 'xyz' ? [] : ['src/test.ts'] },
      '/api/files/tree': { entries: [] },
    }
    await r.fulfill({
      json: data[u.pathname] || {
        messages: [
          { role: 'user', id: 'u', parts: [{ type: 'text', text: '你好' }] },
          { role: 'assistant', id: 'a', parts: [{ type: 'text', text: '欢迎回来' }] },
        ],
      },
    })
  }
  await testHomeGreeting(browser, origin, mockApi)
  await testHomeMotion(browser, origin, mockApi)
  await testProjectGit(browser, origin, mockApi)
  await testSettings(browser, origin, mockApi)
  await p.route('**/api/**', mockApi)
  const btn = (name) => p.getByRole('button', { name, exact: true })
  const field = p.getByLabel('向 Claude 发送消息')
  const count = () => p.evaluate(() => window.requests.length)
  const flush = (...events) => p.evaluate((es) => window.flush(es), events)
  const done = {
    type: 'done',
    checkpoint: crypto.randomUUID(),
    inputTokens: 36,
    outputTokens: 56,
    durationMs: 1100,
    turns: 1,
  }
  await p.goto(origin)
  await field.waitFor()
  const currentHistory = p.locator('.history[data-group="project"]')
  const allHistory = p.getByRole('region', { name: '全部对话', exact: true })
  const recent = currentHistory.locator('.recent-open')
  const allRecent = allHistory.locator('.recent-open')
  await expect(recent).toHaveCount(sessions.length)
  await expect(allRecent).toHaveCount(sessions.length + 1)
  assert((await currentHistory.boundingBox()).y < (await allHistory.boundingBox()).y)
  await expect(currentHistory).not.toContainText('其他项目')
  await expect(allHistory.locator('.recent[data-session-id="' + sessions[0].id + '"]')).toHaveCount(1)
  const outside = allRecent.filter({ hasText: '其他项目' })
  await expect(outside).toContainText(other.name)
  await outside.click()
  await expect(p.locator('.dialog-project input')).toHaveValue(other.path)
  await expect(p.locator('.dialog-project')).toContainText('继续对话 · 其他项目')
  await p.keyboard.press('Escape')
  await expect(p.locator('.dialog-project')).toHaveCount(0)
  await expect(p.locator('.project')).toContainText(project.name)
  assert.equal(projects, 0)
  console.log('✓ Current project sits above combined history and cross-project selection asks for confirmation')

  const second = allHistory.locator('.recent[data-session-id="' + sessions[1].id + '"]')
  await second.hover()
  await second.getByRole('button', { name: '更多会话操作' }).click()
  await p.getByRole('menuitem', { name: '置顶对话' }).click()
  await expect(recent.first()).toContainText(sessions[1].title)
  await expect(allRecent.first()).toContainText(sessions[1].title)
  const search = p.getByRole('dialog', { name: '搜索对话' })
  await btn('搜索对话').click()
  await expect(search.locator('.scope-filter [aria-pressed=true]')).toHaveText('全部对话')
  await search.getByRole('button', { name: '已置顶' }).click()
  await expect(search.locator('.results button')).toHaveCount(1)
  await expect(search.locator('.results button')).toContainText(sessions[1].title)
  await p.keyboard.press('Escape')
  await expect(recent).toHaveCount(sessions.length)
  await expect(allRecent).toHaveCount(sessions.length + 1)
  await recent.first().hover()
  await currentHistory.locator('.recent').first().getByRole('button', { name: '更多会话操作' }).click()
  await p.getByRole('menuitem', { name: '取消置顶' }).click()
  await expect(recent.first()).toContainText(sessions[0].title)
  const allHeight = (await allHistory.boundingBox()).height
  await btn('折叠当前项目对话').click()
  await expect(recent).toHaveCount(0)
  await expect(allRecent).toHaveCount(sessions.length + 1)
  assert((await allHistory.boundingBox()).height > allHeight)
  await btn('展开当前项目对话').click()
  await expect(recent).toHaveCount(sessions.length)
  console.log('✓ Both sections share pin changes and fold independently')

  const client = p.locator('.client-info')
  async function checkClientVersions() {
    await expect(client).toBeVisible()
    await expect(client).toContainText(`cc-web v${pkg.version}`, { useInnerText: true })
    await expect(client).toContainText('Claude Code v2.1.352', { useInnerText: true })
    await expect(client).toHaveAccessibleName(/CLI 就绪.*查看运行状态/)
  }
  const statusCard = p.getByRole('dialog', { name: 'Claude Code 运行状态' })
  const refreshes = []
  p.on('request', (req) => {
    const url = new URL(req.url())
    if (url.searchParams.get('refresh') === '1') refreshes.push(url.pathname)
  })
  await checkClientVersions()
  await client.focus()
  await p.keyboard.press('Enter')
  await expect(statusCard).toContainText('claude-sonnet-4-6')
  await expect(statusCard).toContainText('1 / 2 已连接')
  await expect(p.locator('.dialog-settings')).toHaveCount(0)
  assert.deepEqual(refreshes, [])
  const projectRow = statusCard.locator('.status-row').filter({ hasText: '当前项目' })
  await expect(projectRow).toContainText(project.name)
  await expect(projectRow.getByRole('button')).toHaveCount(0)
  const statusActions = statusCard.locator('.status-actions').getByRole('button')
  await expect(statusActions).toHaveText(['刷新状态'])
  await btn('刷新状态').click()
  await expect.poll(() => refreshes.slice().sort()).toEqual(['/api/bootstrap', '/api/claude/capabilities'])
  await expect(btn('刷新状态')).toBeEnabled()
  await checkClientVersions()
  await p.keyboard.press('Escape')
  await expect(client).toBeFocused()
  await client.click()
  await statusCard.getByRole('button', { name: /模型 ID/ }).click()
  await expect(p.getByRole('dialog', { name: '模型管理' })).toBeVisible()
  await expect(statusCard).toBeHidden()
  await p.keyboard.press('Escape')
  await expect(p.locator('.dialog')).toHaveCount(0)
  console.log('✓ CLI status shows a read-only project, offers only refresh in its footer and opens models')

  async function checkFoldedHistory() {
    const toggle = btn('折叠全部对话')
    await expect(toggle).toHaveText('全部对话')
    const start = (await allHistory.boundingBox()).y
    await toggle.click()
    await expect(allRecent).toHaveCount(0)
    await expect(btn('展开全部对话')).toBeInViewport()
    const folded = await allHistory.boundingBox()
    const status = await p.locator('.sidebar-status').boundingBox()
    assert(Math.abs(folded.y + folded.height - status.y) <= 1)
    await btn('展开全部对话').click()
    await expect(allRecent).toHaveCount(sessions.length + 1)
    assert(Math.abs((await allHistory.boundingBox()).y - start) <= 1)
  }
  await checkFoldedHistory()
  await expect(recent).toHaveCount(sessions.length)
  await p.setViewportSize({ width: 667, height: 320 })
  await btn('展开侧栏').click()
  await checkClientVersions()
  await client.click()
  await expect(statusCard).toBeInViewport({ ratio: 1 })
  await expect(statusActions).toHaveText(['刷新状态'])
  await expect(statusActions).toBeInViewport({ ratio: 1 })
  await p.keyboard.press('Escape')
  await expect(statusCard).toBeHidden()
  await expect(client).toBeFocused()
  await btn('折叠当前项目对话').click()
  await checkFoldedHistory()
  await btn('展开当前项目对话').click()
  console.log('✓ Folded history docks above the sidebar footer on desktop and mobile')
  await expect(recent).toHaveCount(sessions.length)
  await btn('折叠全部对话').click()
  await btn('收起侧栏').click()
  await btn('展开侧栏').click()
  await expect(btn('展开全部对话')).toHaveAttribute('aria-expanded', 'false')
  await p.locator('.history-groups').evaluate((el) => (el.scrollTop = 0))
  await expect(btn('展开全部对话')).toBeInViewport()
  await btn('展开全部对话').click()
  await expect(allRecent.first()).toBeInViewport({ ratio: 1 })
  await expect(allRecent).toHaveCount(sessions.length + 1)
  await expect(
    p.locator('.history-groups').getByRole('button', { name: /^(查看全部|收起|定位当前)$/ }),
  ).toHaveCount(0)
  await outside.click()
  await btn('打开项目').click()
  await p.setViewportSize({ width: 1360, height: 790 })
  await expect(p.locator('.project')).toContainText(other.name)
  await expect(recent).toHaveCount(1)
  await expect(recent).toContainText(otherSession.title)
  await expect(allRecent).toHaveCount(sessions.length + 1)
  await expect(allRecent.filter({ hasText: otherSession.title })).toHaveCount(1)
  await expect(allHistory).toContainText(project.name)
  await p.reload()
  await expect(recent).toHaveCount(sessions.length)
  console.log('✓ Confirming a project switch replaces only the project-specific list')

  await btn('折叠全部对话').click()
  await p.locator('.project').click()
  await p.locator('.projects button').filter({ hasText: other.name }).click()
  await expect(p.locator('.dialog-project input')).toHaveValue(other.path)
  const updated = { ...otherSession, title: '切换后更新的对话' }
  await p.route(
    '**/api/claude/sessions?project=' + other.id,
    (r) => r.fulfill({ json: { sessions: [updated] } }),
    {
      times: 1,
    },
  )
  await btn('打开项目').click()
  await expect(p.locator('.project')).toContainText(other.name)
  await expect(recent).toHaveCount(1)
  await expect(recent).toContainText(updated.title)
  await expect(btn('展开全部对话')).toHaveAttribute('aria-expanded', 'false')
  await expect(allRecent).toHaveCount(0)
  await btn('展开全部对话').click()
  await expect(allRecent).toHaveCount(sessions.length + 1)
  await expect(allHistory).toContainText(updated.title)
  await p.reload()
  await expect(recent).toHaveCount(sessions.length)
  console.log('✓ Combined history stays folded across drawer remounts and project switches until reopened')

  await field.fill('搜索 @xyz')
  await field.press('Enter')
  await wait(500)
  await field.press('Enter')
  await wait(100)
  assert.equal(await count(), 0)
  await field.press('Escape')
  await field.fill('检查 @tes')
  await p.getByRole('option', { name: /test.ts/ }).waitFor()
  await field.press('Enter')
  await expect(field).toHaveValue(/@src\/test.ts/)
  assert.equal(await count(), 0)
  console.log('✓ completion')
  await field.fill('第二 第三')
  await field.evaluate((el) => el.setSelectionRange(2, 2))
  await btn('添加附件或上下文').click()
  await p.locator('.popover button').filter({ hasText: '引用项目文件' }).click()
  await wait(140)
  await expect(field).toHaveValue('第二 @ 第三')
  await field.press('Control+z')
  await expect(field).toHaveValue('第二 第三')
  await field.fill('/permissions')
  await field.press('Escape')
  await btn('添加附件或上下文').click()
  const chooser = p.waitForEvent('filechooser')
  await p.getByText('上传图片或文本', { exact: true }).click()
  await (
    await chooser
  ).setFiles({ name: 'note.md', mimeType: 'text/plain', buffer: Buffer.from('private test') })
  await expect(btn('移除 note.md')).toBeVisible()
  await expect(field).toHaveValue('/permissions')
  await btn('发送').click()
  await p.locator('.cli-guide').waitFor()
  await p.keyboard.press('Escape')
  await expect(field).toHaveValue('/permissions')
  await expect(btn('移除 note.md')).toBeVisible()
  assert.equal(await count(), 0)
  console.log('✓ local attachments')
  await field.fill('临时草稿')
  await recent.first().click()
  await expect(field).toHaveValue('')
  await field.fill('第一段草稿')
  await recent.nth(2).click()
  await expect(field).toHaveValue('')
  await recent.first().click()
  await expect(field).toHaveValue('第一段草稿')
  await p.locator('.saved-drafts').click()
  await p.locator('.dialog-drafts button.menu-item').filter({ hasText: '临时草稿' }).click()
  await expect(field).toHaveValue('临时草稿')
  await expect(btn('移除 note.md')).toBeVisible()
  await btn('移除 note.md').click()
  console.log('✓ draft switch')
  await p.locator('.choice.mode').click()
  await p.locator('.mode-options button').filter({ hasText: '拒绝未授权操作' }).click()
  await field.press('Shift+Tab')
  await expect(btn('拒绝未授权操作')).toBeVisible()
  const priorProjectRequests = projects
  await p.locator('.project').click()
  await btn('打开其他项目').click()
  await p.locator('.dialog-project input').fill('/other')
  await btn('打开项目').click()
  await p.keyboard.press('Escape')
  await wait(600)
  assert.equal(projects, priorProjectRequests + 1)
  await expect(p.locator('.project')).toContainText('projectX')
  await expect(field).toHaveValue('临时草稿')
  console.log('✓ project dismissal and permissions')
  await btn('搜索对话').focus()
  await p.keyboard.press('Enter')
  await expect(search.locator('.scope-filter [aria-pressed=true]')).toHaveText('全部对话')
  await expect(search.locator('.results')).toContainText('其他项目')
  await search.getByRole('button', { name: '当前项目', exact: true }).focus()
  await p.keyboard.press('Enter')
  await expect(search.locator('.scope-filter [aria-pressed=true]')).toHaveText('当前项目')
  await expect(search.locator('.results')).not.toContainText('其他项目')
  await search.getByRole('textbox').fill('会话记录 23')
  await p.keyboard.press('Enter')
  await expect(currentHistory.locator('.recent[data-active=true]')).toContainText('会话记录 23')
  await expect(currentHistory.locator('.recent[data-active=true]')).toBeInViewport()
  await btn('折叠当前项目对话').click()
  await btn('展开当前项目对话').click()
  await expect(recent).toHaveCount(sessions.length)
  await expect(currentHistory.locator('.recent[data-active=true]')).toBeInViewport()
  await expect(allRecent).toHaveCount(sessions.length + 1)
  await btn('添加附件或上下文').click()
  await btn('选择智能体').click()
  await p.locator('.dialog-agents input').fill('reviewer')
  await p.keyboard.press('Enter')
  await expect(p.locator('.attachments')).toContainText('code-reviewer')
  console.log('✓ search')
  await field.fill('task 1')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  assert.equal(await p.evaluate(() => window.requests[0].mode), 'dontAsk')
  await field.fill('task 2')
  await btn('本轮结束后发送').click()
  await expect(p.locator('.queue-note').last()).toContainText('task 2')
  assert.equal(await count(), 1)
  await flush({ type: 'text', text: '任务一结束' }, done)
  await expect.poll(count).toBe(2)
  await expect(btn('停止生成')).toBeVisible()
  await field.fill('task 3')
  await field.press('Enter')
  await expect(p.locator('.queue-note').last()).toContainText('task 3')
  console.log('✓ queue')
  await p.setViewportSize({ width: 390, height: 815 })
  await btn('展开侧栏').click()
  await wait(200)
  await p.keyboard.press('Shift+Tab')
  assert(await p.evaluate(() => !!document.activeElement.closest('.sidebar')))
  await p.keyboard.press('Escape')
  await expect(p.locator('.sidebar')).toBeHidden()
  assert.equal(stops, 0)
  await p.keyboard.press('Escape')
  await expect.poll(() => stops).toBe(1)
  await wait(400)
  assert.equal(await count(), 2)
  await p.locator('.queue-note button').filter({ hasText: '编辑' }).click()
  await expect(field).toHaveValue('task 3')
  console.log('✓ interruption')
  await field.fill('task 4')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  await field.fill('after approval')
  await field.press('Enter')
  await expect(p.locator('.queue-note').last()).toContainText('after approval')
  const requestId = crypto.randomUUID()
  await flush({
    type: 'permission',
    toolId: 'approval',
    requestId,
    name: 'Bash',
    input: { command: 'echo mock' },
  })
  await p.locator('.approval').waitFor()
  await btn('添加反馈').click()
  await p.keyboard.press('Escape')
  assert.equal(stops, 1)
  await flush(
    { type: 'permission_closed', requestId, toolId: 'approval', outcome: 'denied' },
    { type: 'text', text: '未运行' },
    done,
  )
  await expect(p.locator('.queue-note').last()).toContainText('待发已暂停')
  assert.equal(await count(), 3)
  await p.locator('.queue-note button').filter({ hasText: '移除' }).click()
  console.log('✓ pending approval pauses one-shot queue')
  for (const width of [320, 360, 390, 667, 834, 900, 1100, 1366]) {
    await p.setViewportSize({ width, height: width === 667 ? 320 : 743 })
    await wait(160)

    const overflow = await p
      .locator('.top,.composer-tools')
      .evaluateAll((list) => list.some((el) => el.scrollWidth > el.clientWidth + 1))
    assert.equal(overflow, false, 'unexpected overflow at ' + width)
    if (width <= 390) await expect(p.locator('.short-mode')).toHaveText('拒绝')
  }
  await btn('设置').click()
  await expect(p.locator('.dialog-settings')).toBeVisible()
  await expect(p.getByText('短时断线重连')).toHaveCount(0)
  await p.keyboard.press('Escape')
  await field.fill('断线测试')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  let reconnect
  await p.route('**/api/claude/reconnect', (r) => {
    reconnect = r.request().postDataJSON()
    return r.fulfill({
      body:
        [
          { type: 'text', seq: 2, text: '仅一次' },
          { type: 'text', seq: 3, text: '接续成功' },
          { ...done, sessionId: sessions[22].id, seq: 4 },
        ]
          .map((ev) => JSON.stringify(ev))
          .join('\n') + '\n',
    })
  })
  await flush({ type: 'text', seq: 2, text: '仅一次' })
  await p.evaluate(() => window.drop())
  await expect(p.locator('.assistant .prose').last()).toHaveText('仅一次接续成功')
  const run = await p.evaluate(() => window.requests.at(-1))
  assert.equal(run.resumable, true)
  assert.deepEqual(reconnect, { runId: run.runId, project: run.project, after: 2 })
  assert.equal(await count(), 4)
  console.log('✓ reconnected by default after a dropped stream without re-submitting')
  await field.fill('消息 5')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  await field.fill('待发转草稿')
  await field.press('Enter')
  await expect(p.locator('.queue-note').last()).toContainText('待发转草稿')
  await field.fill('另外的草稿')
  await flush({ type: 'error', message: '模拟失败', changes: [{ path: 'src/demo.ts' }] })
  await expect(p.locator('.recovery')).toContainText('src/demo.ts')
  await btn('存草稿').click()
  await expect(field).toHaveValue('另外的草稿')
  await p.locator('.saved-drafts').click()
  await p.locator('.dialog-drafts .menu-item').filter({ hasText: '待发转草稿' }).click()
  await expect(field).toHaveValue('待发转草稿')
  await p.locator('.saved-drafts').click()
  await p.locator('.dialog-drafts .menu-item').filter({ hasText: '另外的草稿' }).click()
  await expect(field).toHaveValue('另外的草稿')
  assert.equal(await count(), 5)
  console.log('✓ two independent unsent drafts survived failure and a queue pause')
  await field.fill('模拟未受理')
  await btn('发送').click()
  await expect(p.locator('.problem').last()).toContainText('请先刷新连接')
  await expect(field).toHaveValue('模拟未受理')
  await field.fill('恢复这条消息')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  await flush({ type: 'error', message: '模拟失败' })
  await btn('恢复原草稿').click()
  await expect(field).toHaveValue('恢复这条消息')
  assert.equal(await count(), 7)
  console.log('✓ rejected and interrupted runs preserve drafts without automatic replay')
  // A saved opt-out from an older build must not disable automatic recovery.
  await p.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('ccdesk.settings'))
    localStorage.setItem('ccdesk.settings', JSON.stringify({ ...prefs, reconnect: false }))
  })
  await p.reload()
  await recent.first().click()
  await expect(p.locator('.assistant .prose')).toHaveText('欢迎回来')
  await field.fill('回到这条提问')
  await btn('发送').click()
  await btn('停止生成').waitFor()
  await flush({ type: 'text', text: '原答复' }, done)
  assert.equal(await p.evaluate(() => window.requests[0].resumable), true)
  const original = await p.evaluate(() => window.requests[0].sessionId)
  await p.locator('.message.assistant').last().hover()
  await btn('在新分支中重新生成').last().click()
  await btn('停止生成').waitFor()
  await flush({ type: 'text', text: '另一个回答' }, done)
  await expect(p.locator('.assistant .prose').last()).toHaveText('另一个回答')
  const messages = Array.from({ length: 55 }, (_, i) => [
    { id: 'u' + i, role: 'user', parts: [{ type: 'text', text: i === 1 ? '回到这条提问' : '问题 ' + i }] },
    { id: 'a' + i, role: 'assistant', parts: [{ type: 'text', text: '答复 ' + i }] },
  ]).flat()
  await p.route('**/api/claude/sessions/' + original + '?*', (r) => r.fulfill({ json: { messages } }))
  await btn('当前会话操作').click()
  await p.getByRole('menuitem', { name: /返回父会话/ }).click()
  await p.locator('[data-message-id="u1"]').waitFor()
  await wait(350)
  await expect(p.locator('[data-message-id="u1"]')).toBeInViewport()
  await expect(p.locator('.history-find')).toHaveCount(0)
  assert((await p.locator('[data-message-id]').count()) < messages.length)
  console.log('✓ parent navigation locates regenerated questions after CLI IDs change')
  await p.route('**/api/providers', (r) =>
    r.fulfill({
      json: {
        providers: [
          {
            id: 'gateway',
            name: '测试连接',
            preset: 'custom',
            baseUrl: 'https://example.test',
            hasKey: true,
            auth: 'bearer',
            revision: '1',
            models: [{ id: 'example-model' }],
          },
        ],
      },
    }),
  )
  await p.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('ccdesk.settings'))
    localStorage.setItem(
      'ccdesk.settings',
      JSON.stringify({ ...prefs, model: '-provider:gateway:example-model' }),
    )
  })
  await p.reload()
  await recent.nth(1).click()
  await expect(p.locator('.assistant .prose')).toHaveText('欢迎回来')
  await field.fill('历史连接未知')
  await btn('上下文用量').click()
  await btn('压缩上下文').click()
  await expect(p.getByRole('alertdialog')).toContainText('https://example.test')
  await p.getByRole('alertdialog').getByText('取消').click()
  await expect(field).toHaveValue('历史连接未知')
  assert.equal(await count(), 0)
  await btn('发送').click()
  await expect(p.getByRole('alertdialog')).toContainText('https://example.test')
  await p.getByRole('alertdialog').getByText('取消').click()
  await expect(field).toHaveValue('历史连接未知')
  assert.equal(await count(), 0)
  await btn('发送').click()
  await p.getByRole('alertdialog').getByRole('button', { name: '继续当前对话' }).click()
  assert.equal(await count(), 0)
  await btn('发送').click()
  await btn('停止生成').waitFor()
  await btn('上下文用量').click()
  await expect(btn('压缩上下文')).toBeDisabled()
  await p.keyboard.press('Escape')
  await flush({ type: 'text', text: '已同意' }, { ...done, context: { used: 172000, limit: 200000 } })
  await expect.poll(count).toBe(1)
  console.log('✓ continuing old history on a new connection requires consent and an explicit send')
  await field.fill('压缩期间保留草稿')
  const compact = async () => {
    await btn('上下文用量').click()
    await expect(p.locator('.context-title')).toContainText('86%')
    await btn('压缩上下文').click()
    await expect(p.locator('.streaming .activity-label')).toHaveText('正在压缩上下文')
    await expect(btn('停止生成')).toBeVisible()
    await expect(p.locator('.queue-send')).toBeHidden()
  }
  await compact()
  const request = await p.evaluate(() => window.requests.at(-1))
  assert.equal(request.prompt, '/compact')
  assert.equal(request.providerId, 'gateway')
  assert.equal(request.sessionId, await p.evaluate(() => window.requests[0].sessionId))
  await flush({ type: 'error', message: '压缩未完成' })
  await expect(p.locator('.toast')).toHaveText('压缩未完成')
  await expect(p.locator('.recovery,.compact-boundary')).toHaveCount(0)
  await expect(field).toHaveValue('压缩期间保留草稿')
  await compact()
  await btn('停止生成').click()
  await expect(p.locator('.toast')).toHaveText('已停止压缩上下文')
  await expect(field).toHaveValue('压缩期间保留草稿')
  await compact()
  await flush(
    { type: 'text', text: '做过的决定和未完成的任务' },
    { ...done, compacted: true, checkpoint: crypto.randomUUID(), context: { used: 21000, limit: 200000 } },
  )
  await p.locator('.compact-boundary summary').filter({ hasText: '已压缩上下文' }).click()
  await expect(p.locator('.compact-boundary')).toContainText('做过的决定')
  await expect(p.locator('.message.user')).toHaveCount(2)
  await expect(field).toHaveValue('压缩期间保留草稿')
  await btn('上下文用量').click()
  await expect(p.locator('.context-title')).toContainText('10.5%')
  await expect(btn('压缩上下文')).toBeDisabled()
  assert.equal(await count(), 4)
  console.log(
    '✓ Compaction honors routing consent, preserves drafts, handles failure and cancellation, refreshes usage',
  )
  await p.close()
  assert.deepEqual(errors, [])
}
