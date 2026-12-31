import { useState } from 'react'
import {
  ChevronRight,
  GitBranch,
  FolderTree,
  BookOpenText,
  AppWindow,
  CodeXml,
  ExternalLink,
  Globe,
  LogIn,
  Pencil,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react'
import type { Capabilities, McpInfo } from '../shared/claude'
import type { McpCatalogItem, McpConfig, McpEntry, McpPreview, McpSearch } from '../shared/mcp'
import { Icon, Waiting } from './ui'
import {
  Discover,
  Empty,
  Facts,
  Filter,
  ManagerModal,
  Navigation,
  Section,
  useInventory,
  Warnings,
  type ManagerProps,
} from './extensionUI'
import { McpEditor, connection, ranges, type Draft } from './McpEditor'

const labels = ['已配置', '发现服务']
const statusName: Record<string, string> = {
  connected: '已连接',
  disabled: '已停用',
  failed: '连接失败',
  pending: '连接中',
  'needs-auth': '需要授权',
  shadowed: '未生效',
  configured: '已配置',
}
const owners: Record<string, string> = {
  managed: '组织托管',
  enterprise: '组织托管',
  plugin: '插件提供',
  sdk: 'SDK 提供',
  claudeai: 'Claude.ai',
  dynamic: '会话服务',
  local: ranges.local,
  user: ranges.user,
  project: ranges.project,
}
const actionName = { add: '添加', edit: '保存修改', remove: '移除' }
type Service = { key: string; name: string; entry?: McpEntry; live?: McpInfo; status: string }
function services(entries: McpEntry[], live: McpInfo[]) {
  const rows: Service[] = entries.map((entry) => {
    const runtime = entry.shadowed
      ? undefined
      : live.find((m) => m.name === entry.name && (!m.scope || m.scope === entry.scope))
    return {
      key: entry.scope + ':' + entry.name,
      name: entry.name,
      entry,
      live: runtime,
      status: entry.shadowed ? 'shadowed' : (runtime?.status ?? 'configured'),
    }
  })
  for (const m of live)
    if (!rows.some((row) => row.live === m))
      rows.push({ key: 'sdk:' + m.name, name: m.name, live: m, status: m.status })
  const order = ['needs-auth', 'failed', 'pending', 'connected', 'configured', 'disabled', 'shadowed']
  return rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
}
function ConfigInfo({ config }: { config: McpConfig }) {
  return (
    <Facts
      data={
        'url' in config
          ? {
              协议: connection(config),
              服务地址: config.url,
              请求头: Object.keys(config.headers || {}).join('、'),
              客户端: config.oauth?.clientId,
            }
          : {
              启动命令: (
                <code>
                  {[config.command, ...(config.args ?? [])]
                    .map((s) => (/[\s"']/.test(s) ? JSON.stringify(s) : s))
                    .join(' ')}
                </code>
              ),
              环境变量: Object.keys(config.env || {}).join('、'),
            }
      }
    />
  )
}
function ServiceDetail({
  row,
  edit,
  remove,
  plugins,
  operate,
  login,
}: {
  row: Service
  edit: (e: McpEntry) => void
  remove: (e: McpEntry) => void
  plugins: (name?: string) => void
  operate: (v: 'enable' | 'disable' | 'reconnect') => void
  login: () => void
}) {
  const { entry, live, status, name } = row
  const source = live?.source || live?.scope || ''
  const plugin = source === 'plugin' || name.startsWith('plugin:')
  const writable =
    entry && !entry.readOnly && !plugin && !['managed', 'enterprise', 'sdk', 'claudeai'].includes(source)
  const canOperate =
    !!live && !plugin && !entry?.readOnly && !['managed', 'enterprise', 'sdk', 'claudeai'].includes(source)
  const messages: string[] = []
  if (entry?.shadowed) messages.push('另一个同名服务优先生效。此处只管理当前范围中的配置。')
  if (entry?.readOnly) messages.push('该服务包含受管或高级配置，请在原配置中修改。')
  if (live?.issue) messages.push(live.issue)
  return (
    <>
      <div className="ext-scroll ext-detail">
        <Facts
          data={{
            服务: name,
            状态: statusName[status] || status,
            范围: entry ? ranges[entry.scope] : owners[source] || source,
            版本: live?.version,
          }}
        />
        {entry && <ConfigInfo config={entry.config} />}
        <Warnings items={messages} />
        {canOperate && (
          <div className="ext-control">
            {status === 'needs-auth' ? (
              <button className="ext-link" onClick={login}>
                <LogIn size={15} />
                登录授权
              </button>
            ) : status !== 'disabled' ? (
              <button className="ext-link" onClick={() => operate('reconnect')}>
                <RefreshCw size={14} />
                重新连接
              </button>
            ) : null}
            <button className="secondary" onClick={() => operate(status === 'disabled' ? 'enable' : 'disable')}>
              {status === 'disabled' ? '启用服务' : '停用服务'}
            </button>
          </div>
        )}
        {plugin && (
          <button
            className="ext-link"
            onClick={() => plugins(name.startsWith('plugin:') ? name.split(':')[1] : undefined)}
          >
            <Puzzle size={16} />
            管理所属插件
            <ChevronRight size={15} />
          </button>
        )}
        <Section label="可用工具" count={live?.tools?.length} />
        {!live?.tools?.length ? (
          <p className="ext-note">
            {status === 'connected' ? '当前连接未返回工具清单。' : '连接成功后可查看工具及用途。'}
          </p>
        ) : (
          live.tools.map((t) => (
            <details key={t.name} className="ext-tool">
              <summary>
                <Wrench size={14} />
                {t.name}
                <small>{t.destructive ? '可能修改数据' : t.readOnly ? '只读' : ''}</small>
              </summary>
              <p>{t.description || '服务未提供说明'}</p>
            </details>
          ))
        )}
      </div>
      {writable && (
        <footer>
          <button className="ext-remove" onClick={() => remove(entry)}>
            <Trash2 size={14} />
            移除
          </button>
          <button className="secondary" onClick={() => edit(entry)}>
            <Pencil size={14} />
            编辑配置
          </button>
        </footer>
      )}
    </>
  )
}

export function McpManager(props: ManagerProps) {
  const state = useInventory<{ servers: McpEntry[] }>('mcp', props)
  const { items, request, run, changed } = state
  const [tab, select] = useState(labels[0])
  const [local, filter] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<McpSearch>()
  const [catalog, open] = useState<McpCatalogItem>()
  const [key, inspect] = useState('')
  const [draft, edit] = useState<Draft>()
  const [plan, review] = useState<McpPreview>()
  const online = tab === labels[1]
  const rows = services(items?.servers ?? [], props.caps?.mcp ?? [])
  const row = rows.find((s) => s.key === key)
  const filtered = rows.filter((s) =>
    [s.name, s.live?.source, ...(s.live?.tools?.map((t) => t.name) ?? [])]
      .join(' ')
      .toLowerCase()
      .includes(local.toLowerCase().trim()),
  )
  const title = plan
    ? '确认' + actionName[plan.action]
    : draft
      ? draft.original
        ? '编辑配置'
        : '添加 MCP 服务'
      : catalog
        ? '服务详情'
        : row?.name
  function back() {
    if (plan) review(undefined)
    else if (draft) edit(undefined)
    else if (catalog) open(undefined)
    else inspect('')
  }
  function preview(data: object) {
    void run('正在检查配置和运行环境…', async () => review(await request<McpPreview>('preview', data)))
  }
  function apply(plan: McpPreview) {
    void run('正在' + actionName[plan.action] + '…', async () => {
      await request('apply', { token: plan.token })
      review(undefined)
      edit(undefined)
      inspect('')
      open(undefined)
      select(labels[0])
      filter('')
      changed(plan.action === 'remove' ? '服务已移除' : '配置已保存，正在检查连接')
    })
  }
  function suggested(name: string) {
    void run('正在读取服务详情…', async () => {
      const page = await request<McpSearch>('search', { query: name })
      const result = page.servers.find((entry) => entry.name === name)
      if (!result) throw new Error('目录中暂时找不到这个来源，请尝试手动搜索。')
      open(result)
    })
  }
  function search(value: string, cursor?: string) {
    setQuery(value)
    if (!cursor) setResults(undefined)
    void run('正在查询 MCP 目录…', async () => {
      const page = await request<McpSearch>('search', { query: value.trim(), cursor })
      setResults(cursor ? { ...page, servers: [...(results?.servers ?? []), ...page.servers] } : page)
    })
  }
  function runtime(name: string, action: 'enable' | 'disable' | 'reconnect') {
    void run(action === 'reconnect' ? '正在重新连接…' : '正在切换服务状态…', async () => {
      const caps = await request<Capabilities>('runtime', { name, action })
      changed('已刷新服务状态', caps)
    })
  }
  function login(name: string) {
    void run('请在浏览器中完成授权，完成后会自动检查连接…', async () => {
      await request('login', { name })
      changed('已完成授权')
    })
  }
  return (
    <ManagerModal
      manager={props}
      root="MCP 服务"
      title={title}
      back={back}
      state={state}
      notice={props.caps?.mcpError}
      action={
        <button
          disabled={!!state.pending}
          className="ext-add"
          onClick={() => {
            state.fail('')
            edit({ name: '', config: { type: 'http', url: '' } })
          }}
        >
          <Plus size={15} />
          添加
        </button>
      }
    >
      <div className="ext-library" hidden={!!title}>
        <Navigation
          labels={labels}
          value={tab}
          change={(v) => {
            select(v)
            state.fail('')
          }}
        >
          <Icon label="查看管理命令" onClick={props.guide}>
            <CodeXml />
          </Icon>
        </Navigation>
        {online ? (
          <Filter
            key="online"
            label="按名称搜索 MCP 官方目录"
            value={query}
            change={(q) => {
              setQuery(q)
              setResults(undefined)
            }}
            submit={search}
          />
        ) : (
          <Filter key="local" label="搜索服务或工具…" value={local} change={filter} />
        )}
        <div className="ext-scroll" key={'results:' + tab + local}>
          {online ? (
            !results ? (
              <Discover
                provider="MCP Registry"
                samples={['notion', 'postgres', 'figma', 'sentry']}
                search={search}
              >
                <Section label="常用服务" />
                {(
                  [
                    ['github/github-mcp-server', 'GitHub', GitBranch],
                    ['microsoft/playwright-mcp', 'Playwright', AppWindow],
                    ['upstash/context7', 'Context7', BookOpenText],
                    ['modelcontextprotocol/server-filesystem', 'Filesystem', FolderTree],
                  ] as const
                ).map(([id, label, Glyph]) => (
                  <button className="ext-item" key={id} onClick={() => suggested('io.github.' + id)}>
                    <Glyph />
                    <div>
                      <strong>{label}</strong>
                      <small>{id}</small>
                    </div>
                    <ChevronRight />
                  </button>
                ))}
                <button className="ext-feature" onClick={() => search('')}>
                  <Globe />
                  <div>
                    <strong>浏览所有服务</strong>
                    <small>打开 MCP Registry 公开目录</small>
                  </div>
                  <ChevronRight />
                </button>
              </Discover>
            ) : (
              <>
                <button
                  className="ext-link"
                  onClick={() => {
                    setResults(undefined)
                    setQuery('')
                  }}
                >
                  ‹ 返回常用服务
                </button>
                {results.servers.map((s, i) => (
                  <button className="ext-item" data-result key={s.name + i} onClick={() => open(s)}>
                    <Plug />
                    <div>
                      <strong>{s.name.split('/').pop()}</strong>
                      <small>
                        {s.name} · {s.version}
                      </small>
                      <small>{s.description}</small>
                    </div>
                    <small>{[...new Set(s.templates.map((t) => t.label))].join(' / ') || '详情'}</small>
                    <ChevronRight />
                  </button>
                ))}
                {!results.servers.length && <Empty>没有找到匹配的服务</Empty>}
                {results.cursor && (
                  <button className="ext-load secondary" onClick={() => search(query, results.cursor)}>
                    加载更多
                  </button>
                )}
              </>
            )
          ) : (
            <>
              {((!items && state.loading) || (!props.caps && props.refreshing)) && !rows.length ? (
                <Waiting text="正在读取配置…" />
              ) : !filtered.length ? (
                <Empty>
                  {local ? (
                    '没有匹配的服务或工具'
                  ) : (
                    <>
                      <Plug />
                      <b>还没有配置 MCP 服务</b>
                      <span>从官方目录查找服务，或手动添加连接。</span>
                      <button className="secondary" onClick={() => select(labels[1])}>
                        发现服务
                      </button>
                    </>
                  )}
                </Empty>
              ) : (
                <>
                  <Section label={props.project.name} count={filtered.length} />
                  {filtered.map((s) => {
                    const { entry, live, status, name } = s
                    const source = live?.source || live?.scope || ''
                    const hint = [
                      entry ? ranges[entry.scope] : owners[source] || source,
                      entry ? connection(entry.config) : '',
                      live?.tools?.length ? live.tools.length + ' 个工具' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                    const canAct =
                      entry &&
                      !entry.readOnly &&
                      !entry.shadowed &&
                      !(live?.source === 'plugin') &&
                      !name.startsWith('plugin:')
                    const Glyph = entry && 'command' in entry.config ? Terminal : Globe
                    return (
                      <div className="ext-row" key={s.key}>
                        <button className="ext-item" data-result onClick={() => inspect(s.key)}>
                          <Glyph />
                          <div>
                            <strong>{name}</strong>
                            <small>{hint}</small>
                          </div>
                          <small className="ext-tag" data-tone={status}>
                            <i />
                            {statusName[status] || status}
                          </small>
                        </button>
                        {canAct && status === 'needs-auth' ? (
                          <Icon label={'登录授权 ' + name} onClick={() => login(name)}>
                            <LogIn />
                          </Icon>
                        ) : canAct && status === 'failed' ? (
                          <Icon label={'重新连接 ' + name} onClick={() => runtime(name, 'reconnect')}>
                            <RefreshCw />
                          </Icon>
                        ) : (
                          <Icon label={'查看 ' + name} onClick={() => inspect(s.key)}>
                            <ChevronRight />
                          </Icon>
                        )}
                      </div>
                    )
                  })}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {plan && (
        <>
          <div className="ext-scroll ext-detail">
            <Facts data={{ 使用范围: ranges[plan.scope], 来源: draft?.source }} />
            {plan.servers.map((server) => (
              <section key={server.name} className="ext-config">
                <strong>{server.name}</strong>
                <ConfigInfo config={server.config} />
                <Warnings items={server.warnings} />
              </section>
            ))}
            <p className="ext-note">
              {plan.action === 'remove'
                ? '只会移除此范围中的配置。其他范围的同名服务可能重新生效。'
                : '保存后 Claude Code 将尝试连接，可能下载并运行本地程序。请仅确认你信任的配置。'}
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={back}>
              取消
            </button>
            <button
              className={'primary ' + (plan.action === 'remove' ? 'ext-danger' : '')}
              onClick={() => apply(plan)}
            >
              确认{actionName[plan.action]}
            </button>
          </footer>
        </>
      )}
      {draft && (
        <div className="ext-editor" hidden={!!plan}>
          <McpEditor draft={draft} preview={preview} />
        </div>
      )}
      {!plan &&
        !draft &&
        (catalog ? (
          <div className="ext-scroll ext-detail">
            <Facts
              data={{
                服务: catalog.name,
                版本: catalog.version,
                源代码: catalog.repository && (
                  <a href={catalog.repository} target="_blank" rel="noopener noreferrer">
                    {catalog.repository}
                    <ExternalLink size={13} />
                  </a>
                ),
              }}
            />
            <p className="ext-note">{catalog.description}</p>
            <Section label="选择连接方式" />
            {catalog.templates.map((t, i) => {
              const config = t.config
              const Glyph = 'url' in config ? Globe : Terminal
              return (
                <button
                  className="ext-item"
                  key={i}
                  onClick={() =>
                    edit({
                      name: catalog.suggestedName,
                      config,
                      source: catalog.name + ' · ' + catalog.version,
                      notes: t.notes,
                    })
                  }
                >
                  <Glyph />
                  <div>
                    <strong>{t.label}</strong>
                    <small>
                      {'url' in config ? config.url : [config.command, ...(config.args ?? [])].join(' ')}
                    </small>
                  </div>
                  <ChevronRight />
                </button>
              )
            })}
            {!catalog.templates.length && (
              <p className="ext-note">未找到支持的安装方式，请参考发布者的文档手动添加。</p>
            )}
          </div>
        ) : (
          row && (
            <ServiceDetail
              row={row}
              plugins={props.plugins}
              edit={(entry) => edit({ name: entry.name, config: entry.config, original: entry })}
              remove={(entry) =>
                preview({ name: entry.name, scope: entry.scope, revision: entry.revision, remove: true })
              }
              operate={(action) => runtime(row.name, action)}
              login={() => login(row.name)}
            />
          )
        ))}
    </ManagerModal>
  )
}
