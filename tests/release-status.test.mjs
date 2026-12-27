import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReleaseClock, getReleaseState } from '../apps/studio/release-status.ts'

function fakeClock(initial) {
  let current = initial
  let sequence = 0
  const tasks = new Map()
  return {
    driver: {
      now: () => current,
      setTimeout(callback, delay) {
        assert.ok(Number.isFinite(delay) && delay >= 0)
        const id = ++sequence
        tasks.set(id, { at: current + delay, callback })
        return id
      },
      clearTimeout(id) {
        tasks.delete(id)
      },
    },
    advanceTo(target) {
      for (;;) {
        const next = [...tasks.entries()]
          .map(([id, task]) => ({ id, ...task }))
          .filter(task => task.at <= target)
          .sort((a, b) => a.at - b.at)[0]
        if (!next) break
        current = next.at
        tasks.delete(next.id)
        next.callback()
      }
      current = target
    },
    setCurrent(value) {
      current = value
    },
    pending() {
      return [...tasks.values()].map(task => task.at).sort((a, b) => a - b)
    },
  }
}

test('发布状态在准确到期时切换，且撤销始终优先', () => {
  const expires = Date.UTC(2026, 11, 28, 12)
  assert.equal(getReleaseState({ revoked: 0, expires }, expires - 1), 'valid')
  assert.equal(getReleaseState({ revoked: 0, expires }, expires), 'expired')
  assert.equal(getReleaseState({ revoked: 0, expires }, expires + 1), 'expired')
  assert.equal(getReleaseState({ revoked: 1, expires }, expires - 1), 'revoked')
  assert.equal(getReleaseState({ revoked: 1, expires }, expires + 1), 'revoked')
  assert.equal(getReleaseState({ revoked: 1, expires: undefined }, expires), 'revoked')
})

test('缺失或无效期限不误标有效', () => {
  const now = Date.UTC(2026, 11, 27)
  for (const expires of [undefined, null, NaN, Infinity, -Infinity, 8_640_000_000_000_001]) {
    assert.equal(getReleaseState({ revoked: 0, expires }, now), 'unknown')
  }
})

test('时钟只调度最近有效期限并依次更新不同有效期', () => {
  const now = Date.UTC(2026, 11, 27)
  const clock = fakeClock(now)
  const updates = []
  const releases = [
    { id: 'day', revoked: 0, expires: now + 86_400_000 },
    { id: 'week', revoked: 0, expires: now + 7 * 86_400_000 },
    { id: 'revoked', revoked: 1, expires: now + 1000 },
  ]
  const releaseClock = createReleaseClock(clock.driver, value => updates.push(value))
  releaseClock.update(releases)
  assert.deepEqual(updates, [now])
  assert.deepEqual(clock.pending(), [now + 86_400_000])

  clock.advanceTo(now + 86_400_000 - 1)
  assert.deepEqual(updates, [now])
  clock.advanceTo(now + 86_400_000)
  assert.deepEqual(updates, [now, now + 86_400_000])
  assert.equal(getReleaseState(releases[0], updates.at(-1)), 'expired')
  assert.equal(getReleaseState(releases[1], updates.at(-1)), 'valid')
  assert.deepEqual(clock.pending(), [now + 7 * 86_400_000])

  clock.advanceTo(now + 7 * 86_400_000)
  assert.deepEqual(updates, [now, now + 86_400_000, now + 7 * 86_400_000])
  assert.deepEqual(clock.pending(), [])
  releaseClock.dispose()
})

test('后台返回时按真实当前时间重算并替换旧定时器', () => {
  const now = Date.UTC(2026, 11, 27)
  const clock = fakeClock(now)
  const updates = []
  const releaseClock = createReleaseClock(clock.driver, value => updates.push(value))
  releaseClock.update([{ revoked: 0, expires: now + 1000 }])
  clock.setCurrent(now + 5000)
  releaseClock.refresh()
  assert.deepEqual(updates, [now, now + 5000])
  assert.deepEqual(clock.pending(), [])
  releaseClock.dispose()
})

test('无到期、无效和已撤销记录不调度，离开时清理定时器', () => {
  const now = Date.UTC(2026, 11, 27)
  const clock = fakeClock(now)
  const updates = []
  const releaseClock = createReleaseClock(clock.driver, value => updates.push(value))
  releaseClock.update([
    { revoked: 0, expires: undefined },
    { revoked: 0, expires: NaN },
    { revoked: 1, expires: now + 1000 },
  ])
  assert.deepEqual(clock.pending(), [])

  releaseClock.update([{ revoked: 0, expires: now + 1000 }])
  assert.deepEqual(clock.pending(), [now + 1000])
  releaseClock.dispose()
  assert.deepEqual(clock.pending(), [])
  clock.advanceTo(now + 2000)
  assert.deepEqual(updates, [now, now])
})
