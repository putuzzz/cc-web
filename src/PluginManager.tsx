import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Puzzle,
  RefreshCw,
  Store,
  TriangleAlert,
} from 'lucide-react'
import type {
  PluginAction,
  PluginApplyResult,
  PluginCatalog,
  PluginItem,
  PluginPreview,
  PluginScope,
} from '../shared/plugins'
import { api, errorMessage, Icon, Menu, Modal, Waiting } from './ui'
import { Choice, Empty, Facts, Filter, Navigation, Section } from './extensionUI'
import './plugins.css'

const installScopes = {
  local: '仅我 · 当前项目',
  project: '团队 · 当前项目',
  user: '仅我 · 所有项目',
}
const scopeLabels = { ...installScopes, managed: '组织管理' }
const verbs = { install: '安装', enable: '启用', disable: '停用', uninstall: '卸载', update: '更新' }
const actionDescriptions = {
  install: '将安装整个插件。市场可能未列出所有技能、钩子和 MCP 服务，请先检查来源和内容。',
  update: '将获取该市场的最新版本。新版本可能变更工具、钩子和依赖。',
  enable: '将启用整个插件及其包含的技能、钩子和服务。',
  disable: '插件提供的技能和服务将一并停用。保留安装，之后可以恢复。',
  uninstall: '移除该范围的插件、技能和服务，保留插件数据目录。',
}

type Props = {
  project: string
  initialPlugin?: string
  initialDiscover?: boolean
  onChanged: () => void
  onBack: () => void
  onClose: () => void
}

function pluginSource(source?: string) {
  if (!source) return
  const [url, ...parts] = source.split(' · ')
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url)) return source
  const hash = parts.at(-1)
  const version = hash && /^[a-f0-9]{40}$/.test(hash) ? '/tree/' + hash : ''
  const folder =
    version && parts.length === 2 && parts[0].split('/').every((segment) => /^[\w-]+$/.test(segment))
      ? '/' + parts[0]
      : ''
  return (
    <a href={url.replace(/\.git$/, '') + version + folder} target="_blank" rel="noopener noreferrer">
      {source}
      <ExternalLink size={12} />
    </a>
  )
}

export function PluginManager({
  project,
  initialPlugin,
  initialDiscover = false,
  onChanged,
  onBack,
  onClose,
}: Props) {
  const [catalog, setCatalog] = useState<PluginCatalog>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [discover, setDiscover] = useState(initialDiscover)
  const [market, setMarket] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState<PluginItem>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const initial = useRef(initialPlugin)
  const refreshRef = useRef(0)
  const onlineQuery = discover ? query.trim() : ''
  const remoteMarket = discover ? market : ''
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const abort = new AbortController()
    setLoading(true)
    setError('')
    const timer = setTimeout(
      () => {
        const force = refresh !== refreshRef.current
        refreshRef.current = refresh
        api<PluginCatalog>(
          'plugins/list',
          { project, discover, market: remoteMarket, query: onlineQuery, offset, refresh: force },
          'POST',
          abort.signal,
        )
          .then((data) => {
            if (abort.signal.aborted) return
            setCatalog(data)
            if (initial.current) {
              const name = initial.current
              initial.current = undefined
              const matches = data.installed.filter((item) =>
                [item.id, item.id.split('@')[0], item.namespace].includes(name),
              )
              if (matches.length === 1) setSelected(matches[0])
              else setQuery(name)
            }
            scroll.current?.scrollTo(0, 0)
          })
          .catch((e) => {
            if (!abort.signal.aborted) setError(errorMessage(e))
          })
          .finally(() => {
            if (!abort.signal.aborted) setLoading(false)
          })
      },
      discover && onlineQuery ? 200 : 0,
    )
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [project, refresh, discover, remoteMarket, onlineQuery, offset])

  const installed =
    catalog?.installed.filter(
      (p) =>
        (!market || market === p.market) &&
        [p.name, p.id, p.namespace, p.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    ) || []
  const rows = discover
    ? catalog?.available || []
    : [...installed].sort((a, b) => Number(!!a.readonly) - Number(!!b.readonly))
  const total = catalog?.total || 0
  const changeTab = (next: boolean) => {
    if (next === discover) return
    setOffset(0)
    setDiscover(next)
    setNotice('')
  }
  return (
    <Modal
      title={selected?.name || '插件管理'}
      className="extensions plugin-manager"
      close={onClose}
      back={
        selected
          ? () => {
              if (!busy) setSelected(undefined)
            }
          : onBack === onClose
            ? undefined
            : onBack
      }
      headerAction={
        !selected && (
          <div className="ext-actions">
            <Icon label="刷新插件列表" disabled={loading} onClick={() => setRefresh((v) => v + 1)}>
              <RefreshCw className={loading ? 'spin' : ''} />
            </Icon>
          </div>
        )
      }
    >
      {selected && (
        <PluginDetails
          key={selected.id}
          item={selected}
          busy={busy}
          setBusy={setBusy}
          project={project}
          onComplete={(message) => {
            setSelected(undefined)
            changeTab(false)
            setMarket('')
            setQuery('')
            setOffset(0)
            setNotice(message)
            setRefresh((v) => v + 1)
            onChanged()
          }}
        />
      )}
      <div hidden={!!selected} className="ext-library">
        <Navigation
          labels={['已安装', '插件市场']}
          value={discover ? '插件市场' : '已安装'}
          change={(v) => changeTab(v === '插件市场')}
        >
          <Menu
            align="end"
            label="筛选插件市场"
            className="plugin-market-menu"
            button={
              <button className="ext-link plugin-market">
                <Store size={15} />
                <span>{market || '全部市场'}</span>
                <ChevronDown size={13} />
              </button>
            }
          >
            {(close) =>
              [{ name: '', source: undefined }, ...(catalog?.markets || [])].map((m) => (
                <button
                  className="menu-item"
                  key={m.name}
                  onClick={() => {
                    setMarket(m.name)
                    setOffset(0)
                    close()
                  }}
                >
                  <span>
                    {m.name || '全部市场'}
                    {m.source && <small>{m.source}</small>}
                  </span>
                  {m.name === market && <Check className="tick" />}
                </button>
              ))
            }
          </Menu>
        </Navigation>
        <Filter
          label="搜索插件"
          value={query}
          change={(value) => {
            setQuery(value.slice(0, 200))
            setOffset(0)
          }}
        />
        {notice && (
          <div className="ext-notice" role="status">
            {notice}
          </div>
        )}
        <div className="ext-scroll" ref={scroll}>
          {loading ? (
            <Waiting text={discover ? '正在读取插件市场…' : '正在读取已安装插件…'} />
          ) : error ? (
            <div className="quiet" role="alert">
              {error}
              <br />
              <button className="secondary" onClick={() => setRefresh((v) => v + 1)}>
                重试
              </button>
            </div>
          ) : (
            <>
              {!rows.length && (
                <Empty>
                  {query || market
                    ? '没有匹配的插件'
                    : discover
                      ? '没有可用的插件，请在 Claude Code 的 /plugin 中检查市场。'
                      : '当前项目还没有安装插件。'}
                </Empty>
              )}
              {!!rows.length && (
                <Section label={discover ? '可用插件' : '已安装插件'} count={discover ? total : rows.length} />
              )}
              {rows.map((p) => (
                <button
                  data-result
                  className="ext-item plugin-row"
                  key={p.id + '-' + p.scope}
                  onClick={() => {
                    setNotice('')
                    setSelected(p)
                  }}
                >
                  <Puzzle />
                  <div>
                    <strong>{p.name}</strong>
                    <small>
                      {p.market === 'builtin' ? 'Claude Code 内置' : p.market}
                      {p.version ? ' · ' + p.version : ''}
                      {p.scope && !p.readonly ? ' · ' + scopeLabels[p.scope] : ''}
                    </small>
                    {discover && p.description && <small className="plugin-summary">{p.description}</small>}
                  </div>
                  {p.scope && (
                    <small className="ext-tag" data-tone={p.issues ? 'failed' : p.enabled ? 'ready' : ''}>
                      {p.issues ? '需检查' : p.enabled ? '已启用' : '已停用'}
                    </small>
                  )}
                  <ChevronRight />
                </button>
              ))}
            </>
          )}
        </div>
        {discover && !loading && !error && total > 50 && (
          <div className="plugin-page">
            <button disabled={!offset} onClick={() => setOffset((v) => Math.max(v - 50, 0))}>
              上一页
            </button>
            <span>
              {offset + 1} – {offset + rows.length} / {total.toLocaleString()}
            </span>
            <button disabled={offset + 50 >= total} onClick={() => setOffset((v) => v + 50)}>
              下一页
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}

function PluginDetails({
  item,
  project,
  busy,
  setBusy,
  onComplete,
}: {
  item: PluginItem
  project: string
  busy: boolean
  setBusy: (busy: boolean) => void
  onComplete: (message: string) => void
}) {
  const [scope, setScope] = useState<PluginScope>(item.scope && item.scope !== 'managed' ? item.scope : 'local')
  const [action, setAction] = useState<PluginAction>(
    item.scope ? (item.enabled ? 'disable' : 'enable') : 'install',
  )
  const [preview, setPreview] = useState<PluginPreview>()
  const [error, setError] = useState('')
  const [approved, setApproved] = useState(false)
  const [retry, setRetry] = useState(0)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (item.readonly) return
    const abort = new AbortController()
    setPreview(undefined)
    setError('')
    api<PluginPreview>(
      'plugins/preview',
      { project, action, id: item.id, scope, revision: item.revision },
      'POST',
      abort.signal,
    )
      .then((data) => {
        if (!abort.signal.aborted) setPreview(data)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(errorMessage(e))
      })
    return () => abort.abort()
  }, [project, item, action, scope, retry])

  async function apply() {
    if (!preview || busy || (preview.command && !approved)) return
    setBusy(true)
    try {
      const result = await api<PluginApplyResult>('plugins/apply', { project, token: preview.token })
      if (!result.applied) {
        setApproved(false)
        setPreview(result.preview)
        body.current?.scrollTo(0, 0)
      } else
        onComplete(
          result.unchanged
            ? action === 'update'
              ? item.name + ' 已是最新版本'
              : '插件已处于目标状态'
            : item.name + ' 已' + verbs[action] + '，下轮对话生效。',
        )
    } catch (e) {
      setError(errorMessage(e))
      setPreview(undefined)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="ext-scroll ext-detail" ref={body}>
        {preview?.command && (
          <div className="ext-warnings plugin-confirm" role="alert">
            <b>
              <TriangleAlert size={16} />
              此来源需要运行本机命令
            </b>
            <p>该命令可能在后续会话再次运行。请核对完整命令，确认信任后再继续。</p>
            <pre>{preview.command}</pre>
            <label>
              <input
                type="checkbox"
                checked={approved}
                disabled={busy}
                onChange={(e) => setApproved(e.target.checked)}
              />
              已核对命令并信任该来源
            </label>
          </div>
        )}
        {item.readonly ? (
          <p>此插件由 Claude Code、组织或技能目录提供，请在来源处管理。</p>
        ) : (
          <>
            {!preview?.command && (
              <div className="ext-control" inert={busy}>
                {item.scope ? (
                  <>
                    操作
                    <Choice<PluginAction>
                      label="操作"
                      options={
                        {
                          [item.enabled ? 'disable' : 'enable']: item.enabled ? '停用' : '启用',
                          update: '更新',
                          uninstall: '卸载',
                        } as Record<PluginAction, string>
                      }
                      value={action}
                      onChange={(v) => {
                        if (v !== action) {
                          setPreview(undefined)
                          setAction(v)
                        }
                      }}
                    />
                  </>
                ) : (
                  <>
                    安装范围
                    <Choice
                      label="安装范围"
                      options={installScopes}
                      value={scope}
                      onChange={(v) => {
                        if (v !== scope) {
                          setPreview(undefined)
                          setScope(v)
                        }
                      }}
                    />
                  </>
                )}
              </div>
            )}
            <p className="ext-note">
              {actionDescriptions[action]}
              {scope === 'project' && ' 团队配置可能随 Git 提交。'}
            </p>
            {preview?.command && <p>作用范围为{scopeLabels[scope]}。</p>}
          </>
        )}
        {item.description && <p>{item.description}</p>}
        <Facts
          data={{
            标识: item.id,
            来源: pluginSource(item.source),
            版本: item.version || '未声明',
            范围: item.scope ? scopeLabels[item.scope] : null,
            'MCP 服务': item.mcpServers.join('、'),
            ...Object.fromEntries((preview?.inventory || []).map((i) => [i.label, i.names])),
          }}
        />
        {!!item.issues && <p>插件有 {item.issues} 项加载错误，请在 Claude Code 的 /plugin 中检查。</p>}
      </div>
      {!item.readonly && (
        <footer className="plugin-footer">
          {error ? (
            <>
              <small role="alert">{error}</small>
              <button className="secondary" onClick={() => setRetry((v) => v + 1)}>
                重试
              </button>
            </>
          ) : (
            <>
              <small>
                {busy
                  ? '正在' + verbs[action] + '…'
                  : !preview
                    ? '正在核对插件…'
                    : preview.command
                      ? '仅授权上方命令'
                      : scopeLabels[scope]}
              </small>
              <button
                className={action === 'uninstall' ? 'primary ext-danger' : 'primary'}
                disabled={busy || !preview || (!!preview.command && !approved)}
                onClick={apply}
              >
                {preview?.command ? '允许运行并' + verbs[action] : '确认' + verbs[action]}
              </button>
            </>
          )}
        </footer>
      )}
    </>
  )
}
