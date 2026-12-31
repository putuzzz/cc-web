# cc-web

[English](README.md) · **简体中文**

**在浏览器里使用本机的 Claude Code。** 打开项目，接着终端里的对话提问，在同一个页面审批命令、核对文件差异、查看用量。

[快速开始](#快速开始) · [移动端预览](#移动端预览) · [技能与 MCP](#技能与-mcp-服务) · [使用指南](docs/usage.md) · [模型与配置](docs/configuration.md) · [数据与权限](SECURITY.md) · [参与开发](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-dark.png">
  <img src="docs/images/desktop.png" alt="cc-web 桌面端首页，左侧按项目展示对话历史，中间是像素插画、问候语和任务输入框">
</picture>

[浅色首页](docs/images/desktop.png) · [深色首页](docs/images/desktop-dark.png) · [执行记录](docs/images/conversation.png) · [模型管理](docs/images/providers.png)

截图使用示例项目、对话和用量数据。cc-web 是独立的社区项目，与 Anthropic 无隶属关系。

## 移动端预览

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/compact.png">
    <img width="32%" src="docs/images/mobile-home.png" alt="移动端首页，像素插画、问候语和任务输入框">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/conversation-compact.png">
    <img width="32%" src="docs/images/mobile-conversation.png" alt="移动端对话，展开本轮修改的文件和增删行数">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-compact.png">
    <img width="32%" src="docs/images/mobile-approval.png" alt="移动端审批，确认写入前核对代码差异">
  </picture>
</p>

[移动端首页](docs/images/mobile-home.png) · [移动端对话](docs/images/mobile-conversation.png) · [移动端审批](docs/images/mobile-approval.png) · [对话侧栏](docs/images/history-mobile.png) · [模型管理](docs/images/providers-compact.png) · [用量明细](docs/images/usage-compact.png)

## 快速开始

### 1. 准备环境

- 安装 [Node.js](https://nodejs.org/) 和 npm。推荐 Node.js **22.20 或更高版本**，可使用在线搜索和安装技能等功能。基础功能最低要求 22.13。
- 按[官方安装指南](https://code.claude.com/docs/en/setup)安装 Claude Code CLI。推荐 **2.1.352 或更高版本**，以便读取实时上下文用量。查看和切换 Git 分支还需要 Git。

在准备启动 cc-web 的终端中检查版本。

```sh
node --version
npm --version
claude --version
```

根据你使用的模型服务，选择一种连接方式。

| 连接方式 | 准备工作 |
| --- | --- |
| 本机已有可用配置 | 沿用 Claude Code 的默认模型。可用 `claude auth status` 检查原生认证状态 |
| Anthropic API | 首次使用请按 [Agent SDK 快速入门](https://code.claude.com/docs/en/agent-sdk/quickstart)获取 API 密钥。在同一终端设置 `ANTHROPIC_API_KEY` 后再启动服务。请勿把密钥写入源码 |
| 其他服务商或本地模型 | 先启动 cc-web，再在页面中配置兼容 Anthropic Messages 的服务地址和模型 ID。详见[模型管理](docs/configuration.md#模型管理) |

### 2. 安装并启动

使用 Git 克隆仓库并进入项目目录。

```sh
git clone https://github.com/putuzzz/cc-web.git
cd cc-web
```

也可以从 GitHub 的 **Code → Download ZIP** 下载并解压。进入包含 `package.json` 的项目根目录，运行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 **[http://127.0.0.1:5173](http://127.0.0.1:5173)**，保持终端运行。按 `Ctrl+C` 停止服务。下次直接运行 `npm start`，更新源码后重新安装依赖并构建。

> **仅供本机单人使用。** 打开项目可能加载该目录的钩子和 MCP 服务。Claude Code 可以按权限规则执行命令、改写文件。只打开可信目录，请勿向公网或局域网转发端口。移动端截图展示的是响应式布局，服务仅允许本机访问。

### 3. 选择项目，开始对话

1. 默认打开启动服务时所在的目录。可以直接试用 cc-web 源码目录，也可以点击「左上角项目名 → 打开其他项目」，输入可信目录的绝对路径，再点「打开项目」。macOS 还可使用「选择文件夹」。
2. 使用默认模型时直接提问。需要添加服务商时，进入「设置 → 模型管理 → 服务商」，填写连接信息与模型 ID，测试连接后选择「保存并使用」。
3. 保留默认权限，先发送一个只读任务。如果出现工具审批，核对命令、路径和操作范围后再决定是否允许。

在 cc-web 仓库里，可以试试这条消息。

> 请阅读 README.zh-CN.md 和 package.json，告诉我如何启动项目和运行测试。不要修改文件。

模型调用可能向所选服务商发送代码和上下文并产生费用。**切换模型默认会同步到当前项目的 `.claude/settings.local.json`。** 自定义服务商的密钥以明文保存在本机的 `~/.claude-code-desk/providers.json`，详见[存储位置与恢复方法](SECURITY.md)。

## 常用操作

| 想做什么 | 在哪里操作 |
| --- | --- |
| 继续之前的任务 | 侧栏按「当前项目」和「全部对话」分组。用 `⌘K` 或 `Ctrl+K` 搜索，打开已有会话继续提问 |
| 给出精确上下文 | 输入 `@` 引用文件，选中文本引用消息，拖入图片或代码，输入 `/` 查找命令 |
| 比较两种解法 | 编辑提问或重新生成回复，用箭头切换对话分支。各分支共享项目文件，切换对话不会回滚代码 |
| 核对工具执行结果 | 展开执行过程，查看审批和本轮文件变更。在 Git 面板查看工作区差异或切换分支 |
| 配置模型 | 用 `/model` 管理服务商和模型，在输入框调整推理强度、扩展思考和权限 |
| 管理技能和工具 | 用 `/skills` 安装或调用技能，`/mcp` 连接服务并查看可用工具，`/plugins` 管理插件。[查看操作步骤](#技能与-mcp-服务) |
| 查看费用 | 展开回复下方的用量，查看缓存命中率、本轮及当前分支累计费用。可[自定义费率](docs/configuration.md#费用估算)，实际金额以服务商账单为准 |

完整操作、快捷键和 CLI 专属命令见[使用指南](docs/usage.md)。

![cc-web 示例项目中，Claude Code 请求编辑文件，审批卡片展示修改前后的代码](docs/images/approval.png)

## 技能与 MCP 服务

**技能**可以把团队的代码审查清单等常用指令保存下来，供 Claude 反复使用。**MCP 服务**让 Claude 能调用外部工具，例如通过 Playwright 操作浏览器。

### 技能管理

点击侧栏「技能」，或在对话中单独发送 `/skills`。

1. **查找技能**。在「发现技能」中搜索 [skills.sh](https://skills.sh)，也可以点击「导入」，填写 Git 仓库地址或选择本地目录。
2. **预览并安装**。勾选一个或多个技能，核对来源、文件内容和安装位置。选择「当前项目」会写入 `.claude/skills/`，选择「个人」则可在自己的所有项目中使用。
3. **使用技能**。在「我的技能」中点击可用技能，将对应的斜杠命令插入输入框。点击旁边的管理按钮，可选择「允许自动使用」「仅手动调用」「仅公开名称」或「已停用」。即使安装的是个人技能，使用方式也只对当前项目生效。
4. **检查更新**。更新前可以预览文件差异。只有通过 cc-web 安装且未经本地修改的技能，才能在这里直接更新或卸载。

### MCP 服务管理

点击侧栏「MCP 服务」，或在对话中单独发送 `/mcp`。

1. **添加服务**。在「发现服务」中搜索 MCP 官方目录。手动配置时，点击「添加」并填写远程地址或本地启动命令（stdio）。也可以粘贴单个服务的 JSON，或用 `mcpServers` 一次导入最多 10 个服务。
2. **选择使用范围**。默认是「仅我 · 当前项目」。也可以选择「仅我 · 所有项目」，或选择「团队 · 当前项目」将配置写入项目的 `.mcp.json`。预览配置后再确认保存。
3. **检查连接**。在「已配置」中打开服务详情，查看连接状态和可用工具。根据服务类型和权限，可以登录授权、重新连接、启用或停用、编辑配置和移除服务。插件提供的服务请通过 `/plugins` 管理所属插件。

> 只安装可信的技能、连接可信的服务。保存 MCP 配置后，Claude Code 可能下载并运行本地程序。团队共享的 `.mcp.json` 请用 `${TOKEN}` 等方式引用环境变量，避免把密钥提交到 Git。

<details>
<summary>查看「发现技能」和「发现服务」截图</summary>

<p align="center">
  <img width="60%" src="docs/images/skills-discover.png" alt="发现技能页面，支持搜索、浏览推荐技能和导入仓库或本地目录">
  <img width="30%" src="docs/images/mcp-discover-mobile.png" alt="移动端发现服务页面，展示 MCP 官方目录搜索和常用服务">
</p>

</details>

安装记录、CLI 版本要求和配置生效方式见[技能、MCP 与插件](docs/configuration.md#技能mcp-与插件)。

## 启动选项

以下选项均可省略。请通过终端环境变量传入，服务端不会自动从 `.env` 加载这些启动选项。

| 变量 | 默认值与用途 |
| --- | --- |
| `CLAUDE_WORKSPACE` | 默认是启动目录。指定已存在的项目路径，只改变初始项目，不限制 Claude Code 的文件访问范围 |
| `CLAUDE_CODE_PATH` | 默认从系统路径查找 `claude`。找不到时指定可执行文件的绝对路径 |
| `PORT` | 默认 `5173`。端口占用时可改为其他空闲端口 |
| `CLAUDE_CONFIG_DIR` | 可覆盖 Claude Code 配置目录。不会移动 cc-web 的服务商文件和备份 |

例如，在 macOS 或 Linux 上从 cc-web 根目录启动，直接打开另一个项目。请替换示例路径。

```sh
CLAUDE_WORKSPACE="/absolute/path/to/project" PORT=5180 npm start
```

在 PowerShell 中可先运行 `$env:PORT = "5180"`，再运行 `npm start`。修改端口后访问 [http://127.0.0.1:5180](http://127.0.0.1:5180)。

## 常见问题

**能直接打开 `dist/index.html` 或部署到 GitHub Pages 吗？**

需要运行本地 Node.js 服务。浏览器通过它读取项目和会话、调用 CLI、处理审批。单独托管静态文件无法提供这些能力。

**页面能打开，但模型没有响应怎么办？**

点击侧栏左下角的 cc-web 版本号，在弹窗中查看 Claude Code 版本和连接状态，点击「刷新状态」。在同一终端运行 `claude --version`，使用原生认证时再检查 `claude auth status`。自定义服务商要单独测试连接，核对地址、密钥和模型 ID。仅提供 OpenAI Chat Completions 接口的地址无法直接使用。

**重启后提示本地连接已失效，或页面仍显示旧版？**

刷新页面以获取新连接。生产模式读取 `dist/`，修改源码后先运行 `npm run build` 再重启。开发时可直接使用 `npm run dev`。

## 开发与许可

前端使用 React、TypeScript 和 [assistant-ui](https://github.com/assistant-ui/assistant-ui)，本地 Express 服务通过 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript) 对接 Claude Code。参见[代码结构、开发和测试](CONTRIBUTING.md)及[界面回归清单](docs/workbench.md)。

cc-web 自有代码采用 [MIT 许可证](LICENSE)，署名 **cc-web contributors**。Claude Code 和 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview#license-and-terms) 遵循各自的使用条款。服务商图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，保留[原许可声明](public/providers/LICENSE.txt)。
