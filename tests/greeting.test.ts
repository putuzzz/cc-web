import assert from 'node:assert/strict'
import test from 'node:test'
import { homeGreeting } from '../src/greeting.ts'

// Construct local dates so the expected greeting is independent of the test runner's timezone.
const july = (day: number, hour: number, minute = 0) => new Date(2026, 6, day, hour, minute)

test('greeting changes at local time boundaries, including the overnight period', () => {
  for (const [hour, before, after] of [
    [5, '夜深了', '早上好'],
    [9, '早上好', '上午好'],
    [12, '上午好', '中午好'],
    [14, '中午好', '下午好'],
    [18, '下午好', '晚上好'],
    [23, '晚上好', '夜深了'],
  ] as const) {
    assert.equal(homeGreeting(july(8, hour - 1, 59), 0).greeting, before + '，')
    assert.equal(homeGreeting(july(8, hour), 0).greeting, after + '，')
  }
})

test('a nickname is optional and whitespace does not produce a stray salutation', () => {
  assert.deepEqual(homeGreeting(july(8, 9), 0, '   '), homeGreeting(july(8, 9), 0))
  assert.equal(homeGreeting(july(8, 9), 0, '  小夏  ').greeting, '上午好，小夏！')
  assert.equal(homeGreeting(july(8, 23), 0, '小夏').greeting, '夜深了，小夏。')
})

test('first visit reflects the calendar and same-day activity takes precedence', () => {
  assert.match(homeGreeting(july(6, 9), 0).question, /这周从哪开始/)
  assert.match(homeGreeting(july(10, 17), 0).question, /收尾/)
  assert.match(homeGreeting(july(11, 11), 0).question, /周末/)
  const last = july(11, 10).getTime()
  const returning = homeGreeting(july(11, 11), last)
  assert.doesNotMatch(returning.question, /周末/)
  assert.deepEqual(returning, homeGreeting(july(11, 11, 59), last))
  assert.deepEqual(homeGreeting(july(12, 0), last), homeGreeting(july(12, 0), 0))
  assert.match(homeGreeting(new Date(2027, 0, 1), new Date(2026, 11, 31, 23, 59).getTime()).question, /新年/)
})
