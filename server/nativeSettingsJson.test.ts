import assert from 'node:assert/strict'
import test from 'node:test'
import { parse, type ParseError } from 'jsonc-parser'
import { patchSettings, protectedFields, readSettings, type NativeFields } from './nativeSettingsJson.ts'

test('native settings use Claude Code keys and omit unconfigured values', () => {
  const fields: NativeFields = {
    language: '简体中文',
    outputStyle: 'Default',
    autoCompactEnabled: false,
    autoCompactWindow: 100_000,
    autoMemoryEnabled: true,
    includeGitInstructions: false,
    agent: '审查助手',
    mode: 'plan',
    hideCommitAttribution: true,
    hidePrAttribution: true,
    disallowedTools: ['Bash', 'WebFetch', 'Edit'],
  }
  const text = patchSettings('', fields)
  assert.deepEqual(JSON.parse(text), {
    language: '简体中文',
    outputStyle: 'Default',
    autoCompactEnabled: false,
    autoCompactWindow: 100_000,
    autoMemoryEnabled: true,
    includeGitInstructions: false,
    agent: '审查助手',
    attribution: { commit: '', pr: '' },
    permissions: { defaultMode: 'plan', deny: ['Bash', 'WebFetch', 'Edit'] },
  })
  assert.deepEqual(readSettings(text), fields)
  assert.deepEqual(protectedFields(text), [])
  assert.equal(patchSettings(text, fields), text)
  assert.equal(readSettings(patchSettings(text, { outputStyle: 'default' })).outputStyle, 'default')
  assert.deepEqual(
    readSettings(patchSettings(text, Object.fromEntries(Object.keys(fields).map((k) => [k, null])))),
    {},
  )
  assert.equal(patchSettings('', { mode: null, disallowedTools: null, hidePrAttribution: false }), '')
})

test('settings edits keep comments, unknown keys, secrets, line endings and unrelated permissions intact', () => {
  const raw = [
    '\uFEFF{',
    '    // project settings',
    '    "language": "English",',
    '    "env": { "ANTHROPIC_AUTH_TOKEN": "secret" },',
    '    "hooks": { "Secret": [{ "command": "private" }] },',
    '    "permissions": {',
    '        "allow": ["Skill(*)"], // allow list',
    '        "defaultMode": "auto",',
    '        "deny": [',
    '            "Bash", // first',
    '            "Read(.env)",',
    '            "Edit", /* middle */ "Write",',
    '            "Bash(git *)",',
    '            "mcp__secret",',
    '            "WebFetch" // last',
    '        ],',
    '    },',
    '    "attribution":{"commit":"", "sessionUrl":false},',
    '}',
    '',
  ].join('\r\n')
  assert.deepEqual(readSettings(raw), {
    language: 'English',
    mode: 'auto',
    disallowedTools: ['Bash', 'Edit', 'Write', 'WebFetch'],
    hideCommitAttribution: true,
  })
  assert.equal(patchSettings(raw, { language: 'Deutsch' }), raw.replace('English', 'Deutsch'))
  const edited = patchSettings(raw, {
    language: null,
    mode: null,
    disallowedTools: ['WebSearch'],
    autoMemoryEnabled: false,
    hideCommitAttribution: false,
    hidePrAttribution: true,
  })
  assert.ok(edited.startsWith('\uFEFF{\r\n'))
  assert.doesNotMatch(edited, /(?<!\r)\n/)
  for (const kept of [
    '// project settings',
    '// first',
    '/* middle */',
    '// last',
    '// allow list',
    '    "env": { "ANTHROPIC_AUTH_TOKEN": "secret" },',
    '    "hooks": { "Secret": [{ "command": "private" }] },',
  ]) {
    assert.ok(edited.includes(kept), kept)
  }
  const errors: ParseError[] = []
  const data = parse(edited.slice(1), errors, { allowTrailingComma: true })
  assert.deepEqual(errors, [])
  assert.deepEqual(data.permissions, {
    allow: ['Skill(*)'],
    deny: ['Read(.env)', 'Bash(git *)', 'mcp__secret', 'WebSearch'],
  })
  assert.deepEqual(data.attribution, { pr: '', sessionUrl: false })
  assert.deepEqual(readSettings(edited), {
    autoMemoryEnabled: false,
    hidePrAttribution: true,
    disallowedTools: ['WebSearch'],
  })
})

test('disabling or clearing tools preserves conditional rules, duplicates and unknown tools', () => {
  const unaffected = [
    'Read',
    'Bash(ls:*)',
    'websearch',
    'WebFetch(domain:example.com)',
    'Edit(*)',
    'Bash(ls:*)',
  ]
  const rules = ['Bash', ...unaffected, 'Bash', 'Write', 'Bash']
  const raw = JSON.stringify({ permissions: { deny: rules } })
  assert.deepEqual(readSettings(raw), { disallowedTools: ['Bash', 'Write'] })
  assert.equal(patchSettings(raw, { disallowedTools: ['Write', 'Bash'] }), raw)
  for (const disallowedTools of [null, [], ['WebSearch']] as const) {
    const edited = patchSettings(raw, { disallowedTools: disallowedTools ? [...disallowedTools] : null })
    assert.deepEqual(JSON.parse(edited).permissions.deny, [...unaffected, ...(disallowedTools ?? [])])
  }
  const initial = '{"permissions":{"allow":["x"],"deny":["Write"]}}'
  assert.deepEqual(JSON.parse(patchSettings(initial, { disallowedTools: null })), {
    permissions: { allow: ['x'] },
  })
  assert.deepEqual(JSON.parse(patchSettings(initial, { disallowedTools: ['Edit'] })), {
    permissions: { allow: ['x'], deny: ['Edit'] },
  })
})

test('unsupported native values are locked without exposing their contents or overwriting them', () => {
  const raw = JSON.stringify({
    permissions: { defaultMode: 'bypassPermissions', deny: ['Write', { value: 'private' }] },
    attribution: { pr: 'private', commit: 'private' },
    outputStyle: { private: 'hidden' },
    env: { key: 'private' },
  })
  const keys = ['outputStyle', 'mode', 'disallowedTools', 'hideCommitAttribution', 'hidePrAttribution']
  assert.deepEqual(protectedFields(raw).sort(), keys.sort())
  assert.deepEqual(readSettings(raw), {})
  for (const key of keys) assert.throws(() => patchSettings(raw, { [key]: null }), { status: 422 })
  assert.throws(() => patchSettings(raw, { hidePrAttribution: true }), { status: 422 })
  assert.deepEqual(JSON.parse(patchSettings(raw, { language: 'English' })), {
    ...JSON.parse(raw),
    language: 'English',
  })
  assert.deepEqual(protectedFields('{"permissions":null,"attribution":false}'), [
    'mode',
    'disallowedTools',
    'hideCommitAttribution',
    'hidePrAttribution',
  ])
})

test('malformed and duplicate keys fail closed without including private data in errors', () => {
  for (const text of [
    '  ',
    '\uFEFF',
    '// private',
    '[]',
    'null',
    '{"env":"private"',
    '{"nested":{"private":0,"private":1}}',
    '{"language":"private","language":"English"}',
  ]) {
    for (const op of [readSettings, protectedFields, (s: string) => patchSettings(s, { language: '中文' })]) {
      assert.throws(
        () => op(text),
        (err: Error & { status: number }) => err.status === 422 && !err.message.includes('private'),
      )
    }
  }
  for (const input of [
    { mode: 'bypassPermissions' },
    { disallowedTools: ['Read'] },
    { agent: '--help' },
    { language: '\u0000' },
    { maxTurns: 5 },
    { instructions: 'private' },
    { permissions: { allow: ['Bash'] } },
    { env: {} },
    JSON.parse('{"__proto__": {"x":true}}'),
  ])
    assert.throws(() => patchSettings('', input), { status: 422 })
})
