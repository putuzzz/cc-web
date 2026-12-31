import assert from 'node:assert/strict'
import test from 'node:test'
import { claudePreferencesSchema, preferenceOptions } from './claudePreferences.ts'

test('Claude preferences accept only the supported settings, tools and ranges', () => {
  for (const invalid of [
    { permissions: { allow: ['Bash(*)'] } },
    { env: { ANTHROPIC_BASE_URL: 'https://example.com' } },
    { hooks: {} },
    { outputStyle: '--help' },
    { outputStyle: ' -flag' },
    { outputStyle: 'x\x7f' },
    { outputStyle: 'x'.repeat(129) },
    { language: '中文\n' },
    { language: 'x\u0085' },
    { language: 'x'.repeat(65) },
    { language: '  ' },
    { instructions: '' },
    { instructions: 'x\0y' },
    { instructions: 'x'.repeat(4001) },
    { autoMemoryEnabled: 1 },
    { autoCompactWindow: 99_999 },
    { autoCompactWindow: 100_000.5 },
    { autoCompactWindow: 10_000_001 },
    { maxTurns: 0 },
    { maxTurns: 1.5 },
    { maxTurns: 10_001 },
    { maxBudgetUsd: 0.009 },
    { maxBudgetUsd: 100_001 },
    { disallowedTools: ['Read'] },
    { disallowedTools: ['Bash(*)'] },
  ])
    assert.equal(claudePreferencesSchema.safeParse(invalid).success, false, Object.keys(invalid)[0])

  for (const valid of [
    { maxTurns: 1, maxBudgetUsd: 0.01, autoCompactWindow: 100_000 },
    { maxTurns: 10_000, maxBudgetUsd: 100_000, autoCompactWindow: 10_000_000 },
    { language: 'x'.repeat(64), outputStyle: 'x'.repeat(128), instructions: 'x'.repeat(4000) },
    { disallowedTools: ['Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch'] },
  ])
    assert.deepEqual(claudePreferencesSchema.parse(valid), valid)
})

test('default options preserve CLI defaults and only explicitly hidden attribution is changed', () => {
  const defaults = {
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    settings: { bashEditDiffEnabled: true },
    settingsDelivery: 'argv',
  }
  assert.deepEqual(preferenceOptions(), defaults)
  assert.deepEqual(
    preferenceOptions({ hidePrAttribution: false, hideCommitAttribution: false, disallowedTools: [] }),
    defaults,
  )
  assert.deepEqual(preferenceOptions({ hidePrAttribution: true }).settings.attribution, { pr: '' })
  assert.deepEqual(preferenceOptions({ hideCommitAttribution: true }).settings.attribution, { commit: '' })
})

test('native settings, prompt append, limits and tool restrictions are preserved with a provider', () => {
  const env = { ANTHROPIC_MODEL: 'custom' }
  const settings = {
    language: '简体中文',
    outputStyle: 'Custom style',
    autoCompactEnabled: false,
    autoCompactWindow: 150_000,
    autoMemoryEnabled: true,
    includeGitInstructions: false,
  }
  const instructions = '- 务必保留测试\n- 说明修改的原因'
  const preferences = claudePreferencesSchema.parse({
    ...settings,
    instructions,
    hidePrAttribution: true,
    hideCommitAttribution: true,
    maxTurns: 23,
    maxBudgetUsd: 1.5,
    disallowedTools: ['Bash', 'WebSearch'],
  })
  assert.deepEqual(preferenceOptions(preferences, env), {
    systemPrompt: { type: 'preset', preset: 'claude_code', append: instructions },
    settings: {
      ...settings,
      bashEditDiffEnabled: true,
      attribution: { pr: '', commit: '' },
      env,
      apiKeyHelper: '',
    },
    settingsDelivery: 'initialize',
    maxTurns: 23,
    maxBudgetUsd: 1.5,
    disallowedTools: ['Bash', 'WebSearch'],
  })
})
