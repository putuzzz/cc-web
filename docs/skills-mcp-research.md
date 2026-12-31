# cc-web 的技能与 MCP 管理选型

> 本文记录 2026-12-31 选型时的方案与取舍，部分内容是当时的建议。当前使用方法见[技能、MCP 与插件](configuration.md#技能mcp-与插件)。

**建议保留侧栏的「技能」和「MCP 服务」，在现有弹窗中加入管理和发现。** 独立技能用 Vercel 的 `skills`，MCP 用官方目录和 Claude Code 自带的管理命令，插件交给 Claude Code 插件市场。前端沿用现有 React、Radix 和 assistant-ui。这样，在网页安装的内容也能在同一个项目、同一份用户配置下的 Claude Code 里使用。

这次找到了两套开源 React 界面。它们都值得参考，但默认的存储和执行方式都与本项目有差异。判断能否直接接入，关键看用户关闭网页后，Claude Code 是否仍能发现、使用、禁用和移除刚装的内容。

## 1. 哪些能直接复用

| 项目 | 已核验的能力 | 接入建议 |
| --- | --- | --- |
| [assistant-ui MCP Config](https://www.assistant-ui.com/elements/mcp-config) 和 [react-mcp](https://www.assistant-ui.com/docs/tools/user-managed-mcp) | React 弹窗源码、连接器列表、URL 表单、OAuth、错误状态。由浏览器连接远程服务，默认使用 localStorage | **复用交互与可拆分的展示代码**。原语依赖其管理器，换存储也无法管理本机 stdio 进程。保留 Claude Code 的工具执行与授权流程 |
| [SkillHub Widget](https://github.com/BiglionX/SkillHub/tree/master/packages/widget) | 有搜索、商店、我的技能等 React 组件。[管理钩子](https://github.com/BiglionX/SkillHub/blob/master/packages/widget/src/hooks/useMySkills.ts)读写浏览器里的 `my_skills` | **仅参考**。本次查询公共 npm 时，`@skillhub/widget` 和 `@skillhub/search-sdk` 都返回 404。[仓库](https://github.com/BiglionX/SkillHub)标 Apache-2.0，[子包声明 MIT](https://github.com/BiglionX/SkillHub/blob/master/packages/widget/package.json)，搬用代码前要核对授权和工作区依赖 |
| [Vercel Labs skills](https://github.com/vercel-labs/skills/blob/main/docs/api.md) | Node ESM API，查 skills.sh、解析 Git 或本地目录、选择仓库中的单个技能、安装、列出、移除并维护锁文件 | **首选技能安装库**。后台按需加载，明确指定 Claude Code、目标范围和技能名。更新前展示差异，不能假定有对等的 Node 更新函数 |
| [Claude Code 插件市场与命令](https://code.claude.com/docs/en/plugins/cli-reference) | 已注册市场的可用与已安装插件、安装、启停、更新、卸载。插件可同时提供技能、MCP、钩子和智能体 | **优先复用本机 CLI**。两处弹窗共用插件详情和操作。用户只想装一个技能时，不能默认把整套插件一起装上 |
| [官方 MCP Registry](https://modelcontextprotocol.io/registry/about) 和 [接口规范](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/api/openapi.yaml) | 公开服务的版本、来源、远程地址、本地包及参数元数据。目录仍处于预览期 | **首选发现来源**。首版用项目已有的 fetch 和 Zod。缓存、限流、失败时保留手动添加。入库不代表经过安全审计 |
| [a1st MCP Registry Client](https://github.com/a1st-dev/aix/tree/main/packages/mcp-registry-client) | 提供 TypeScript 目录客户端 | 需要更多检索、分页和版本查询时再考虑。仍需自己实现配置确认和安装 |
| [add-mcp](https://github.com/neon-solutions/add-mcp#programmatic-api) | Node API 可查、写、移除多种客户端的 MCP 配置 | **暂缓**。其 [Claude Code 路径映射](https://github.com/neon-solutions/add-mcp/blob/main/src/agents.ts#L1274-L1283) 把项目目录写入 `.mcp.json`。这里的 local 对应 Claude Code 的项目共享范围 |
| [agent-install](https://github.com/millionco/agent-install) | 一个包同时操作多种客户端的技能和 MCP | 未来支持多客户端时再评估。[项目与全局映射](https://github.com/millionco/agent-install/blob/main/packages/agent-install/src/mcp/agents.ts#L99-L107) 同样缺少 Claude Code 的项目私有范围 |

**独立产品适合参考的细节**。可以借鉴 [CC Switch](https://github.com/farion1231/cc-switch) 的来源标注和备份体验，其[技能](https://github.com/farion1231/cc-switch/blob/main/src/lib/api/skills.ts)与 [MCP](https://github.com/farion1231/cc-switch/blob/main/src/lib/api/mcp.ts) 调用依赖 Tauri。[Skill Manager](https://github.com/congwa/skill-manager) 适合参考安装前全文预览。[CloudCLI](https://github.com/siteboon/claudecodeui) 是完整 Web 应用，采用 AGPL-3.0，复用代码前需评估许可义务。[MCP Inspector](https://github.com/modelcontextprotocol/inspector) 适合调试协议，日常管理只需展示工具、错误原因和重试入口。

### 版本与兼容性

调研环境使用 Node 22.23.2、Claude Code 2.1.352、Agent SDK 0.3.358、React 19.3.1、assistant-ui React 0.16.1 和 Core 0.3.48。下表为本次从公共 npm 核对的版本和发布时间，仅反映发布情况。

| 可用包 | 版本 · 发布日 | 许可证 | 对本项目的影响 |
| --- | --- | --- | --- |
| [skills](https://registry.npmjs.org/skills/1.13.1) | 1.13.1 · 12-29 | MIT | 要求 Node ≥ 22.20.0。[项目声明](../package.json)仍允许 22.13。建议兼容旧环境，低版本仅关闭安装功能并给出升级提示 |
| [@assistant-ui/react-mcp](https://registry.npmjs.org/@assistant-ui%2Freact-mcp/0.1.34) | 0.1.34 · 12-29 | MIT | React 与 Core 版本兼容。主要差异在于调用方和凭证存放位置 |
| [add-mcp](https://registry.npmjs.org/add-mcp/2.8.0) | 2.8.0 · 12-11 | Apache-2.0 | 当前只支持 Claude Code，额外的跨客户端抽象收益不大 |
| [@a1st/mcp-registry-client](https://registry.npmjs.org/@a1st%2Fmcp-registry-client/0.11.0) | 0.11.0 · 11-27 | MIT | 可选，先把目录查询隔离成一个小模块 |
| [agent-install](https://registry.npmjs.org/agent-install/0.0.8) | 0.0.8 · 06-24 | MIT | 先在临时项目验证写入、冲突和卸载，再考虑采用 |

以上开源库的许可证不覆盖用户安装的技能和服务。例如 [Anthropic 的技能仓库](https://github.com/anthropics/skills) 中有不同许可的内容。推荐链接到来源，展示各自的许可信息，避免未经核验就打包分发。

## 2. 用户应该看到什么

### 技能

保留现有一键插入命令的动作。默认打开「我的技能」，顶部可切换「发现」，旁边一个「导入」入口。常用命令与内置命令保留在原分组，输入框的 `/` 仍然直接唤起命令。

- **我的技能**按当前项目、个人、插件来源分组。每行显示名称、一句话用途、来源或停用状态。可调用时点名称插入命令，更多操作里查看文件、调整可见性、检查更新或移除。内置和组织托管项标注来源并限制操作。
- **发现**默认展示已注册插件市场或精选来源。明确切到在线搜索才查 skills.sh。粘贴 Git 地址或选择本机目录后，展示仓库内的技能，按需勾选。导入前预览说明、脚本、写入位置和同名冲突。
- **安装范围**明确写成「个人 · 所有项目」和「当前项目 · 可随仓库共享」。项目级技能会写入 `.claude/skills/<名称>/SKILL.md`。个人技能通常位于 `~/.claude/skills`，还需核对自定义配置目录。[技能位置与加载规则](https://code.claude.com/docs/en/skills)
- **启停与卸载分开**。对适用的技能显示「允许自动使用」「仅手动调用」「停用」，高级选项保留「仅公开名称」。底层分别对应 `on`、`user-invocable-only`、`off`、`name-only`。市场插件提供的技能由插件管理，禁用前列出受影响的其他能力。[Claude Code 可见性设置](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings)

### MCP 服务

默认打开「已配置」，相邻为「发现」，一个「添加」入口支持远程 HTTP、本地命令和粘贴 JSON。优先展示需要处理的服务，每行只放名称、范围、状态和一个相关操作，例如「登录」「重连」「查看 12 个工具」。展开后再显示来源、连接方式、脱敏错误、启停和移除。

| 界面文案 | Claude Code 范围 | 真实影响 |
| --- | --- | --- |
| **仅我 · 当前项目**（建议默认） | `local` | 个人配置 `~/.claude.json` 中当前项目的条目，无需修改仓库 |
| 团队 · 当前项目 | `project` | 写入项目根目录 `.mcp.json`，可能随 Git 提交，禁止写入明文密钥 |
| 仅我 · 所有项目 | `user` | 用户级配置，其他项目也可以使用 |

普通同名服务按 local、project、user 的顺序生效。要展示被遮盖的配置，移除时指定范围，移除后重新读取实际生效项。组织策略和插件提供的服务另外标出来源。[Claude Code 的配置范围](https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence)

桌面端沿用现有弹窗，详情在原位切换，返回保留搜索词和滚动位置。移动端用单列全高面板，主操作贴底，命令和文件差异可展开。两端都避免层层叠加弹窗，搜索已安装项默认只查本机。

## 3. 两次实际查询对安装流程的影响

| 本次公开查询 | 当时返回的结果 | 产品处理 |
| --- | --- | --- |
| [skills.sh 的 frontend-design](https://skills.sh/api/search?q=frontend-design) | 前三项分别来自 `anthropics/skills`、`vercel-labs/agent-eval` 和 `vercel-labs/open-agents`，名称都叫 `frontend-design` | 结果中始终显示仓库。进入详情后显示仓库子目录、版本或提交号，按来源和路径识别，不按名称去重 |
| [MCP 目录的 github-mcp-server](https://registry.modelcontextprotocol.io/v0.1/servers?version=latest&search=github-mcp-server&limit=3) | 第一项是 `com.thenextgennexus` 下的远程服务，第二项是 `io.github.crypto-ninja` 下的 PyPI 包，第三项 `io.github.github/github-mcp-server` 才指向 [GitHub 原仓库](https://github.com/github/github-mcp-server)，同时提供 HTTP 和 OCI | 显示完整发布者和来源。选中后可以在「连接远程服务」与「在本机运行容器」之间选择，分别预览目标地址和启动命令 |

以上是现场样本，排序可能变化。不能把首条、下载量或同名当成官方认证。程序侧优先调用 [searchSkills](https://github.com/vercel-labs/skills/blob/main/src/sources/search.ts)，避免把此次查询用的搜索网址当作长期接口。MCP 目录用 `version=latest`、名称搜索和游标分页，过滤废弃或删除项。公开查询只发送用户主动输入的搜索词，内网目录、私有仓库和内部服务地址走独立入口。

## 4. 如何接入现有代码

### 先把「已装」和「可用」分开

下表描述调研当时的实现。现在的入口见[技能管理](../src/SkillManager.tsx)、[MCP 管理](../src/McpManager.tsx)和[插件管理](../src/PluginManager.tsx)。

| 调研时的实现 | 当时的改进建议 |
| --- | --- |
| 技能弹窗从可用命令中筛选，点击插入 `/名称` | 维护独立的技能清单，合并本地文件、受管安装记录、插件和当前可调用命令。停用后仍能找到。保留旧命令，不能把所有斜杠命令都当成可卸载技能 |
| MCP 弹窗显示状态、刷新和命令指引。[服务端](../server/claudeMessages.ts)仅透出名称与状态 | 按允许字段补充范围、来源、工具名、版本及脱敏后的失败原因。配置保存后显示「已配置」，握手完成后再显示「已连接」。需要登录时给出授权入口 |
| 流式事件在服务列表为空时保留旧值 | 区分字段缺失、查询失败和确实为空。最后一项删除后清空旧行，查询失败则保留缓存并标记过期 |
| [能力发现](../server/claude.ts)会启动 SDK 会话，[缓存](../server/claude.ts)按项目保存 60 秒，[会话复用条件](../server/claudeSession.ts)没有覆盖所有技能和个人 MCP 配置 | 安装、移除或启停后让受影响项目的缓存与空闲会话失效。个人变更影响多个项目。运行中的对话不打断，结束后不复用旧配置。市场浏览不应触发 SDK 探测 |
| [已有同源与会话校验](../server/index.ts)和[工作区校验](../server/workspace.ts) | 继续通过同源 Node 接口访问本地配置。项目路径由后端解析，避免为浏览器直连远程 MCP 放宽生产环境的 `connect-src 'self'` |

### 三条安装路径

管理命令沿用[现有 CLI 定位逻辑](../server/claude.ts)和当前工作目录。应用可能只在用 SDK 内置的 CLI，不能假定系统路径下一定有同版本的 `claude`。启动时按实际可用版本确定操作能力。缺少必要命令时保留查看功能，提示具体需要的版本，例如通过标准输入添加 MCP 配置需要 2.1.327 或更高版本。[MCP 配置导入](https://code.claude.com/docs/en/mcp)

1. **独立技能**。后台用 `resolveSource` 列出候选，临时目录放在 Claude 不会扫描的位置。单独生成文件预览，覆盖 `SKILL.md`、脚本、钩子和同目录插件清单。确认后用相同来源快照调用 `installSkills`，结束或取消时释放 `SkillSource`。指定 `agents: ['claude-code']`、`scope: 'project' | 'global'`、`mode: 'copy'`、`duplicates: 'error'`、`symlinks: 'reject'` 和 `telemetry: false`。如团队依赖 YAML 策略，显式加载并校验。用 `listSkills` 区分本地改动和未跟踪文件，`removeSkills` 仅处理明确选中的受管项。检查更新可用锁定版本的 `skills check -p --json` 或 `-g`，更新前对比差异。[Node API](https://github.com/vercel-labs/skills/blob/main/docs/api.md) · [更新命令](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)
2. **插件提供的技能或 MCP**。从 `claude plugin marketplace list --json`、`claude plugin list --json --available` 读取已注册市场及插件。插件来源统一显示「由某插件提供」，操作落到同一份插件上。安装、禁用和卸载前展示连带影响。遇到要求执行安装命令的插件，展示 CLI 返回的 `shownCommand`。支持时只确认该条命令的摘要，不默认传 `--yes`，受限环境保留外部 CLI 指引。[插件命令及确认机制](https://code.claude.com/docs/en/plugins/cli-reference) · [插件结构](https://code.claude.com/docs/en/plugins-reference)
3. **独立 MCP**。对远程 HTTP 配置显示域名、授权方式和凭证名称。对本地包确认固定版本、运行环境、可执行文件、参数和访问目录。首版只为明确支持的格式生成配置，其余给出官方说明。后台用参数数组调用 `claude mcp add-json <name> - --scope <scope>`，通过标准输入传入 JSON。移除明确指定范围，OAuth 通过 `claude mcp login <name>` 引导。当前 CLI 的 `mcp list` 没有 `--json`，避免解析终端文案。登录或重连后从 SDK 重读结果。[Claude Code MCP](https://code.claude.com/docs/en/mcp)

**运行时生效**。本机 SDK 有 `reloadSkills()`、`reloadPlugins()`、`mcpServerStatus()`、`toggleMcpServer()` 和 `reconnectMcpServer()`。在仍存活且空闲的会话上调用，忙碌时显示「下轮生效」。支持的 stdio、HTTP、SSE 服务启停会记录在项目中。不要把动态替换服务集合的 `setMcpServers()` 当作持久化安装。[Agent SDK 接口](https://code.claude.com/docs/en/agent-sdk/typescript#query) · [启停语义](https://code.claude.com/docs/en/agent-sdk/typescript#togglemcpserver)

### 确认、凭证与恢复

- **先预览再写入**。Agent SDK 加载项目级 MCP 时可能直接启动服务，缺少交互式 CLI 的批准弹窗。因此必须先展示来源、版本、完整启动参数或远程目标、写入范围，再让用户确认。看详情时不启动该服务，预览技能文档时不执行其中的命令。[项目级 MCP 的加载行为](https://code.claude.com/docs/en/mcp#project-scope)
- **只应用看过的内容**。后端保存短期预览记录，绑定工作区、来源快照、目标范围和原配置版本。切项目、文件发生变化或预览过期都重新确认。禁止隐式覆盖手改文件，不允许路径越界。可恢复的失败只回退本次写入，不承诺撤销外部命令已经造成的影响。
- **拒绝空选择**。技能库的 `installSkills` 省略 `skills` 时默认安装整个来源。提交时必须明确传入勾选的非空名单。公开的 `SkillSource` 只暴露来源、技能元数据和释放方法，做全文预览需要额外暂存文件，固定 Git 提交并在安装前核对文件摘要。[API 类型定义](https://github.com/vercel-labs/skills/blob/main/src/api/types.ts)
- **密钥只显示是否就绪**。优先用 OAuth 或环境变量引用。避免把令牌写进仓库、浏览器存储、命令行参数、输出日志或错误详情。整份 JSON 导入先识别敏感字段，再展示脱敏差异。保留既有工具调用审批，安装授权不等于所有工具以后都可自动执行。

## 5. 推荐交付顺序

| 顺序 | 用户拿到的能力 | 关键验收 |
| --- | --- | --- |
| 1 · 本地管理 | 技能清单、可见性、从 Git 或目录导入，MCP 手动添加、登录、重连、启停和移除，插件来源联动 | 重启网页和 Claude Code 后状态一致。切项目不串配置。停用后能恢复。删除最后一个服务后列表清空 |
| 2 · 在线发现 | 接入已注册插件市场、skills.sh、官方 MCP 目录，支持同名辨别、多技能勾选、依赖预检和安装预览 | 目录离线仍可管理本地内容。只浏览不启动服务。取消不写入。多个来源同名时不会选错 |
| 3 · 更新与恢复 | 检查更新、预览差异、定位手改冲突、恢复可控的文件变更，按需加入团队目录 | 一次失败不破坏其他配置。活动对话继续运行。移动端、深色模式和键盘操作均可完成确认流程 |

**核验边界**。已核对项目源码、现有 SDK 类型、候选开源源码和发布元数据，在隔离配置目录检查了本机 CLI 的版本及帮助参数，并只读查询了两个公开目录。未安装候选依赖、技能或 MCP 服务，未修改个人配置。实际安装、第三方登录、重启后生效和回滚仍需在临时工作区做端到端验证。
