import test from 'node:test'
import assert from 'node:assert/strict'
import { unavailable } from '../packages/data-contract/index.ts'
import { createViewerQuery } from '../apps/studio/viewer-query.ts'
import { createViewerRuntime } from '../apps/studio/viewer-runtime.ts'

const live = (value) => ({
  ...unavailable('live'),
  status: 'normal',
  value,
  receivedAt: '2026-12-28T00:00:00.000Z',
  sourceSequence: 1,
})
const doc = (id) => ({
  sceneId: id,
  name: id,
  revision: 0,
  nodes: [
    { id: id + '-a', name: id + ' A', bindingId: 'card-a' },
    { id: id + '-b', name: id + ' B', bindingId: 'card-b' },
  ],
  cards: {
    'card-a': { title: 'A', label: '温度', unit: '°C', displayAlias: 'A' },
    'card-b': { title: 'B', label: '温度', unit: '°C', displayAlias: 'B' },
  },
})
const values = (id, a = 24.1, b = 25.1) => ({ [id + '-a']: live(a), [id + '-b']: live(b) })
const deferred = () => {
  let resolve
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}
const snapshot = (stream, readings, id = 1) => stream.emit('snapshot', {
  data: JSON.stringify(readings),
  lastEventId: String(id),
})

function harness(docs) {
  const streams = []
  const timers = new Map()
  const holds = new Map()
  let timerId = 0
  let state
  const runtime = createViewerRuntime({
    api: async (path) => {
      const match = path.match(/^(?:manage\/previews|releases)\/([^/]+)\/manifest$/)
      if (!match) return { ok: true }
      const id = match[1]
      return holds.get(id) ?? docs[id]
    },
    fetch: async (url) => ({
      ok: true,
      status: 200,
      json: async () => url === 'release/manifest.json' ? docs.offline : url === 'release/telemetry.json' ? values('offline') : {},
    }),
    stream: (url) => {
      const listeners = {}
      const stream = {
        url,
        closed: false,
        onerror: null,
        addEventListener(type, callback) { listeners[type] = callback },
        close() { this.closed = true },
        emit(type, event) { listeners[type]?.(event) },
      }
      streams.push(stream)
      return stream
    },
    now: () => Date.UTC(2026, 11, 28, 1),
    setTimeout: (callback) => {
      const id = ++timerId
      timers.set(id, callback)
      return id
    },
    clearTimeout: (id) => timers.delete(id),
    onUpdate: (next) => { state = next },
  })
  return {
    runtime,
    streams,
    timers,
    hold: (id, promise) => holds.set(id, promise),
    state: () => state,
    active: () => streams.filter(stream => !stream.closed),
    runNext: () => {
      const [id, callback] = timers.entries().next().value
      timers.delete(id)
      callback()
    },
  }
}

test('fixed two-device configuration shares one selection across list, detail and scene queries', async () => {
  const h = harness({ fixed: doc('fixed') })
  await h.runtime.open({ id: 'fixed', preview: true })
  snapshot(h.streams[0], values('fixed'))
  h.runtime.select('fixed-b')
  let selected = createViewerQuery(h.state().doc).selection(h.state().selected, h.state().values)
  assert.equal(selected.item.name, 'fixed B')
  assert.equal(selected.reading.value, 25.1)
  h.runtime.select('fixed-a')
  selected = createViewerQuery(h.state().doc).selection(h.state().selected, h.state().values)
  assert.equal(selected.item.name, 'fixed A')
  assert.equal(selected.reading.value, 24.1)
  assert.equal(h.active().length, 1)
  h.runtime.dispose()
})

test('switching pages closes the old stream and ignores late documents, events and selections', async () => {
  const h = harness({ old: doc('old'), held: doc('held'), current: doc('current') })
  const oldGeneration = await h.runtime.open({ id: 'old', preview: true })
  snapshot(h.streams[0], values('old'))
  h.runtime.select('old-b')
  const pending = deferred()
  h.hold('held', pending.promise)
  const heldOpen = h.runtime.open({ id: 'held', preview: true })
  await h.runtime.open({ id: 'current', preview: true })
  pending.resolve(doc('held'))
  await heldOpen
  assert.equal(h.streams[0].closed, true)
  assert.equal(h.state().doc.sceneId, 'current')
  assert.equal(h.state().selected, 'current-a')
  snapshot(h.streams[0], { 'old-a': live(99), 'old-b': live(100) })
  h.runtime.select('old-b', oldGeneration)
  assert.equal(h.state().doc.sceneId, 'current')
  assert.equal(h.state().selected, 'current-a')
  assert.equal(h.state().values['old-a'], undefined)
  assert.equal(h.active().length, 1)
  h.runtime.dispose()
})

test('a delta gap resubscribes once and only the replacement snapshot updates readings', async () => {
  const h = harness({ fixed: doc('fixed') })
  await h.runtime.open({ id: 'fixed', preview: true })
  snapshot(h.streams[0], values('fixed'))
  h.streams[0].emit('delta', { data: JSON.stringify({ 'fixed-a': live(99) }), lastEventId: '3' })
  assert.equal(h.streams.length, 2)
  assert.equal(h.streams[0].closed, true)
  assert.equal(h.active().length, 1)
  h.streams[0].emit('delta', { data: JSON.stringify({ 'fixed-a': live(100) }), lastEventId: '4' })
  assert.equal(h.state().values['fixed-a'], undefined)
  snapshot(h.streams[1], values('fixed', 26.2, 27.3))
  assert.equal(h.state().values['fixed-a'].value, 26.2)
  assert.equal(h.state().message, '通道已连接')
  h.runtime.dispose()
})

test('disconnect clears live values, preserves timestamps and recovers on one retry', async () => {
  const h = harness({ fixed: doc('fixed') })
  await h.runtime.open({ id: 'fixed', preview: true })
  snapshot(h.streams[0], values('fixed'))
  await h.streams[0].onerror()
  assert.equal(h.state().values['fixed-a'].quality, 'offline')
  assert.equal(h.state().values['fixed-a'].value, null)
  assert.equal(h.state().values['fixed-a'].receivedAt, '2026-12-28T00:00:00.000Z')
  assert.equal(h.timers.size, 1)
  h.runNext()
  assert.equal(h.active().length, 1)
  snapshot(h.streams[1], values('fixed', 30.5, 31.5))
  assert.equal(h.state().values['fixed-a'].quality, 'live')
  assert.equal(h.state().values['fixed-a'].value, 30.5)
  h.runtime.dispose()
  assert.equal(h.active().length, 0)
  assert.equal(h.timers.size, 0)
})

test('offline snapshots stay non-realtime and never open an SSE', async () => {
  const h = harness({ offline: doc('offline') })
  await h.runtime.open({ id: 'offline', offline: true })
  assert.equal(h.state().message, '离线快照 · 非实时')
  assert.equal(h.state().selected, 'offline-a')
  assert.equal(h.state().values['offline-a'].quality, 'stale')
  assert.equal(h.streams.length, 0)
  h.runtime.tick()
  assert.equal(h.state().values['offline-a'].quality, 'stale')
  h.runtime.dispose()
})
