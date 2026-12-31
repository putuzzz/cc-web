import assert from 'node:assert/strict'
import test from 'node:test'
import { afterTool, toolActivity } from '../src/activity.ts'

const read = { type: 'tool' as const, id: 'read', name: 'Read', input: { file_path: 'notes.txt' } }
const run = { type: 'tool' as const, id: 'run', name: 'Bash', input: { command: 'npm run test:browser' } }

test('live status describes the action without repeating commands, paths or internal tool names', () => {
  assert.equal(toolActivity(read), '正在读取文件')
  assert.equal(toolActivity(run), '正在运行测试')
  assert.equal(toolActivity({ ...run, input: { command: 'git status' } }), '正在执行命令')
  assert.equal(toolActivity({ ...read, name: 'mcp__server__operation' }), '正在调用 MCP 工具')
  assert.equal(toolActivity({ ...read, name: 'CustomTool' }), '正在调用工具')
})

test('finishing a parallel call keeps the remaining action visible, including after empty or failed results', () => {
  const done = { ...read, result: '' }
  const failed = { ...run, result: 'error', isError: true }
  assert.equal(afterTool([read, failed]), '正在读取文件')
  assert.equal(afterTool([done, run]), '正在运行测试')
  assert.equal(afterTool([done, failed]), '正在整理结果')
})
