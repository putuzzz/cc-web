# 参与 cc-web 开发

cc-web 是 Claude Code 的本地图形界面。欢迎提交问题、改进文档、补充测试或修复代码。使用说明见[中文 README](README.zh-CN.md)。

## 本地开发

建议使用 Node.js 22.20 或更高版本、npm 和 Git。技能管理依赖 `skills`，Node.js 22.20 以下会跳过相关安装测试。运行完整测试建议使用 macOS 或 Linux，部分用例依赖 POSIX Shell、符号链接和文件权限。

在仓库根目录安装依赖，然后启动开发服务。

```sh
npm ci
npm run dev
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。开发模式关闭了热更新，改动前端后刷新页面，改动服务端后重启进程。要验证生产模式，先停止开发服务，再运行 `npm run build` 和 `npm start`。

**手动调试会使用真实的本机环境。** 体验完整对话前，先在终端确认 `claude --version` 能运行。打开项目可能加载钩子和 MCP 服务，发送任务可能产生模型费用，保存设置或切换分支可能修改真实文件。只打开可信目录。在 macOS 或 Linux 上，可用临时项目验证写入操作。

```sh
CLAUDE_WORKSPACE="$(mktemp -d)" npm run dev
```

这仅改变初始项目目录，仍会使用个人 Claude Code 配置和本机服务商数据。测试全局设置时建议使用独立的系统用户或隔离环境。

## 从哪里改起

- [src/](src/) 包含 React 界面。[Chat.tsx](src/Chat.tsx) 组合 assistant-ui 组件，[claudeRuntime.ts](src/claudeRuntime.ts) 处理会话和运行事件。
- [server/](server/) 包含本地 Express 服务。[index.ts](server/index.ts) 注册路由，[claude.ts](server/claude.ts) 对接 Claude Agent SDK。
- [shared/](shared/) 包含前后端共用的类型和逻辑。修改接口时同步检查请求校验、事件处理和页面展示。
- [tests/](tests/) 与 `server/*.test.ts` 放置回归用例。修改交互时可参照[界面回归清单](docs/workbench.md)。

## assistant-ui 集成

| 代码 | 分工 |
| --- | --- |
| [Chat.tsx](src/Chat.tsx) 和 [claudeRuntime.ts](src/claudeRuntime.ts) | 使用 `AssistantRuntimeProvider` 和 [`useExternalStoreRuntime`](https://www.assistant-ui.com/docs/runtimes/custom/external-store) 管理当前线程。消息列表、滚动、选区引用和运行状态使用原生组件。适配器将 CLI 事件转为消息并绑定真实会话和分叉点 |
| [Threads.tsx](src/Threads.tsx) | `ThreadListPrimitive`、`ThreadListItemPrimitive` 和 `ThreadListItemMorePrimitive` 负责会话交互、键盘导航和菜单，读写交给本地会话服务 |
| [Composer.tsx](src/Composer.tsx) 和 [attachments.ts](src/attachments.ts) | `ComposerPrimitive` 管理草稿、发送、取消、引用、听写和命令补全。组合附件适配器处理图片与源文件，补全结果来自本地 Claude 命令和工作区文件 |
| [Messages.tsx](src/Messages.tsx) | `MessagePrimitive.GroupedParts` 组织执行时间线。`@assistant-ui/react-markdown` 处理流式 Markdown。`ActionBarPrimitive`、`ActionBarMorePrimitive` 和 `BranchPickerPrimitive` 提供操作栏和分支导航 |
| [TurnSummary.tsx](src/TurnSummary.tsx) 和 [turnChanges.ts](server/turnChanges.ts) | CLI 上报的上下文和文件变更经由消息元数据绑定到对应回答，切换分支时同步切换明细 |
| [Claude 服务](server/claude.ts) | Claude Code 负责执行工具、权限校验和实际会话存储。前端只展示工具调用并转发审批决定。文件、Git 和 MCP 继续走本地服务 |

从 CLI 重新加载历史时，引用和文本附件保留在提示词正文中，图片仍可在编辑时移除。升级 assistant-ui 时应重点复测外部会话列表、分支同步和异步文件补全，其中补全使用当前版本标记为 `unstable` 的上下文接口。

## 验证改动

| 命令 | 用途 |
| --- | --- |
| `node --import tsx --test tests/greeting.test.ts` | 运行单个测试文件，按需替换路径 |
| `npm test` | 运行 Node.js 测试。部分用例会在临时目录创建 Git 仓库、写入配置并启动本地服务，无需模型密钥 |
| `npm run build` | 执行 TypeScript 类型检查，并用 Vite 重新生成 `dist/` |
| `npm run test:browser` | 先构建，再依次验证对话与交互、扩展管理、独立 Claude Code CLI 对配置的读取 |

浏览器测试使用 Playwright 的 `chrome` 通道，需要本机安装 Google Chrome，且 `claude` 可从 `PATH` 启动。脚本自行启动本地服务，在临时主目录和项目中调用真实 CLI，用本地模拟接口处理模型请求。无需提供个人 API 密钥。设置了 `EXT_SCREENSHOTS` 时，扩展测试还会将截图写入指定目录。

## 报告问题与提交 PR

- 报告问题时附上最小复现步骤、预期与实际表现、系统和浏览器版本。涉及 CLI 或服务端时附上 `claude --version` 和 `node --version`。
- 每个 PR 尽量聚焦一个问题，说明改动原因、验证结果和未覆盖的场景。修复缺陷时尽量附回归用例，界面改动建议展示桌面端和移动端的效果。
- 沿用现有 TypeScript 和 [Prettier 配置](.prettierrc.json)。可运行 `npx prettier --check src/Chat.tsx` 检查改过的文件，按需替换路径。
- 发布前检查暂存内容、日志和截图。移除密钥、Cookie、会话内容、私人路径和内部地址。使用示例数据复现，不要上传完整配置、`.env`、`~/.claude/` 或 `~/.claude-code-desk/`。
