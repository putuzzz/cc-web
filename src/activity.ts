import type { HistoryMessage } from '../shared/claude'

type Tool = Extract<HistoryMessage['parts'][number], { type: 'tool' }>

// Use the same command classification in the live status and the completed timeline.
const testCommand =
  /(?:^|[\s/])(?:vitest|jest|pytest|cargo test|go test|node --test|playwright test|(?:npm|pnpm|yarn|bun) (?:run )?test)(?=$|[\s:;&|])/

export function isTestCommand(command: unknown) {
  return typeof command === 'string' && testCommand.test(command)
}

// The tool card above already shows its arguments. Keep the status short,
// including for commands, long file paths and provider-specific tool IDs.
export function toolActivity({ name, input }: Tool) {
  switch (name) {
    case 'Read':
      return '正在读取文件'
    case 'Glob':
      return '正在查找文件'
    case 'Grep':
      return '正在搜索内容'
    case 'Write':
      return '正在写入文件'
    case 'Edit':
    case 'MultiEdit':
      return '正在修改文件'
    case 'Bash':
      return isTestCommand(input.command) ? '正在运行测试' : '正在执行命令'
    case 'WebSearch':
      return '正在搜索网页'
    case 'WebFetch':
      return '正在读取网页'
    case 'Task':
    case 'Agent':
      return '正在执行子任务'
    case 'AskUserQuestion':
      return '正在整理问题'
    case 'ExitPlanMode':
      return '正在整理计划'
    default:
      return name.startsWith('mcp__') ? '正在调用 MCP 工具' : '正在调用工具'
  }
}

export function afterTool(parts: HistoryMessage['parts']) {
  const pending = parts.findLast((p) => p.type === 'tool' && p.result === undefined)
  return pending?.type === 'tool' ? toolActivity(pending) : '正在整理结果'
}
