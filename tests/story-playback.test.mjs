import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Ajv from 'ajv'
import { initialScene, schema } from '../packages/scene-contract/index.ts'
import { createStoryPlayback, createTerminalPlayback, storyDwellSeconds } from '../apps/studio/story-playback.ts'

function fakeClock() {
  let current = 0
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
    advanceBy(duration) {
      const target = current + duration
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
    pending() {
      return [...tasks.values()].map(task => task.at).sort((a, b) => a - b)
    },
  }
}

function player(clock) {
  const stations = []
  const states = []
  const playback = createStoryPlayback(clock.driver, {
    onStation: index => stations.push(index),
    onState: state => states.push(state),
  })
  return { playback, stations, states }
}

test('G3-2 terminal dwell starts on arrival and wraps independently of classic playback', () => {
  const clock = fakeClock()
  const visits = []
  let arrive
  const playback = createTerminalPlayback(clock.driver, [{ dwellSeconds: 2 }, { dwellSeconds: 5 }], (index, done) => {
    visits.push(index)
    arrive = done
  })
  playback.start()
  clock.advanceBy(800)
  arrive()
  clock.advanceBy(1999)
  assert.deepEqual(visits, [0])
  clock.advanceBy(1)
  arrive()
  clock.advanceBy(5000)
  assert.deepEqual(visits, [0, 1, 0])
  playback.interact(true)
  arrive()
  clock.advanceBy(30000)
  assert.deepEqual(clock.pending(), [])
  assert.deepEqual(visits, [0, 1, 0])
  playback.interact(false)
  clock.advanceBy(9000)
  playback.interact(false)
  clock.advanceBy(9999)
  assert.equal(visits.length, 3)
  clock.advanceBy(1)
  assert.deepEqual(visits, [0, 1, 0, 0])
  arrive()
  assert.equal(clock.pending().length, 1)
  playback.dispose()
  assert.deepEqual(clock.pending(), [])
  clock.advanceBy(60000)
  assert.equal(visits.length, 4)
})

test('G3-2 no repeating timer for one remaining station and no restart after disposal', () => {
  const clock = fakeClock()
  let visits = 0
  const playback = createTerminalPlayback(clock.driver, [{}], (_, done) => {
    visits++
    done()
  })
  playback.start()
  assert.deepEqual(clock.pending(), [])
  playback.interact(false)
  playback.dispose()
  clock.advanceBy(20000)
  assert.equal(visits, 1)
  assert.deepEqual(clock.pending(), [])
})

test('Scene v1 老书签保持兼容，讲解与停留字段进入同一 Schema', () => {
  const validate = new Ajv({ strict: true }).compile(schema)
  const scene = initialScene()
  const bookmark = { id: randomUUID(), name: '泵组汇报', eye: [6, 5, 8], target: [0, 1, 0] }
  scene.cameraBookmarks = [bookmark]
  assert.equal(validate(scene), true, JSON.stringify(validate.errors))
  scene.cameraBookmarks = [{ ...bookmark, description: '先看出口压力，再看泵组告警。', dwellSeconds: 8 }]
  assert.equal(validate(scene), true, JSON.stringify(validate.errors))
  for (const invalid of [{ dwellSeconds: 1 }, { dwellSeconds: 61 }, { description: '<script>' }, { description: 'x'.repeat(241) }]) {
    scene.cameraBookmarks = [{ ...bookmark, ...invalid }]
    assert.equal(validate(scene), false, JSON.stringify(invalid))
  }
})

test('旧数据和无效停留值使用默认 5 秒，合法值保持', () => {
  assert.equal(storyDwellSeconds({}), 5)
  assert.equal(storyDwellSeconds({ dwellSeconds: 2 }), 2)
  assert.equal(storyDwellSeconds({ dwellSeconds: 60 }), 60)
  for (const dwellSeconds of [undefined, null, 0, 1, 61, 2.5, NaN, Infinity]) {
    assert.equal(storyDwellSeconds({ dwellSeconds }), 5)
  }
})

test('自动演示依次切站，准确停留并在末站停止', () => {
  const clock = fakeClock()
  const { playback, stations, states } = player(clock)
  assert.equal(playback.start([{ dwellSeconds: 2 }, { dwellSeconds: 3 }, {}]), true)
  assert.deepEqual(stations, [0])
  assert.deepEqual(clock.pending(), [2000])
  clock.advanceBy(1999)
  assert.deepEqual(stations, [0])
  clock.advanceBy(1)
  assert.deepEqual(stations, [0, 1])
  assert.deepEqual(clock.pending(), [5000])
  clock.advanceBy(3000)
  assert.deepEqual(stations, [0, 1, 2])
  assert.equal(states.at(-1).status, 'playing')
  assert.equal(states.at(-1).remainingMs, 5000)
  clock.advanceBy(5000)
  assert.deepEqual(stations, [0, 1, 2])
  assert.deepEqual(states.at(-1), { status: 'completed', index: 2, remainingMs: 0 })
  assert.deepEqual(clock.pending(), [])
  clock.advanceBy(60000)
  assert.deepEqual(stations, [0, 1, 2])
})

test('暂停冻结剩余时间，继续后从剩余时间切站', () => {
  const clock = fakeClock()
  const { playback, stations, states } = player(clock)
  playback.start([{ dwellSeconds: 2 }, { dwellSeconds: 4 }])
  clock.advanceBy(1000)
  playback.pause()
  assert.deepEqual(states.at(-1), { status: 'paused', index: 0, remainingMs: 1000 })
  assert.deepEqual(clock.pending(), [])
  clock.advanceBy(10000)
  assert.deepEqual(stations, [0])
  playback.resume()
  assert.deepEqual(clock.pending(), [12000])
  clock.advanceBy(999)
  assert.deepEqual(stations, [0])
  clock.advanceBy(1)
  assert.deepEqual(stations, [0, 1])
  assert.equal(states.at(-1).status, 'playing')
})

test('手动前后切站保持暂停或重置播放中的本站停留', () => {
  const clock = fakeClock()
  const { playback, stations, states } = player(clock)
  playback.start([{ dwellSeconds: 2 }, { dwellSeconds: 4 }, { dwellSeconds: 6 }])
  playback.pause()
  playback.go(1)
  assert.deepEqual(stations, [0, 1])
  assert.deepEqual(states.at(-1), { status: 'paused', index: 1, remainingMs: 4000 })
  assert.deepEqual(clock.pending(), [])
  playback.resume()
  clock.advanceBy(1000)
  playback.go(2)
  assert.deepEqual(clock.pending(), [7000])
  clock.advanceBy(5999)
  assert.equal(states.at(-1).status, 'playing')
  clock.advanceBy(1)
  assert.equal(states.at(-1).status, 'completed')
  playback.go(0)
  assert.deepEqual(states.at(-1), { status: 'paused', index: 0, remainingMs: 2000 })
  assert.deepEqual(clock.pending(), [])
})

test('退出与销毁清理计时器，空路线不会启动', () => {
  const clock = fakeClock()
  const { playback, stations, states } = player(clock)
  assert.equal(playback.start([]), false)
  assert.deepEqual(stations, [])
  assert.deepEqual(clock.pending(), [])
  playback.start([{ dwellSeconds: 2 }, { dwellSeconds: 4 }])
  playback.stop()
  assert.deepEqual(states.at(-1), { status: 'idle', index: 0, remainingMs: 0 })
  assert.deepEqual(clock.pending(), [])
  clock.advanceBy(10000)
  assert.deepEqual(stations, [0])
  playback.start([{ dwellSeconds: 2 }])
  assert.deepEqual(clock.pending(), [12000])
  playback.dispose()
  assert.deepEqual(clock.pending(), [])
  clock.advanceBy(10000)
  assert.deepEqual(stations, [0, 0])
})
