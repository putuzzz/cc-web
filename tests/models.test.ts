import assert from 'node:assert/strict'
import test from 'node:test'
import type { Capabilities, Model } from '../shared/claude'
import type { Provider } from '../shared/providers'
import { modelControls, modelLabel, providerModelKey, type ModelPreferences } from '../src/models.ts'

function cli(value: string, options: Partial<Model> = {}): Model {
  return { value, displayName: value, description: '', ...options }
}
function capabilities(...models: Model[]): Capabilities {
  return { version: 'test', models, agents: [], mcp: [], commands: [] }
}

// Rebuild the controls after each preference patch, as on a render or reload.
function settings(initial: ModelPreferences = { model: 'default' }) {
  let prefs = initial
  return (caps?: Capabilities, providers?: Provider[]) =>
    modelControls(
      prefs,
      caps,
      (patch) => {
        prefs = JSON.parse(JSON.stringify({ ...prefs, ...patch }))
      },
      providers,
    )
}

test('legacy options migrate with their model, including an explicit thinking-off preference', () => {
  const read = settings({ model: 'sonnet', effort: 'high', thinking: false })
  read().select('sonnet')
  assert.equal(read().active.effort, 'high')
  read().select('opus')
  assert.equal(read().active.effort, undefined)
  assert.equal(read().active.thinking, undefined)
  read().select('sonnet')
  assert.equal(read().active.effort, 'high')
  assert.equal(read().active.thinking, false)
})

test('a legacy custom model stays in the list when switching to a CLI model', () => {
  const id = 'provider/small:latest'
  const caps = capabilities(cli('default'), cli('sonnet'))
  const read = settings({ model: id, effort: 'medium', thinking: false })
  read(caps).select('default')
  const saved = read(caps).list.find((m) => m.id === id)
  assert.ok(saved?.custom)
  assert.equal(saved.effort, 'medium')
  assert.equal(saved.thinking, false)
})

test('distinct aliases keep their own settings and favorite even with the same resolved ID', () => {
  const resolvedModel = 'deepseek-v4.1-flash'
  const caps = capabilities(cli('default', { resolvedModel }), cli('sonnet', { resolvedModel }))
  const read = settings()
  read(caps).update('default', { effort: 'low', thinking: true, favorite: true })
  read(caps).update('sonnet', { effort: 'max', thinking: false })
  assert.equal(read(caps).active.id, 'default')
  read(caps).select('sonnet')
  const alias = read(caps).active
  assert.equal(alias.raw, resolvedModel)
  assert.equal(alias.id, 'sonnet')
  assert.equal(alias.effort, 'max')
  assert.equal(alias.thinking, false)
  assert.equal(alias.favorite, false)
  read(caps).select('default')
  const original = read(caps).active
  assert.equal(original.raw, resolvedModel)
  assert.equal(original.effort, 'low')
  assert.equal(original.thinking, true)
  assert.equal(original.favorite, true)
})

test('capability changes filter unsupported options without losing saved preferences', () => {
  const read = settings({ model: 'sonnet', effort: 'max', thinking: true })
  for (const flags of [
    { supportsEffort: false, supportedEffortLevels: ['max'] },
    { supportedEffortLevels: [] },
    { supportedEffortLevels: ['low', 'high'] },
  ] satisfies Partial<Model>[]) {
    const caps = capabilities(cli('sonnet', { ...flags, supportsAdaptiveThinking: false }))
    assert.equal(read(caps).active.effort, undefined)
    assert.equal(read(caps).active.thinking, undefined)
    read(caps).update('sonnet', { favorite: true })
  }
  assert.equal(read().active.effort, 'max')
  assert.equal(read().active.thinking, true)
  read().update('sonnet', { thinking: false })
  assert.equal(read(capabilities(cli('sonnet', { supportsThinkingOff: false }))).active.thinking, undefined)
})

test('thinking compatibility follows the selected option when only one capability is reported', () => {
  const read = settings({ model: 'sonnet' })
  const adaptive = capabilities(cli('sonnet', { supportsAdaptiveThinking: true }))
  const off = capabilities(cli('sonnet', { supportsThinkingOff: true }))
  read().update('sonnet', { thinking: true })
  assert.equal(read(adaptive).active.thinkingKnown, true)
  assert.equal(read(off).active.thinkingKnown, false)
  read().update('sonnet', { thinking: false })
  assert.equal(read(adaptive).active.thinkingKnown, false)
  assert.equal(read(off).active.thinkingKnown, true)
})

test('explicit resolved IDs respect reported capabilities and preserve the 1M context suffix', () => {
  const id = 'claude-sonnet-4-6'
  const extended = id + '[1m]'
  const caps = capabilities(cli('sonnet', { resolvedModel: id, supportsEffort: false }))
  const read = settings()
  read(caps).select(id)
  assert.deepEqual(read(caps).active.efforts, [])
  read(caps).select(extended)
  assert.equal(read(caps).active.id, extended)
  assert.ok(read(caps).list.some((m) => m.id === id))
  assert.equal(modelLabel(id), 'Sonnet 4.6')
  assert.match(modelLabel(extended), /1M/)
  assert.equal(modelLabel('deepseek-v4.1-flash'), 'DeepSeek V4.1 Flash')
  assert.equal(modelLabel('vendor/model:variant'), 'vendor/model:variant')
})

test('invalid IDs and duplicate custom models do not modify selection or saved entries', () => {
  const read = settings()
  const before = read().list
  for (const id of ['', '  ', '-x', 'a\nb', 'a\0b', 'm'.repeat(513)]) {
    assert.ok(read().select(id))
    assert.ok(read().saveCustom(id, 'test', undefined, true))
  }
  assert.ok(read().saveCustom(' sonnet ', 'test', undefined, true))
  assert.equal(read().active.id, 'default')
  assert.deepEqual(read().list, before)
  assert.equal(read().select('  vendor/model:variant  '), undefined)
  assert.equal(read().active.id, 'vendor/model:variant')
  assert.ok(read().saveCustom('vendor/model:variant', 'duplicate', undefined, false))
})

test('custom model lifecycle retains options on rename and falls back only when removing the active ID', () => {
  const read = settings()
  read().saveCustom('first', 'First', undefined, true)
  read().update('first', { favorite: true, thinking: false, effort: 'low' })
  read().saveCustom('second', 'Second', undefined, false)
  assert.equal(read().active.id, 'first')
  assert.ok(read().saveCustom('second', 'New', 'first', false))
  read().saveCustom('new-id', ' New name ', 'first', false)
  const renamed = read().active
  assert.equal(renamed.id, 'new-id')
  assert.equal(renamed.label, 'New name')
  assert.equal(renamed.favorite, true)
  assert.equal(renamed.effort, 'low')
  assert.equal(renamed.thinking, false)
  assert.ok(!read().list.some((m) => m.id === 'first'))
  read().remove('second')
  assert.equal(read().active.id, 'new-id')
  read().update('new-id', { favorite: false })
  assert.equal(read().active.favorite, false)
  read().remove('new-id')
  assert.equal(read().active.id, 'default')
  assert.ok(!read().list.some((m) => m.custom))
})

function provider(id: string, ...models: string[]): Provider {
  return {
    id,
    name: 'Gateway ' + id,
    preset: 'custom',
    baseUrl: 'https://example.com',
    auth: 'bearer',
    hasKey: true,
    models: models.map((id) => ({ id })),
    revision: 'revision',
  }
}

test('matching model IDs on the CLI and different providers never share names, inference settings or favorites', () => {
  const id = 'vendor/model:latest'
  const a = provider('a', id)
  a.models[0].name = 'Personal'
  const b = provider('b', id)
  const caps = capabilities(cli(id, { resolvedModel: 'other', supportsEffort: false }))
  const read = settings({ model: id })
  const models = () => read(caps, [a, b])
  const key = providerModelKey('a', id)
  assert.equal(models().active.raw, 'other')
  assert.deepEqual(models().active.efforts, [])
  models().select(key)
  assert.equal(models().active.raw, id)
  assert.equal(models().active.provider?.id, 'a')
  assert.equal(models().active.label, 'Personal')
  assert.match(models().active.search, /gateway a/)
  assert.equal(models().active.effort, undefined)
  assert.equal(models().active.custom, false)
  models().update(key, { favorite: true, effort: 'high', thinking: false })
  models().select(providerModelKey('b', id))
  assert.equal(models().active.label, id)
  assert.equal(models().active.favorite, false)
  assert.equal(models().active.thinking, undefined)
  models().select(id)
  assert.equal(models().active.provider, undefined)
  assert.equal(models().active.favorite, false)
  models().select(key)
  assert.equal(models().active.effort, 'high')
  assert.equal(models().active.favorite, true)
  assert.equal(models().active.thinking, false)
})

test('/model resolves raw IDs without guessing between providers or inventing local models for a remote', () => {
  const read = settings()
  const providers = [provider('a', 'shared', 'first'), provider('b', 'shared', 'second')]
  const models = () => read(undefined, providers)
  assert.match(models().selectById('shared')!, /多个厂商/)
  assert.equal(models().active.id, 'default')
  assert.equal(models().selectById(' first '), undefined)
  assert.equal(models().selectById('shared'), undefined)
  assert.equal(models().active.provider?.id, 'a')
  assert.equal(models().selectById('second'), undefined)
  assert.ok(models().selectById('typo'))
  assert.equal(models().active.provider?.id, 'b')
  assert.equal(models().active.raw, 'second')
  assert.ok(!models().list.some((m) => m.id === 'typo'))
  read(capabilities(cli('opus[1m]')), providers).selectById('opus[1m]')
  assert.equal(models().active.id, 'opus[1m]')
  models().selectById('first')
  models().selectById('sonnet')
  assert.equal(models().active.id, 'sonnet')
  assert.equal(models().selectById('legacy-local'), undefined)
  assert.ok(models().active.custom)
})

test('temporarily unavailable providers do not become local models or cause implicit selection changes', () => {
  const a = provider('a', 'sample')
  const key = providerModelKey('a', 'sample')
  const read = settings({ model: key })
  assert.equal(read().unavailable, true)
  assert.equal(read().active.id, 'default')
  assert.ok(!read().list.some((m) => m.id === key))
  assert.ok(read().select(key))
  assert.ok(read().selectById('typo'))
  read().replaceProvider('a', provider('a', 'unrelated'))
  assert.equal(read().unavailable, true)
  assert.equal(read(undefined, [a]).active.id, key)
  assert.equal(read(undefined, [a]).unavailable, false)
  read().select('default')
  assert.equal(read().unavailable, false)
  assert.equal(read(undefined, [a]).active.id, 'default')
})

test('provider updates migrate renamed IDs, prune removed profiles and reset only explicitly removed selections', () => {
  const read = settings()
  const a = provider('a', 'old:id', 'other')
  const b = provider('b', 'old:id')
  read().replaceProvider(undefined, a, 'old:id')
  const old = providerModelKey('a', 'old:id')
  const other = providerModelKey('a', 'other')
  const both = () => read(undefined, [a, b])
  assert.equal(both().active.id, old)
  both().update(old, { favorite: true, thinking: false })
  both().update(other, { effort: 'low' })
  both().update(providerModelKey('b', 'old:id'), { effort: 'medium' })
  const renamed = provider('a', 'renamed')
  both().replaceProvider('a', renamed, undefined, { from: 'old:id', to: 'renamed' })
  const after = () => read(undefined, [renamed, b])
  assert.equal(after().active.raw, 'renamed')
  assert.equal(after().active.thinking, false)
  assert.equal(after().active.favorite, true)
  assert.equal(both().list.find((m) => m.id === other)?.effort, undefined)
  after().replaceProvider('a', provider('a'))
  assert.equal(after().active.id, 'default')
  after().selectById('old:id')
  assert.equal(after().active.effort, 'medium')
  after().replaceProvider('a')
  assert.equal(after().active.provider?.id, 'b')
  after().replaceProvider('b')
  assert.equal(read().active.id, 'default')
})

test('provider selection accepts 512 character model IDs without exposing internal keys as local IDs', () => {
  const raw = 'm'.repeat(512)
  const a = provider('a', raw)
  const key = providerModelKey('a', raw)
  const read = settings()
  assert.ok(read().saveCustom(key, '', undefined, true))
  assert.equal(read(undefined, [a]).selectById(raw), undefined)
  assert.equal(read(undefined, [a]).active.id, key)
  assert.equal(read(undefined, [a]).active.raw, raw)
})

test('picker and /model require the same consent before changing an existing conversation connection', () => {
  const providers = [provider('a', 'shared', 'alpha'), provider('b', 'shared', 'beta')]
  let prefs: ModelPreferences = { model: 'default' }
  let deferred: (() => void) | undefined
  const targets: (string | undefined)[] = []
  const read = () =>
    modelControls(
      prefs,
      undefined,
      (next) => {
        prefs = next
      },
      providers,
      (target, apply) => {
        targets.push(target?.id)
        deferred = apply
        return true
      },
    )
  read().select('sonnet')
  assert.equal(read().active.raw, 'sonnet')
  read().select(providerModelKey('a', 'shared'))
  assert.equal(read().active.raw, 'sonnet')
  deferred?.()
  assert.equal(read().active.provider?.id, 'a')
  assert.equal(read().active.effortKnown, false)
  assert.equal(read().active.thinkingKnown, false)
  read().selectById('alpha')
  assert.equal(read().active.raw, 'alpha')
  read().selectById('beta')
  assert.equal(read().active.raw, 'alpha')
  deferred?.()
  assert.equal(read().active.provider?.id, 'b')
  read().selectById('default')
  assert.equal(read().active.provider?.id, 'b')
  deferred?.()
  assert.equal(read().active.id, 'default')
  assert.deepEqual(targets, ['a', 'b', undefined])
})
