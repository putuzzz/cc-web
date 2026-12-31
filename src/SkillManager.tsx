import { useEffect, useState } from 'react'
import {
  ArrowDownToLine,
  ChevronRight,
  Command,
  FileText,
  PanelsTopLeft,
  Blocks,
  WandSparkles,
  FolderOpen,
  Package,
  Plus,
  Puzzle,
  Shapes,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import type {
  InstalledSkill,
  SkillDetail,
  SkillList,
  SkillPreview,
  SkillScope,
  SkillSearch,
  SkillSourceInfo,
  SkillVisibility,
} from '../shared/skills'
import { api, Icon, interactiveCommands, shortcuts, Waiting } from './ui'
import {
  Choice,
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

const visibility: Record<SkillVisibility, string> = {
  on: '允许自动使用',
  'user-invocable-only': '仅手动调用',
  'name-only': '仅公开名称',
  off: '已停用',
}
const scopeNames: Record<SkillScope, string> = { project: '当前项目 · 可共享', global: '个人 · 所有项目' }
const labels = ['我的技能', '发现技能', '命令']
function SkillFiles({ detail }: { detail: SkillDetail }) {
  return (
    <div className="ext-doc">
      <Warnings items={detail.warnings} />
      <details open>
        <summary>
          <FileText size={15} />
          {detail.name} / SKILL.md
        </summary>
        <pre>{detail.content}</pre>
      </details>
      <details open={detail.files.some((f) => f.diff)}>
        <summary>包含文件 · {detail.files.length}</summary>
        {detail.files.map((f) => (
          <div key={f.path} className="ext-file">
            <div>
              {f.path}
              <small>{f.size.toLocaleString()} B</small>
            </div>
            {f.diff &&
              (f.diff.startsWith('Index:') || f.diff.startsWith('===') || f.diff.startsWith('--- ') ? (
                <pre className="ext-diff">
                  {f.diff.split('\n').map((line, i) => (
                    <span key={i} data-op={line[0]}>
                      {line + '\n'}
                    </span>
                  ))}
                </pre>
              ) : (
                <details>
                  <summary>查看内容</summary>
                  <pre>{f.diff}</pre>
                </details>
              ))}
          </div>
        ))}
      </details>
    </div>
  )
}

export function SkillManager(props: ManagerProps) {
  const state = useInventory<SkillList>('skills', props)
  const { items, run, request, changed } = state
  const [tab, setTab] = useState(labels[0])
  const [local, filter] = useState('')
  const [online, setQuery] = useState('')
  const [results, setResults] = useState<SkillSearch>()
  const [importing, showImport] = useState(false)
  const [input, setInput] = useState('')
  const [source, setSource] = useState<SkillSourceInfo>()
  const [names, select] = useState<string[]>([])
  const [scope, setScope] = useState<SkillScope>('project')
  const [selected, inspect] = useState<{ skill: InstalledSkill; detail: SkillDetail }>()
  const [preview, review] = useState<SkillPreview>()
  const [removing, remove] = useState(false)
  const [subquery, searchSource] = useState('')
  const skill = selected?.skill
  const title = removing
    ? '卸载技能'
    : preview
      ? selected
        ? '检查更新'
        : '确认安装'
      : source
        ? '选择技能'
        : importing
          ? '导入技能'
          : skill?.name
  const skills = items?.skills ?? []
  const commands = props.caps?.commands ?? []
  const callable = (name: string) => commands.some((c) => c.name === name)
  const shadowed = (skill: InstalledSkill) =>
    skill.scope === 'project' && skills.some((s) => s.scope === 'global' && s.name === skill.name)
  const active = (s: InstalledSkill) =>
    !shadowed(s) && s.visibility !== 'off' && callable(s.name) && !shortcuts.some((c) => c.name === s.name)
  const term = local.trim().replace(/^\//, '').toLowerCase()
  const exact = [...commands, ...shortcuts, ...skills].some((c) => c.name.toLowerCase() === term)
  const matches = (name: string, ...args: (string | undefined)[]) =>
    exact ? name.toLowerCase() === term : [name, ...args].join(' ').toLowerCase().includes(term)
  const installed = skills.filter((s) => matches(s.name, s.description, s.source))
  const other = commands.filter(
    (c) =>
      !skills.some((s) => s.name === c.name) &&
      !c.builtin &&
      !shortcuts.some((x) => x.name === c.name) &&
      matches(c.name, c.description),
  )
  const builtin = [
    ...commands.filter((c) => c.builtin || shortcuts.some((x) => x.name === c.name)),
    ...shortcuts.filter((c) => !callable(c.name)).map((c) => ({ ...c, argumentHint: '' })),
  ].filter((c) => matches(c.name, c.description, c.argumentHint))
  const more = local.trim() && tab === labels[0]
  const categories = {
    常用命令: [] as typeof builtin,
    本地操作: [] as typeof builtin,
    '需在 CLI 中使用': [] as typeof builtin,
  }
  for (const item of builtin) {
    const { name } = item
    const category = Object.hasOwn(interactiveCommands, name)
      ? '需在 CLI 中使用'
      : shortcuts.some((c) => c.name === name) && !['context', 'cost', 'compact'].includes(name)
        ? '本地操作'
        : '常用命令'
    categories[category].push(item)
  }

  function release(id?: string) {
    if (id) void request('discard', { id }).catch(() => {})
  }
  useEffect(() => () => release(source?.id), [source?.id])
  useEffect(() => () => release(preview?.id), [preview?.id])
  function back() {
    if (removing) remove(false)
    else if (preview) review(undefined)
    else if (source) setSource(undefined)
    else if (selected) inspect(undefined)
    else showImport(false)
  }
  function home() {
    remove(false)
    inspect(undefined)
    review(undefined)
    setSource(undefined)
    showImport(false)
    setTab(labels[0])
    filter('')
    setInput('')
  }
  function search(q: string) {
    if (!q.trim()) return
    setQuery(q)
    setResults(undefined)
    void run('正在搜索 skills.sh…', async () =>
      setResults(await request<SkillSearch>('search', { query: q.trim() })),
    )
  }
  function resolve(value: string, preferred?: string) {
    void run('正在读取技能列表…', async () => {
      const data = await request<SkillSourceInfo>('source', { source: value.trim() })
      const choice =
        data.skills.find((s) => s.name === preferred) ?? (data.skills.length === 1 ? data.skills[0] : undefined)
      setSource(data)
      select(choice ? [choice.name] : [])
      searchSource('')
      setScope('project')
    })
  }
  function show(skill: InstalledSkill) {
    void run('正在读取技能…', async () =>
      inspect({
        skill,
        detail: await request<SkillDetail>('detail', { name: skill.name, scope: skill.scope }),
      }),
    )
  }
  function updateVisibility(skill: InstalledSkill, value: SkillVisibility) {
    if (skill.visibility === value) return
    void run('正在保存使用方式…', async () => {
      await request('visibility', { name: skill.name, scope: skill.scope, visibility: value })
      inspect((current) => current && { ...current, skill: { ...skill, visibility: value } })
      changed('已更新当前项目的使用方式')
    })
  }
  return (
    <ManagerModal
      manager={props}
      root="技能与命令"
      title={title}
      back={back}
      state={state}
      notice={items?.warning}
      action={
        <button
          className="ext-add"
          disabled={!!state.pending}
          onClick={() => {
            state.fail('')
            showImport(true)
          }}
        >
          <Plus size={15} />
          导入
        </button>
      }
    >
      <div className="ext-library" hidden={!!title}>
        <Navigation
          labels={labels}
          value={tab}
          change={(v) => {
            setTab(v)
            filter('')
            state.fail('')
          }}
        />
        {tab === labels[1] ? (
          <Filter
            key="online"
            label="在 skills.sh 搜索技能"
            value={online}
            change={(q) => {
              setQuery(q)
              setResults(undefined)
            }}
            submit={search}
          />
        ) : (
          <Filter
            key={tab}
            label={tab === labels[0] ? '搜索技能和命令…' : '搜索命令…'}
            value={local}
            change={filter}
          />
        )}
        <div className="ext-scroll" key={'results:' + tab + local}>
          {tab === labels[1] ? (
            !results ? (
              <Discover
                provider="skills.sh"
                search={search}
                samples={['code-review', 'react', 'testing', 'python']}
              >
                <Section label="Anthropic 技能集" />
                {(
                  [
                    ['frontend-design', '前端界面设计', PanelsTopLeft],
                    ['skill-creator', '创建和评估技能', WandSparkles],
                    ['mcp-builder', '构建 MCP 服务', Blocks],
                    ['pdf', '读取、合并与处理 PDF', FileText],
                  ] as const
                ).map(([id, label, Glyph]) => (
                  <button className="ext-item" key={id} onClick={() => resolve('anthropics/skills@' + id, id)}>
                    <Glyph />
                    <div>
                      <strong>{label}</strong>
                      <small>anthropics/skills · {id}</small>
                    </div>
                    <ChevronRight />
                  </button>
                ))}
                <button className="ext-feature" onClick={() => props.plugins('@discover')}>
                  <Puzzle />
                  <div>
                    <strong>浏览插件市场</strong>
                    <small>从已注册的市场安装技能、工具和智能体</small>
                  </div>
                  <ChevronRight />
                </button>
              </Discover>
            ) : !results.skills.length ? (
              <Empty>没有找到技能，试试其他关键词</Empty>
            ) : (
              <>
                <Section label="搜索结果" count={results.skills.length} />
                {results.skills.map((hit, i) => (
                  <button
                    data-result
                    className="ext-item"
                    key={hit.source + i}
                    onClick={() => resolve(hit.source, hit.name)}
                  >
                    <Package />
                    <div>
                      <strong>{hit.name}</strong>
                      <small>{hit.source}</small>
                    </div>
                    <small title="安装次数">
                      <ArrowDownToLine size={13} />
                      {hit.installs.toLocaleString()}
                    </small>
                    <ChevronRight />
                  </button>
                ))}
              </>
            )
          ) : (
            <>
              {tab === labels[0] && (
                <>
                  {!items && state.loading ? <Waiting text="正在读取技能…" /> : null}
                  {(['project', 'global'] as const).map((range) => {
                    const group = installed.filter((s) => s.scope === range)
                    return (
                      !!group.length && (
                        <section key={range}>
                          <Section
                            label={range === 'project' ? '当前项目 · ' + props.project.name : '个人技能'}
                            count={group.length}
                          />
                          {group.map((s) => {
                            const ready = active(s)
                            return (
                              <div className="ext-row" key={s.path}>
                                <button
                                  data-result
                                  className="ext-item"
                                  title={ready ? '插入 /' + s.name : '查看技能'}
                                  onClick={() => (ready ? props.insert(s.name) : show(s))}
                                >
                                  <Shapes />
                                  <div>
                                    <strong>{s.name}</strong>
                                    <small>{s.description || s.source || s.path}</small>
                                  </div>
                                  <small className="ext-tag" data-tone={ready ? 'ready' : ''}>
                                    {shadowed(s)
                                      ? '未生效'
                                      : s.modified
                                        ? '已修改'
                                        : s.visibility !== 'on'
                                          ? visibility[s.visibility]
                                          : ready
                                            ? '已启用'
                                            : props.refreshing
                                              ? '同步中'
                                              : '查看详情'}
                                  </small>
                                </button>
                                <Icon label={'管理 ' + s.name} onClick={() => show(s)}>
                                  <SlidersHorizontal />
                                </Icon>
                              </div>
                            )
                          })}
                        </section>
                      )
                    )
                  })}
                  {!!other.length && (
                    <>
                      <Section label="其他技能与命令" count={other.length} />
                      {other.map((c) => (
                        <div className="ext-row" key={c.name}>
                          <button data-result className="ext-item" onClick={() => props.insert(c.name)}>
                            <Command />
                            <div>
                              <strong>
                                /{c.name} {c.argumentHint}
                              </strong>
                              <small>{c.description}</small>
                            </div>
                          </button>
                          {c.name.includes(':') && (
                            <Icon
                              label={'查看插件 ' + c.name.split(':')[0]}
                              onClick={() => props.plugins(c.name.split(':')[0])}
                            >
                              <Puzzle />
                            </Icon>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  {!state.loading && !installed.length && !other.length && (!more || !builtin.length) && (
                    <Empty>
                      {local ? (
                        '没有匹配的技能或命令'
                      ) : (
                        <>
                          <Shapes />
                          <b>还没有可用技能</b>
                          <span>从技能目录发现更多，也可以导入自己的技能。</span>
                          <button className="secondary" onClick={() => setTab(labels[1])}>
                            发现技能
                          </button>
                        </>
                      )}
                    </Empty>
                  )}
                </>
              )}
              {(tab === labels[2] || more) &&
                Object.entries(categories).map(
                  ([section, rows]) =>
                    !!rows.length && (
                      <section key={section}>
                        <Section label={section} count={rows.length} />
                        {rows.map((c) => (
                          <button
                            className="ext-item"
                            data-result
                            key={c.name}
                            onClick={() => props.insert(c.name)}
                          >
                            <Command />
                            <div>
                              <strong>
                                /{c.name} {c.argumentHint}
                              </strong>
                              <small>{c.description}</small>
                            </div>
                          </button>
                        ))}
                      </section>
                    ),
                )}
              {tab === labels[2] && !builtin.length && <Empty>没有匹配的命令</Empty>}
            </>
          )}
        </div>
      </div>
      {preview ? (
        <>
          <div className="ext-scroll ext-detail">
            <Facts
              data={{
                来源: preview.source,
                版本: preview.revision,
                范围: scopeNames[preview.scope],
                目录: preview.target,
              }}
            />
            {preview.unchanged ? (
              <p className="ext-note">已是最新版本，文件没有变化。</p>
            ) : (
              <p className="ext-note">请核对说明、脚本与文件变更。安装后 Claude Code 可使用这些技能。</p>
            )}
            {preview.skills.map((s) => (
              <SkillFiles detail={s} key={s.name} />
            ))}
          </div>
          <footer>
            <button className="secondary" onClick={back}>
              返回
            </button>
            {!preview.unchanged && (
              <button
                className="primary"
                onClick={() =>
                  void run('正在写入技能…', async () => {
                    await request('install', { id: preview.id })
                    home()
                    changed(selected ? '技能已更新' : '已安装 ' + preview.skills.length + ' 个技能')
                  })
                }
              >
                {selected ? '确认更新' : '安装 ' + preview.skills.length + ' 个技能'}
              </button>
            )}
          </footer>
        </>
      ) : selected && skill ? (
        <>
          <div className="ext-scroll ext-detail">
            <Facts
              data={{
                位置: skill.path,
                来源: skill.source || '本地目录',
                版本: skill.revision,
                范围: scopeNames[skill.scope],
              }}
            />
            {removing ? (
              <Warnings
                items={[
                  '将移除 ' +
                    skill.name +
                    ' 的安装文件。' +
                    (skill.scope === 'global' ? '所有项目都会受到影响。' : '仅影响当前项目。'),
                ]}
              />
            ) : (
              <>
                <div className="ext-control">
                  当前项目使用方式
                  {skill.readOnly || shadowed(skill) ? (
                    <small>{visibility[skill.visibility]}</small>
                  ) : (
                    <Choice
                      label="使用方式"
                      value={skill.visibility}
                      options={visibility}
                      onChange={(v) => updateVisibility(skill, v)}
                    />
                  )}
                </div>
                <Warnings
                  items={
                    skill.readOnly
                      ? [skill.readOnly]
                      : skill.modified
                        ? ['文件有本地修改，为避免覆盖，请先核对改动。']
                        : !skill.managed
                          ? ['该技能由外部安装。可调整使用方式，文件请在原位置管理。']
                          : []
                  }
                />
                <SkillFiles detail={selected.detail} />
              </>
            )}
          </div>
          <footer>
            {removing ? (
              <>
                <button className="secondary" onClick={back}>
                  取消
                </button>
                <button
                  className="primary ext-danger"
                  onClick={() =>
                    void run('正在卸载…', async () => {
                      await request('remove', { scope: skill.scope, name: skill.name })
                      home()
                      changed('已卸载 ' + skill.name)
                    })
                  }
                >
                  确认卸载
                </button>
              </>
            ) : (
              <>
                {!skill.readOnly && skill.managed && !skill.modified && (
                  <>
                    <button className="ext-remove" onClick={() => remove(true)}>
                      <Trash2 size={14} />
                      卸载
                    </button>
                    <button
                      className="secondary"
                      onClick={() =>
                        void run('正在比较版本…', async () =>
                          review(
                            await request<SkillPreview>('check', { scope: skill.scope, name: skill.name }),
                          ),
                        )
                      }
                    >
                      检查更新
                    </button>
                  </>
                )}
                {active(skill) && (
                  <button className="primary" onClick={() => props.insert(skill.name)}>
                    使用技能
                  </button>
                )}
              </>
            )}
          </footer>
        </>
      ) : source ? (
        <>
          <div className="ext-scroll ext-detail">
            <Facts data={{ 来源: source.source, 版本: source.revision }} />
            <div className="ext-control">
              安装到
              <Choice label="安装到" options={scopeNames} value={scope} onChange={setScope} />
            </div>
            {source.skills.length > 6 && (
              <input
                className="field"
                placeholder="筛选仓库中的技能"
                value={subquery}
                onChange={(e) => searchSource(e.target.value)}
              />
            )}
            <Section label="选择要安装的技能" count={source.skills.length} />
            {source.skills
              .filter((s) => s.name.toLowerCase().includes(subquery.trim().toLowerCase()))
              .map((s) => (
                <label key={s.path} className="ext-item">
                  <input
                    type="checkbox"
                    checked={names.includes(s.name)}
                    onChange={(e) =>
                      select(e.target.checked ? [...names, s.name] : names.filter((v) => v !== s.name))
                    }
                  />
                  <div>
                    <strong>{s.name}</strong>
                    {s.path !== s.name && <small>{s.path}</small>}
                    <small>{s.description}</small>
                  </div>
                </label>
              ))}
          </div>
          <footer>
            <small>已选 {names.length} 项</small>
            <button
              className="primary"
              disabled={!names.length}
              onClick={() =>
                void run('正在准备预览…', async () =>
                  review(await request<SkillPreview>('preview', { id: source.id, names, scope })),
                )
              }
            >
              预览安装
            </button>
          </footer>
        </>
      ) : (
        importing && (
          <form
            className="ext-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (input.trim()) resolve(input)
            }}
          >
            <div className="ext-scroll ext-detail">
              <label className="ext-field">
                Git 仓库或本机目录
                <input
                  className="field"
                  autoFocus
                  placeholder="例如 anthropics/skills"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
              <p className="ext-note">
                支持 Git 地址、GitHub 仓库名和本机目录路径。读取后可以选择单个或多个技能。
              </p>
              {props.nativePicker && (
                <button
                  className="secondary"
                  type="button"
                  onClick={() =>
                    void run('请选择技能目录…', async () => {
                      const result = await api<{ path?: string }>('project', { pick: true, purpose: 'skill' })
                      if (result.path) setInput(result.path)
                    })
                  }
                >
                  <FolderOpen size={15} />
                  选择目录
                </button>
              )}
            </div>
            <footer>
              <button type="submit" className="primary" disabled={!input.trim()}>
                读取技能
              </button>
            </footer>
          </form>
        )
      )}
    </ManagerModal>
  )
}
