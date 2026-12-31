import { useRef, useState, type ReactNode } from 'react'
import { Select, Switch, Tabs } from 'radix-ui'
import {
  Check,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  LockKeyhole,
  Keyboard,
  MessageSquareText,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import type { Capabilities, ClaudePreferences, Mode } from '../shared/claude'
import type { NativeKey, NativeValues } from '../shared/nativeSettings'
import { chatKeys, executionKeys, useNativeSettings, type NativeEditorProps } from './useNativeSettings'
import type { Project } from '../shared/workspace'
import { modes, modifier, type Preferences, Waiting } from './ui'
import { ScopeButtons } from './ScopeButtons'
import './workbenchSettings.css'

type Props = NativeEditorProps & {
  project: Project
  caps?: Capabilities
  storageWarning: boolean
  toast: (message: string) => void
  modelName: string
  rateCount: number
  manageModels: () => void
  managePricing: () => void
  shortcuts: () => void
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        {label}
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}

function Choice({
  label,
  value,
  options,
  disabled,
  onChange,
  hint,
}: {
  label: string
  value?: string
  options: Record<string, string>
  disabled?: boolean
  onChange: (value: string) => void
  hint?: string
}) {
  // Radix reserves the empty string for placeholders. Prefix every key so
  // server-supplied names can't collide with the inheritance option.
  return (
    <Row label={label} hint={hint}>
      <Select.Root disabled={disabled} value={'@' + (value ?? '')} onValueChange={(v) => onChange(v.slice(1))}>
        <Select.Trigger aria-label={label} className="setting-choice">
          <Select.Value />
          <Select.Icon asChild>
            <ChevronDown size={14} />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className="setting-options"
            position="popper"
            align="end"
            collisionPadding={10}
            sideOffset={4}
          >
            <Select.Viewport>
              {Object.entries(options).map(([id, name]) => (
                <Select.Item key={id} value={'@' + id} className="setting-option">
                  <Select.ItemText>{name}</Select.ItemText>
                  <Select.ItemIndicator>
                    <Check size={15} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </Row>
  )
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string
  hint?: string
  checked?: boolean
  disabled?: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <Row label={label} hint={hint}>
      <Switch.Root
        disabled={disabled}
        className="setting-switch"
        aria-label={label}
        checked={!!checked}
        onCheckedChange={onChange}
      >
        <Switch.Thumb />
      </Switch.Root>
    </Row>
  )
}

function Limit({
  label,
  hint,
  value,
  min,
  max,
  placeholder = '不限',
  disabled,
  decimal,
  onChange,
}: {
  label: string
  hint: string
  value?: number
  min: number
  max: number
  placeholder?: string
  disabled?: boolean
  decimal?: boolean
  onChange: (v: number | undefined) => void
}) {
  const original = useRef(value)
  const [draft, setDraft] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const range = min.toLocaleString() + ' – ' + max.toLocaleString()
  return (
    <Row label={label} hint={invalid ? '请输入 ' + range + (decimal ? ' 的金额' : ' 之间的整数') : hint}>
      <input
        className="setting-input"
        type="text"
        inputMode={decimal ? 'decimal' : 'numeric'}
        aria-label={label}
        aria-invalid={invalid}
        disabled={disabled}
        placeholder={disabled ? '已关闭' : placeholder}
        onFocus={() => {
          original.current = value
        }}
        value={disabled ? '' : (draft ?? value ?? '')}
        onChange={(e) => {
          const input = e.target.value
          setDraft(input)
          const n = Number(input)
          const valid = !input || ((decimal ? /^\d*\.?\d*$/ : /^\d+$/).test(input) && n >= min && n <= max)
          setInvalid(!valid)
          // An out-of-range edit must not leave a partially typed limit active.
          onChange(valid ? (input ? n : undefined) : original.current)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={() => {
          setDraft(undefined)
          setInvalid(false)
        }}
      />
    </Row>
  )
}

function General({
  prefs,
  change,
  toast,
  modelName,
  rateCount,
  manageModels,
  managePricing,
  shortcuts,
}: Props) {
  return (
    <>
      <Choice
        label="外观"
        value={prefs.theme}
        options={{ light: '浅色', dark: '深色', system: '跟随系统' }}
        onChange={(theme) => change({ theme: theme as Preferences['theme'] })}
      />
      <Row label="首页称呼">
        <input
          className="setting-input"
          aria-label="首页称呼"
          type="text"
          autoComplete="off"
          placeholder="可选"
          maxLength={12}
          value={prefs.greetingName ?? ''}
          onChange={(e) => change({ greetingName: e.target.value })}
        />
      </Row>
      <Choice
        label="发送消息"
        value={prefs.sendKey}
        options={{ enter: 'Enter', ctrlEnter: modifier + ' + Enter' }}
        onChange={(sendKey) => change({ sendKey: sendKey as Preferences['sendKey'] })}
      />
      <Choice
        label="进入计划模式"
        value={prefs.planShortcut}
        options={{ '': '不绑定快捷键', altP: 'Alt P', shiftTab: 'Shift Tab' }}
        onChange={(v) => change({ planShortcut: (v || undefined) as Preferences['planShortcut'] })}
      />
      {'Notification' in window && (
        <Toggle
          label="后台任务通知"
          hint="仅在需要审批、完成或失败时通知"
          checked={prefs.notify}
          onChange={async (enabled) => {
            if (!enabled) return change({ notify: false })
            try {
              if ((await Notification.requestPermission()) === 'granted') return change({ notify: true })
            } catch {
              /* The page title remains available. */
            }
            toast('系统通知不可用，仍会在页面标题中提示')
          }}
        />
      )}
      <Toggle
        label="显示耗时与用量"
        checked={prefs.showStats}
        onChange={(showStats) => change({ showStats })}
      />
      <hr />
      <Limit
        label="单次最大轮数"
        hint="仅工作台 · 每次发送允许的模型调用轮数"
        min={1}
        max={10000}
        value={prefs.claude?.maxTurns}
        onChange={(maxTurns) => change({ claude: { ...prefs.claude, maxTurns } })}
      />
      <Limit
        label="单次预算（美元）"
        hint="仅工作台 · 按 Claude Code 估算，实际费用可能超出"
        min={0.01}
        max={100000}
        decimal
        value={prefs.claude?.maxBudgetUsd}
        onChange={(maxBudgetUsd) => change({ claude: { ...prefs.claude, maxBudgetUsd } })}
      />
      <hr />
      <button className="setting-link" aria-label="模型管理" onClick={manageModels}>
        模型管理<span title={modelName}>{modelName}</span>
        <ChevronRight size={16} />
      </button>
      <button className="setting-link" aria-label="模型费率" onClick={managePricing}>
        模型费率<span>{rateCount ? rateCount + ' 条自定义' : '自动匹配'}</span>
        <ChevronRight size={16} />
      </button>
      <button className="setting-link" onClick={shortcuts}>
        键盘快捷键
        <Keyboard size={17} />
      </button>
    </>
  )
}

const languages = [
  '简体中文',
  '繁體中文',
  'English',
  '日本語',
  '한국어',
  'Français',
  'Deutsch',
  'Español',
  'Português',
]
const styleNames: Record<string, string> = {
  default: '标准',
  concise: '简洁',
  explanatory: '解释型',
  learning: '教学型',
}
const tools = {
  Bash: '运行命令',
  Edit: '编辑文件',
  Write: '写入文件',
  WebFetch: '读取网页',
  WebSearch: '网络搜索',
}
type Editor = ReturnType<typeof useNativeSettings>
const fieldNames: Record<NativeKey, string> = {
  language: '语言',
  outputStyle: '输出风格',
  instructions: '附加指令',
  autoMemoryEnabled: '自动记忆',
  autoCompactEnabled: '自动压缩',
  autoCompactWindow: '压缩窗口',
  includeGitInstructions: 'Git 操作指引',
  hideCommitAttribution: '提交署名',
  hidePrAttribution: 'PR 署名',
  mode: '权限模式',
  agent: '智能体',
  disallowedTools: '禁用工具',
}
const toolIds = Object.keys(tools) as NonNullable<ClaudePreferences['disallowedTools']>

function NativePanel({ editor, chat, caps }: { editor: Editor; chat: boolean; caps?: Capabilities }) {
  const { scope, draft, layer, data, update, locked } = editor
  if (editor.loading) return <Waiting text="正在读取 Claude Code 配置…" />
  if (!data || !layer || layer.error)
    return (
      <p role="alert" className="error">
        {layer?.error || editor.error || '无法读取原生配置'}
      </p>
    )
  const project = scope === 'project'
  const parent: NativeValues = project ? data.global.values : {}
  const local = data.local
  const hint = (key: NativeKey, description?: string) => {
    if (locked(key)) return '文件中已有自定义值，请在文件中编辑'
    if (local.values[key] !== undefined || local.protected.includes(key))
      return '此项目的 settings.local.json 优先'
    if (!project && (data.project.values[key] !== undefined || data.project.protected.includes(key)))
      return '当前项目已有单独设置'
    return description
  }
  function inherit(value?: string) {
    if (!project) return '使用默认'
    return value ? '继承 · ' + value : '继承全局'
  }
  const triState = (
    label: string,
    key: 'autoMemoryEnabled' | 'autoCompactEnabled' | 'includeGitInstructions',
    description: string,
  ) => (
    <Choice
      label={label}
      hint={hint(key, description)}
      disabled={locked(key)}
      value={draft[key]?.toString()}
      options={{
        '': inherit(parent[key] == null ? undefined : parent[key] ? '开启' : '关闭'),
        true: '开启',
        false: '关闭',
      }}
      onChange={(v) => update({ [key]: v ? v === 'true' : undefined })}
    />
  )
  const styles = caps?.outputStyles?.length
    ? caps.outputStyles
    : ['default', 'Concise', 'Explanatory', 'Learning']
  const names = (items: string[], selected?: string, labels?: Record<string, string>) =>
    Object.fromEntries(
      [...items, ...(selected ? [selected] : [])].map((s) => [s, labels?.[s.toLowerCase()] ?? s]),
    )
  const blocked = draft.disallowedTools ?? []
  const otherBlocked = [...(parent.disallowedTools ?? []), ...(local.values.disallowedTools ?? [])]
  const agents = caps?.agents.map((a) => a.name) ?? []
  const missing = draft.agent && caps && !agents.includes(draft.agent)
  const attribution = (label: string, key: 'hideCommitAttribution' | 'hidePrAttribution') => {
    const inherited = !!parent[key] && !draft[key] && !locked(key)
    return (
      <Toggle
        label={label}
        hint={hint(key, inherited ? '已在全局隐藏' : undefined)}
        checked={draft[key] || inherited}
        disabled={locked(key) || inherited}
        onChange={(v) => update({ [key]: v || undefined })}
      />
    )
  }
  return (
    <>
      {editor.hasLegacy && !editor.migrate && (
        <div className="native-notice">
          <span>
            {editor.legacyKeys.map((key) => fieldNames[key]).join('、')}
            仍沿用浏览器旧偏好。可先预览，保存后再切换。
          </span>
          <div>
            <button onClick={editor.importOld}>导入旧偏好</button>
            <button onClick={editor.skipOld}>采用原生配置</button>
          </div>
        </div>
      )}
      {data.local.error && <small>未能核对 settings.local.json，实际设置可能不同。</small>}
      {project && data.global.error && <small>未能读取全局设置，无法预览继承值。</small>}
      {project && editor.globalLegacy.length > 0 && <small>浏览器中仍有旧的全局偏好，可能覆盖项目设置。</small>}
      <fieldset className="native-fields" disabled={editor.saving || (editor.hasLegacy && !editor.migrate)}>
        {chat ? (
          <>
            <Choice
              label="回复语言"
              hint={hint('language')}
              value={draft.language}
              disabled={locked('language')}
              options={{ '': inherit(parent.language), ...names(languages, draft.language) }}
              onChange={(v) => update({ language: v || undefined })}
            />
            <Choice
              label="输出风格"
              hint={hint('outputStyle')}
              value={draft.outputStyle}
              disabled={locked('outputStyle')}
              options={{
                '': inherit(
                  parent.outputStyle && (styleNames[parent.outputStyle.toLowerCase()] ?? parent.outputStyle),
                ),
                ...names(styles, draft.outputStyle, styleNames),
              }}
              onChange={(v) => update({ outputStyle: v || undefined })}
            />
            <div className="setting-block">
              <div className="setting-title">
                <label htmlFor="native-instructions">附加指令</label>
                <span className="native-md" title={project ? 'CLAUDE.md' : data.globalDir + '/CLAUDE.md'}>
                  CLAUDE.md
                </span>
              </div>
              <textarea
                id="native-instructions"
                maxLength={4000}
                rows={3}
                value={draft.instructions ?? ''}
                disabled={locked('instructions')}
                onChange={(e) => update({ instructions: e.target.value.replaceAll('\0', '') || undefined })}
                placeholder={
                  project ? '例如，只运行本次改动涉及的测试。' : '例如，回复时先给结论，再简要说明原因。'
                }
              />
              <small>
                {layer.instructionsError || '仅编辑工作台段落。两级指令会一同发送给模型，请勿填写密钥。'}
              </small>
            </div>
            <hr />
            {triState('自动记忆', 'autoMemoryEnabled', '记住项目惯例和常用命令')}
            {triState('自动压缩', 'autoCompactEnabled', '上下文接近上限时总结较早的消息')}
            <Limit
              label="压缩窗口"
              placeholder={parent.autoCompactWindow ? '继承 ' + parent.autoCompactWindow : '自动'}
              hint={hint('autoCompactWindow', '最小 100,000 tokens，受模型窗口限制')!}
              value={draft.autoCompactWindow}
              min={100000}
              max={10000000}
              disabled={
                locked('autoCompactWindow') || (draft.autoCompactEnabled ?? parent.autoCompactEnabled) === false
              }
              onChange={(autoCompactWindow) => update({ autoCompactWindow })}
            />
          </>
        ) : (
          <>
            <Choice
              label="权限模式"
              value={draft.mode}
              disabled={locked('mode')}
              hint={hint('mode', draft.mode ? modes[draft.mode][1] : '用于新对话，输入框中可临时切换')}
              options={{
                '': inherit(parent.mode && modes[parent.mode][0]),
                ...Object.fromEntries(
                  Object.entries(modes)
                    .filter(([key]) => !project || key !== 'auto' || draft.mode === 'auto')
                    .map(([key, [label]]) => [key, label]),
                ),
              }}
              onChange={(v) => update({ mode: (v as Mode) || undefined })}
            />
            <Choice
              label="默认智能体"
              value={draft.agent}
              disabled={locked('agent')}
              hint={hint('agent', missing ? '当前项目中未找到此智能体' : undefined)}
              options={{ '': inherit(parent.agent), ...names(agents, draft.agent) }}
              onChange={(v) => update({ agent: v || undefined })}
            />
            <hr />
            <div className="setting-block">
              <div className="setting-title">禁用工具</div>
              <div role="group" aria-label="禁用工具" className="setting-tools">
                {toolIds.map((tool) => {
                  const checked = blocked.includes(tool)
                  const inherited = !checked && otherBlocked.includes(tool)
                  return (
                    <button
                      key={tool}
                      aria-label={tools[tool]}
                      title={inherited ? '其他配置已禁用 ' + tool : tool}
                      aria-pressed={checked || inherited}
                      disabled={locked('disallowedTools') || inherited}
                      onClick={() => {
                        const next = checked ? blocked.filter((t) => t !== tool) : [...blocked, tool]
                        update({ disallowedTools: next.length ? next : undefined })
                      }}
                    >
                      {inherited ? <LockKeyhole size={12} /> : checked && <Check size={12} />}
                      {tools[tool]}
                    </button>
                  )
                })}
              </div>
              <small>
                {locked('disallowedTools')
                  ? '文件中已有自定义规则，请在文件中编辑。'
                  : '各级禁用规则会叠加。只修改整项禁用，不影响已有的条件规则。'}
              </small>
            </div>
            <hr />
            {triState('Git 操作指引', 'includeGitInstructions', '在系统提示中加入提交和创建 PR 的指导')}
            {attribution('隐藏提交中的 Claude 署名', 'hideCommitAttribution')}
            {attribution('隐藏 PR 中的 Claude 署名', 'hidePrAttribution')}
          </>
        )}
      </fieldset>
    </>
  )
}

function NativeFooter({ editor, chat }: { editor: Editor; chat: boolean }) {
  const keys = chat ? chatKeys : executionKeys
  const { confirm, setConfirm, scope, dirty, saving, loading, saved, layer } = editor
  const hasValues = keys.some((key) => editor.draft[key] !== undefined && !editor.locked(key))
  const restore = () => {
    if (confirm === 'discard') editor.discard()
    else if (confirm === 'reload') editor.refresh()
    else editor.reset(keys)
  }
  const target = scope === 'project' ? '项目' : '全局'
  return (
    <>
      {layer && !layer.error && editor.error && (
        <div className="native-error" role="alert">
          {editor.error}
        </div>
      )}
      <div className="setting-foot native-foot">
        {confirm ? (
          <>
            <span>
              {confirm === 'reset'
                ? '清除本页的' + target + '设置？'
                : confirm === 'reload'
                  ? '放弃修改并重新读取？'
                  : '有未保存的修改，是否放弃？'}
            </span>
            <button onClick={() => setConfirm(null)}>取消</button>
            <button onClick={restore}>
              {confirm === 'reset' ? '确认清除' : confirm === 'reload' ? '重新读取' : '放弃修改'}
            </button>
          </>
        ) : (
          <>
            <span role="status">
              {saved
                ? '已保存 · 新会话生效'
                : editor.migrate
                  ? '保存后停用本级旧偏好'
                  : scope === 'project'
                    ? '项目文件可随 Git 提交'
                    : '命令行与工作台共用'}
            </span>
            {dirty ? (
              <button disabled={saving} onClick={editor.discard}>
                撤销
              </button>
            ) : (
              hasValues &&
              !loading &&
              (!editor.hasLegacy || editor.migrate) && (
                <button onClick={() => setConfirm('reset')}>恢复本页默认</button>
              )
            )}
            <button
              className="native-save"
              disabled={!dirty || loading || saving || !!layer?.error}
              onClick={editor.save}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        )}
      </div>
    </>
  )
}

export function WorkbenchSettings(props: Props) {
  const { project, caps, storageWarning } = props
  const [tab, setTab] = useState('general')
  const editor = useNativeSettings(project.id, props)
  const { scope, data } = editor
  const global = scope === 'global'
  const file = global ? (data?.globalDir ?? '~/.claude') + '/settings.json' : '.claude/settings.json'
  return (
    <Tabs.Root
      className="workbench-settings"
      value={tab}
      onValueChange={(v) => {
        if (v === 'general' && !editor.canLeave(() => setTab(v))) return
        editor.setConfirm(null)
        setTab(v)
      }}
    >
      <Tabs.List aria-label="设置分类" className="setting-tabs">
        <Tabs.Trigger value="general">
          <SlidersHorizontal />
          通用
        </Tabs.Trigger>
        <Tabs.Trigger value="chat">
          <MessageSquareText />
          对话与记忆
        </Tabs.Trigger>
        <Tabs.Trigger value="execution">
          <ShieldCheck />
          执行与权限
        </Tabs.Trigger>
      </Tabs.List>
      {tab !== 'general' && (
        <div className="native-scope">
          <ScopeButtons
            scope={scope}
            change={editor.switchScope}
            disabled={editor.saving}
            path={project.path}
          />
          <span title={global ? file : project.path + '/' + file}>
            {global ? (
              file
            ) : (
              <>
                <b>{project.name}</b> / {file}
              </>
            )}
          </span>
          <button
            className="native-refresh"
            aria-label="重新读取配置"
            title="重新读取配置"
            disabled={editor.saving || editor.loading}
            onClick={editor.refresh}
          >
            <RefreshCw />
          </button>
        </div>
      )}
      {storageWarning && <p className="error">浏览器存储不可用，工作台偏好仅本次有效。</p>}
      <Tabs.Content value="general" className="results">
        <General {...props} />
      </Tabs.Content>
      <Tabs.Content value="chat" className="results">
        <NativePanel editor={editor} chat caps={caps} />
      </Tabs.Content>
      <Tabs.Content value="execution" className="results setting-execution">
        <NativePanel editor={editor} chat={false} caps={caps} />
      </Tabs.Content>
      {tab === 'general' ? (
        <div className="setting-foot">
          <span>通用偏好自动保存在当前浏览器</span>
        </div>
      ) : (
        <NativeFooter editor={editor} chat={tab === 'chat'} />
      )}
    </Tabs.Root>
  )
}
