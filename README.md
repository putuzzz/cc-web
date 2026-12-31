# cc-web

**English** · [简体中文](README.zh-CN.md)

**Use Claude Code in your browser.** Pick up a session you started in the terminal, approve tool calls, review code changes, and track usage from one place.

[Quick start](#quick-start) · [Mobile preview](#mobile-preview) · [Common tasks](#common-tasks) · [Skills & MCP](#skills-and-mcp-servers) · [Startup options](#startup-options) · [Troubleshooting](#troubleshooting) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-dark.png">
  <img src="docs/images/desktop.png" alt="The cc-web desktop home screen with conversations grouped by project, a pixel art landscape, and the message composer">
</picture>

[Light theme](docs/images/desktop.png) · [Dark theme](docs/images/desktop-dark.png) · [Tool activity](docs/images/conversation.png) · [Model settings](docs/images/providers.png)

cc-web is an independent community project unaffiliated with Anthropic. The interface and detailed guides are currently in Simplified Chinese. Screenshots use sample projects, conversations, and usage data.

## Mobile preview

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/compact.png">
    <img width="32%" src="docs/images/mobile-home.png" alt="Mobile home screen with a greeting and message composer">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/conversation-compact.png">
    <img width="32%" src="docs/images/mobile-conversation.png" alt="Mobile conversation showing changed files and line counts">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-compact.png">
    <img width="32%" src="docs/images/mobile-approval.png" alt="Mobile approval prompt showing a proposed code change">
  </picture>
</p>

[Home](docs/images/mobile-home.png) · [Conversation](docs/images/mobile-conversation.png) · [Approval](docs/images/mobile-approval.png) · [Sidebar](docs/images/history-mobile.png) · [Models](docs/images/providers-compact.png) · [Usage](docs/images/usage-compact.png)

## Quick start

### 1. Check your environment

- Install [Node.js](https://nodejs.org/) and npm. We recommend **Node.js 22.20 or later** for online skill search and installation. Core features require at least 22.13.
- Install the Claude Code CLI using the [official setup guide](https://code.claude.com/docs/en/setup). We recommend **2.1.352 or later** for live context usage. Install Git if you want to inspect or switch branches.

Check the versions in the terminal where you'll start cc-web.

```sh
node --version
npm --version
claude --version
```

Choose one way to connect to a model.

| Connection | What to do |
| --- | --- |
| Existing Claude Code setup | Keep your default model. Run `claude auth status` to check the CLI's authentication status. |
| Anthropic API | Follow the [Agent SDK quickstart](https://code.claude.com/docs/en/agent-sdk/quickstart) to get a key. Set `ANTHROPIC_API_KEY` in the same terminal before starting cc-web. Keep the key out of source control. |
| Another provider or a local model | Start cc-web, then enter an Anthropic Messages-compatible endpoint and a model ID. See [model settings](docs/configuration.md#模型管理). |

### 2. Install and run

Clone the repository and enter the project directory.

```sh
git clone https://github.com/putuzzz/cc-web.git
cd cc-web
```

You can also select **Code → Download ZIP** on GitHub and extract the archive. From the directory containing `package.json`, run the following commands.

```sh
npm ci
npm run build
npm start
```

Open **[http://127.0.0.1:5173](http://127.0.0.1:5173)** and leave the terminal running. Press `Ctrl+C` to stop the server. Next time, run `npm start`. After updating the source, run `npm ci` and `npm run build` again before starting.

> **For one user on one machine.** Opening a project can load its hooks and MCP servers. Claude Code can run commands and edit files according to your permission settings. Only open trusted directories. The mobile screenshots show the responsive layout. The server listens on the local machine only. Do not expose it to a LAN or the public internet.

### 3. Open a project and start a conversation

1. cc-web opens the directory where you started the server. Try the cc-web repository itself, or click the project name in the upper left and choose **Open another project** (打开其他项目). Enter an absolute path and select **Open project** (打开项目). On macOS, you can also use the folder picker (选择文件夹).
2. If your default model is ready, start typing. To add a provider, type `/model` and open **Providers** (服务商). Enter the connection details and model ID. Select **Test connection** (测试连接), then **Save and use** (保存并使用).
3. Keep the default permissions for your first task. If a tool requests approval, review the command, file paths, and scope before allowing it.

Try this read-only request in the cc-web repository.

> Read README.md and package.json. How do I start the app and run the tests? Leave all files unchanged.

Model calls may send code and conversation context to your selected provider and incur charges. **Switching models updates the current project's `.claude/settings.local.json` by default.** cc-web stores custom provider keys in plain text in `~/.claude-code-desk/providers.json`. See [data storage and recovery](SECURITY.md) before removing local data.

## Common tasks

| Task | How to do it |
| --- | --- |
| Resume a session | Browse the current project or all conversations in the sidebar. Press `⌘K` or `Ctrl+K` to search. |
| Add context | Type `@` to reference files, select text to quote it, drag in images or source files, or type `/` to find commands. |
| Compare approaches | Edit a prompt or regenerate a reply, then use the arrows to switch conversation branches. Branches share the same working directory. Switching conversations does not undo file changes. |
| Review changes | Expand tool activity to inspect requests and results. Open the file summary for changes in that turn, or use the Git panel to inspect the working tree and switch branches. |
| Configure models | Open `/model` to manage providers and models. Adjust reasoning effort, extended thinking, and permissions in the composer. |
| Manage skills and tools | Use `/skills` to install or run a skill, `/mcp` to connect servers and inspect their tools, and `/plugins` to manage plugins. [See how](#skills-and-mcp-servers). |
| Check costs | Expand usage below a reply to see the cache hit rate and estimated costs for the turn and the current branch. You can [set custom rates](docs/configuration.md#费用估算). Check your provider's bill for actual charges. |

See the [user guide](docs/usage.md) for keyboard shortcuts, more workflows, and commands that require the CLI.

![A Claude Code approval prompt showing the proposed edit to SearchBox.tsx before it is applied](docs/images/approval.png)

## Skills and MCP servers

Use a **skill** to give Claude reusable instructions, such as your team's code review checklist. Connect an **MCP server** to give Claude access to tools, such as a browser through Playwright.

### Manage skills

Open **Skills** (技能) in the sidebar or send `/skills` on its own.

1. **Find a skill.** Search [skills.sh](https://skills.sh) under **Discover skills** (发现技能), or select **Import** (导入) to load a Git repository or local folder.
2. **Preview and install.** Select one or more skills. Review their source, files, and destination before installing them in the current project (`.claude/skills/`) or for your account across all projects.
3. **Run a skill.** In **My skills** (我的技能), select an available skill to insert its slash command. The controls next to it let you allow automatic use, require manual invocation, expose only its name, or disable it. These settings apply only to the current project, even for personal skills.
4. **Review updates.** Check for updates and review file changes before applying them. You can update or uninstall a skill here only if cc-web installed it and its files have no local edits.

### Manage MCP servers

Open **MCP servers** (MCP 服务) in the sidebar or send `/mcp` on its own.

1. **Add a server.** Search the official MCP Registry under **Discover servers** (发现服务). To configure one manually, select **Add** (添加) and enter a remote URL or a local command (stdio). You can also paste JSON for one server or import up to 10 at once with an `mcpServers` object.
2. **Choose a scope.** By default, the connection is private to you in the current project. You can also use it across all your projects or share it with the team through the project's `.mcp.json`. Review the configuration before confirming.
3. **Check the connection.** Under **Configured** (已配置), open a server to check its status and available tools. Where supported, you can sign in, reconnect, enable or disable the server, edit its configuration, or remove it. For a server supplied by a plugin, manage the plugin through `/plugins`.

> Only install skills and connect servers you trust. Saving an MCP configuration can download and run a local program. In a shared `.mcp.json`, reference secrets with environment variables such as `${TOKEN}`. Keep the actual values out of Git.

<details>
<summary>View screenshots of skill discovery and the MCP server browser</summary>

<p align="center">
  <img width="60%" src="docs/images/skills-discover.png" alt="Skill discovery with search, suggested skills, and a Git or local import option">
  <img width="30%" src="docs/images/mcp-discover-mobile.png" alt="Mobile MCP server discovery with registry search and suggested servers">
</p>

</details>

See [skills, MCP, and plugin configuration](docs/configuration.md#技能mcp-与插件) for installation records, CLI requirements, and what changes when you save.

## Startup options

Set these optional environment variables in your shell. The server does not automatically load them from a `.env` file.

| Variable | Default and behavior |
| --- | --- |
| `CLAUDE_WORKSPACE` | Defaults to the directory where you started cc-web. Set it to an existing project directory. It selects the initial project without restricting Claude Code's file access. |
| `CLAUDE_CODE_PATH` | By default, cc-web looks for `claude` on your `PATH`. Set this to the absolute path of the executable if needed. |
| `PORT` | Defaults to `5173`. Choose another available port if it's in use. |
| `CLAUDE_CONFIG_DIR` | Overrides the Claude Code configuration directory. cc-web keeps its provider files and backups in their original location. |

On macOS or Linux, run this from the cc-web directory to open another project on port 5180. Replace the example path with your project directory.

```sh
CLAUDE_WORKSPACE="/absolute/path/to/project" PORT=5180 npm start
```

In PowerShell, run `$env:PORT = "5180"` followed by `npm start`. Open [http://127.0.0.1:5180](http://127.0.0.1:5180) after changing the port.

## Troubleshooting

**Can I open `dist/index.html` directly or host it on GitHub Pages?**

cc-web requires the local Node.js server to read project files and sessions, run the CLI, and handle approvals. Static hosting alone cannot provide these features.

**The page loads, but the model doesn't respond. What should I check?**

Click the cc-web version at the bottom of the sidebar and select **Refresh status** (刷新状态). The panel shows the Claude Code CLI version and connection status. Run `claude --version` in the same shell and check `claude auth status` if you use the CLI's authentication. For a custom provider, test the connection and verify its endpoint, key, and model ID. An endpoint that only supports OpenAI Chat Completions cannot be used directly.

**Why do I see a disconnected session or an old build after restarting?**

Refresh the page to reconnect. Production mode serves `dist/`, so run `npm run build` after source changes and restart the server. For development, use `npm run dev`.

## Development and license

The frontend uses React, TypeScript, and [assistant-ui](https://github.com/assistant-ui/assistant-ui). A local Express server connects to Claude Code through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript). See the [contributing guide](CONTRIBUTING.md) for the project structure and test commands, and the [UI regression checklist](docs/workbench.md) for interaction tests.

The original cc-web code is available under the [MIT License](LICENSE). Copyright © 2026 cc-web contributors. Claude Code and the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview#license-and-terms) are subject to their respective terms. Provider icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons) and retain their [original license](public/providers/LICENSE.txt).
