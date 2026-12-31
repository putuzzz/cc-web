import { useState } from 'react'
import { ChevronRight, ChevronUp, RefreshCw } from 'lucide-react'
import { name as appName, version as appVersion } from '../package.json'
import type { Capabilities } from '../shared/claude'
import type { Project, WorkspaceInfo } from '../shared/workspace'
import type { ModelControls } from './models'
import { CommandLine, Menu } from './ui'

function mcpSummary(caps?: Capabilities) {
  if (!caps) return '暂不可用'
  if (!caps.mcp.length) return '未配置'
  const enabled = caps.mcp.filter((m) => m.status !== 'disabled')
  if (!enabled.length) return '已全部停用'
  const connected = enabled.filter((m) => m.status === 'connected').length
  return connected + ' / ' + enabled.length + ' 已连接'
}

export function ClientStatus({
  info,
  project,
  caps,
  models,
  problem,
  loading,
  refresh,
  open,
}: {
  info: WorkspaceInfo
  project: Project
  caps?: Capabilities
  models: ModelControls
  problem: string
  loading: boolean
  refresh: () => Promise<unknown>
  open: (target: 'models' | 'mcp') => void
}) {
  const [refreshing, setRefreshing] = useState(false)
  const checking = refreshing || loading
  const cliVersion = info.version || caps?.version
  const client = 'Claude Code' + (cliVersion ? ' v' + cliVersion : '')
  const { active, unavailable } = models
  const login = !unavailable && !active.provider && info.loggedIn === false
  const ready = !!cliVersion && !problem && !unavailable && !login
  const state = problem
    ? '检查连接'
    : unavailable
      ? '请重新选择模型'
      : login
        ? '未登录'
        : ready
          ? 'CLI 就绪'
          : '检查连接'
  const label = checking && !ready ? '检查中…' : state
  const source = unavailable ? '不可用' : active.provider?.name || '本机配置'
  const model = unavailable ? '重新选择' : active.raw === 'default' ? '跟随默认' : active.raw
  const mcp = checking ? '检查中…' : problem ? '暂不可用' : mcpSummary(caps)

  async function check() {
    setRefreshing(true)
    try {
      await refresh()
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <Menu
      side="top"
      label="Claude Code 运行状态"
      className="client-status"
      button={
        <button
          className="client-info"
          title={label + ' · 查看运行状态'}
          aria-label={`${appName} v${appVersion}，${client}，${label}，查看运行状态`}
        >
          <span>
            {appName} <span className="client-version">v{appVersion}</span>
          </span>
          <small>
            <span className={'dot ' + (ready ? 'online' : '')} />
            <span>{ready ? client : label}</span>
          </small>
          <ChevronUp aria-hidden="true" />
        </button>
      }
    >
      {(close) => (
        <>
          <div className="status-heading">
            <strong className="trim" title={client}>
              {client}
            </strong>
            <span role="status">
              <span className={'dot ' + (ready ? 'online' : '')} />
              {checking ? '检查中…' : state}
            </span>
          </div>
          <div className="status-row">
            当前项目
            <span className="trim" title={project.path}>
              {project.name}
            </span>
          </div>
          <div className="status-row">
            模型来源
            <span title={source}>{source}</span>
          </div>
          <button
            className="status-row"
            onClick={() => {
              close()
              open('models')
            }}
          >
            {unavailable ? '当前模型' : '模型 ID'}
            <span title={model}>{model}</span>
            <ChevronRight />
          </button>
          <button
            className="status-row"
            onClick={() => {
              close()
              open('mcp')
            }}
          >
            MCP 服务
            <span>{mcp}</span>
            <ChevronRight />
          </button>
          {problem && (
            <p className="status-error" role="alert">
              {problem}
            </p>
          )}
          {login && !problem && (
            <div className="cli-guide">
              <p>在系统终端登录后刷新状态。</p>
              <CommandLine text="claude auth login" />
            </div>
          )}
          <div className="status-actions">
            <button onClick={check} disabled={checking}>
              <RefreshCw />
              {checking ? '刷新中…' : '刷新状态'}
            </button>
          </div>
        </>
      )}
    </Menu>
  )
}
