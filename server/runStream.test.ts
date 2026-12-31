import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import type { Response } from 'express'
import { RunStream } from './runStream.ts'

function reader() {
  const events: { seq?: number; type: string; text?: string }[] = []
  const output = Object.assign(new EventEmitter(), {
    set() {
      return this
    },
    flushHeaders() {},
    write(line: string) {
      events.push(JSON.parse(line))
    },
    end() {
      output.emit('close')
    },
  })
  return { res: output as unknown as Response, events }
}
test('a transient disconnect catches up once and cancels the pending abort', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let aborted = false
  const stream = new RunStream('a', true, () => {
    aborted = true
  })
  const one = reader(),
    two = reader(),
    three = reader()
  assert.ok(stream.attach(one.res))
  stream.send({ type: 'text', text: 'first' })
  one.res.emit('close')
  stream.send({ type: 'text', text: 'second' })
  t.mock.timers.tick(14_999)
  assert.ok(stream.attach(two.res, 1))
  t.mock.timers.tick(15_000)
  assert.equal(aborted, false)
  stream.send({ type: 'text', text: 'third' })
  stream.finish()
  assert.equal(aborted, false)
  assert.deepEqual(
    one.events.map((e) => e.seq),
    [1],
  )
  assert.deepEqual(
    two.events.map((e) => e.seq),
    [2, 3],
  )
  assert.ok(stream.attach(three.res, 2))
  assert.deepEqual(
    three.events.map((e) => e.seq),
    [3],
  )
})
test('an uninterrupted disconnect aborts the task exactly once at 15 seconds', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const abort = t.mock.fn()
  const stream = new RunStream('p', true, abort)
  const { res } = reader()
  stream.attach(res)
  res.emit('close')
  t.mock.timers.tick(14_999)
  assert.equal(abort.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(abort.mock.callCount(), 1)
  t.mock.timers.tick(15_000)
  assert.equal(abort.mock.callCount(), 1)
})
test('finishing while disconnected cancels the deadline and preserves the final output', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stream = new RunStream('p', true, () => assert.fail('finished task aborted'))
  const { res } = reader()
  stream.attach(res)
  res.emit('close')
  stream.send({ type: 'text', text: 'last' })
  stream.finish()
  t.mock.timers.tick(15_000)
  const late = reader()
  assert.ok(stream.attach(late.res))
  assert.deepEqual(late.events, [{ type: 'text', text: 'last', seq: 1 }])
})
test('non-resumable disconnects abort immediately and journal gaps never produce fabricated output', () => {
  let aborted = 0
  const stop = () => aborted++
  const stream = new RunStream('p', false, stop)
  const one = reader()
  stream.attach(one.res)
  stream.send({ type: 'text', text: 'unchanged' })
  assert.deepEqual(one.events, [{ type: 'text', text: 'unchanged' }])
  one.res.emit('close')
  assert.equal(aborted, 1)
  const limited = new RunStream('p', true, stop)
  limited.send({ type: 'text', text: 'x'.repeat(2_100_000) })
  assert.equal(limited.attach(reader().res, 0), false)
  assert.equal(limited.attach(reader().res, 5), false)
  limited.finish()
  assert.equal(aborted, 1)
})
