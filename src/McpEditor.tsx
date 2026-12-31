import { useState } from 'react'
import { KeyRound, Plus, X } from 'lucide-react'
import { mcpMask, type McpConfig, type McpEntry, type McpScope } from '../shared/mcp'
import { Choice, Facts, Navigation, Warnings } from './extensionUI'
import { Icon } from './ui'

export const ranges: Record<McpScope, string> = {
  local: '仅我 · 当前项目',
  project: '团队 · 当前项目',
  user: '仅我 · 所有项目',
}
export const connection = (config: McpConfig) => ('url' in config ? config.type.toUpperCase() : '本地命令')
export type Draft = { name: string; config: McpConfig; original?: McpEntry; source?: string; notes?: string[] }
const formats = ['远程服务', '本地命令', '粘贴 JSON']
const protocols = { http: 'HTTP', sse: 'SSE', ws: 'WebSocket' }
type KeyValue = [string, string]

function KeyValues({
  local,
  entries,
  set,
}: {
  local: boolean
  entries: KeyValue[]
  set: (v: KeyValue[]) => void
}) {
  const key = local ? '环境变量' : '请求头'
  function change(i: number, n: 0 | 1, value: string) {
    const next = [...entries]
    next[i] = n === 0 ? [value, entries[i][1]] : [entries[i][0], value]
    set(next)
  }
  return (
    <div className="ext-pairs">
      <div className="ext-control">
        {key}
        {!local && !entries.some(([k]) => k.toLowerCase() === 'authorization') && (
          <button
            className="ext-link"
            type="button"
            onClick={() => set([...entries, ['Authorization', 'Bearer ']])}
          >
            <KeyRound size={14} />
            API Key
          </button>
        )}
        <button className="ext-link" type="button" onClick={() => set([...entries, ['', '']])}>
          <Plus size={14} />
          添加{key}
        </button>
      </div>
      {entries.some(([, v]) => v === mcpMask) && (
        <p className="ext-note">
          {local ? '留空可保留已保存的值。' : '替换已有请求头时，请输入完整值（如 Bearer …）。留空可保留原值。'}
        </p>
      )}
      {entries.map(([k, v], i) => {
        const bearer = k.toLowerCase() === 'authorization' && v.startsWith('Bearer ')
        const ref = /^(Bearer |Basic )?\$\{\w+\}$/.test(v)
        return (
          <div className="ext-pair" key={i}>
            <input
              className="field"
              aria-label={key + '名称 ' + (i + 1)}
              value={k}
              placeholder={local ? 'TOKEN' : 'Authorization'}
              onChange={(e) => change(i, 0, e.target.value)}
            />
            <input
              className="field"
              type={ref ? 'text' : 'password'}
              autoComplete="new-password"
              aria-label={key + '值 ' + (i + 1)}
              value={v === mcpMask ? '' : bearer ? v.slice(7) : v}
              placeholder={
                v === mcpMask ? '留空保留原值' : bearer ? 'API Key · 自动加 Bearer' : '值或 ${TOKEN}'
              }
              onChange={(e) =>
                change(i, 1, bearer ? 'Bearer ' + e.target.value.replace(/^Bearer /i, '') : e.target.value)
              }
            />
            <Icon label={'删除' + key + ' ' + (i + 1)} onClick={() => set(entries.filter((_, j) => j !== i))}>
              <X />
            </Icon>
          </div>
        )
      })}
    </div>
  )
}

export function McpEditor({ draft, preview }: { draft: Draft; preview: (data: object) => void }) {
  const { config, original } = draft
  const remote = 'url' in config ? config : undefined
  const local = 'command' in config ? config : undefined
  const [tab, change] = useState(formats[local ? 1 : 0])
  const [scope, select] = useState<McpScope>(original?.scope ?? 'local')
  const [name, setName] = useState(draft.name)
  const [command, setCommand] = useState(local?.command ?? '')
  const [args, setArgs] = useState(local?.args?.join('\n') ?? '')
  const [env, setEnv] = useState<KeyValue[]>(Object.entries(local?.env ?? {}))
  const [url, setUrl] = useState(remote?.url ?? '')
  const [protocol, setProtocol] = useState<keyof typeof protocols>(remote?.type ?? 'http')
  const [headers, setHeaders] = useState<KeyValue[]>(Object.entries(remote?.headers ?? {}))
  const [client, setClient] = useState(remote?.oauth?.clientId ?? '')
  const [port, setPort] = useState(remote?.oauth?.callbackPort?.toString() ?? '')
  const [raw, setRaw] = useState('')
  const [error, fail] = useState('')
  const json = tab === formats[2],
    stdio = tab === formats[1]
  function submit() {
    fail('')
    const values = stdio ? env : headers
    const keys = values.map(([key]) => (stdio ? key.trim() : key.trim().toLowerCase()))
    if (!json && (!name.trim() || !/^(?!-)[\w-]{1,128}$/.test(name.trim())))
      return fail('名称请使用字母、数字、下划线或连字符，不能以连字符开头。')
    if (
      !json &&
      (new Set(keys).size !== keys.length || values.some(([k, v]) => !k.trim() || !v.trim() || v === 'Bearer '))
    )
      return fail('请填写完整且不重复的' + (stdio ? '环境变量。' : '请求头。'))
    const pairs = Object.fromEntries(values.map(([k, v]) => [k.trim(), v]))
    let data: unknown
    if (json) {
      try {
        data = JSON.parse(raw)
      } catch {
        return fail('JSON 格式有误，请检查引号、逗号和括号。')
      }
    } else if (stdio) {
      data = {
        type: 'stdio',
        command: command.trim(),
        args: args ? args.split('\n') : [],
        ...(values.length ? { env: pairs } : {}),
      }
    } else {
      data = {
        type: protocol,
        url: url.trim(),
        ...(values.length ? { headers: pairs } : {}),
        ...(client.trim()
          ? { oauth: { clientId: client.trim(), ...(port ? { callbackPort: Number(port) } : {}) } }
          : {}),
      }
    }
    preview({ scope, name: name.trim() || undefined, config: data, revision: original?.revision })
  }
  return (
    <form
      className="ext-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      autoComplete="off"
    >
      {!original && !draft.source && (
        <Navigation
          value={tab}
          labels={formats}
          change={(v) => {
            fail('')
            change(v)
          }}
        />
      )}
      <div className="ext-scroll ext-detail">
        {draft.source && <Facts data={{ 来源: draft.source }} />}
        <Warnings items={draft.notes || []} />
        <div className="ext-control">
          使用范围
          {original ? (
            <small>{ranges[scope]}</small>
          ) : (
            <Choice label="使用范围" options={ranges} value={scope} onChange={select} />
          )}
        </div>
        {scope === 'project' && (
          <Warnings items={['将写入仓库的 .mcp.json。请用 ${TOKEN} 引用环境变量，不要填入密钥。']} />
        )}
        <label className="ext-field">
          服务名称{json ? '（完整 mcpServers 配置可留空）' : ''}
          <input
            className="field"
            placeholder="例如 github"
            disabled={!!original}
            value={name}
            onChange={(e) => setName(e.target.value)}
            spellCheck={false}
          />
        </label>
        {json ? (
          <label className="ext-field">
            JSON 配置
            <textarea
              className="field"
              spellCheck={false}
              rows={7}
              required
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              placeholder={
                '{\n  "mcpServers": {\n    "demo": { "type": "http", "url": "https://example.com/mcp" }\n  }\n}'
              }
            />
          </label>
        ) : stdio ? (
          <>
            <label className="ext-field">
              启动命令
              <input
                className="field"
                required
                placeholder="可执行文件名或绝对路径，例如 npx"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
              />
            </label>
            <label className="ext-field">
              参数 · 每行一个
              <textarea
                className="field"
                rows={3}
                spellCheck={false}
                placeholder={'-y\npackage@1.0.0'}
                value={args}
                onChange={(e) => setArgs(e.target.value)}
              />
            </label>
            <KeyValues local entries={env} set={setEnv} />
            <p className="ext-note">
              本地服务会在你的电脑上运行。请检查每项参数，替换所需的目录路径或环境变量。
            </p>
          </>
        ) : (
          <>
            <div className="ext-control">
              连接方式
              <Choice label="连接方式" options={protocols} value={protocol} onChange={setProtocol} />
            </div>
            <label className="ext-field">
              服务地址
              <input
                className="field"
                inputMode="url"
                required
                placeholder="https://example.com/mcp"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                spellCheck={false}
              />
            </label>
            <KeyValues local={false} entries={headers} set={setHeaders} />
            <p className="ext-note">
              支持 OAuth 的服务可在添加后登录。也可以使用请求头或引用环境变量，例如{' '}
              <code>{'Bearer ${TOKEN}'}</code>。
            </p>
            <details open={!!remote?.oauth} className="ext-oauth">
              <summary>自定义 OAuth 客户端</summary>
              <label className="ext-field">
                Client ID
                <input className="field" value={client} onChange={(e) => setClient(e.target.value)} />
              </label>
              <label className="ext-field">
                回调端口（可选）
                <input
                  className="field"
                  type="number"
                  min={1}
                  max={65535}
                  disabled={!client.trim()}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
            </details>
          </>
        )}
      </div>
      {error && (
        <div role="alert" className="ext-notice warn">
          {error}
        </div>
      )}
      <footer>
        <button className="primary">预览配置</button>
      </footer>
    </form>
  )
}
