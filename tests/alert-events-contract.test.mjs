import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeAlertEvents } from '../apps/server/alert-events.mjs'

const now = Date.parse('2027-01-01T01:00:00.000Z')
const location = (sceneRef, nodeRef, label) => ({ sceneRef, nodeRef, label })
const devices = {
  A: { deviceRef: 'rack-a', location: location('floor-a', 'node-a', '一层') },
  B: { deviceRef: 'rack-b', location: location('floor-b', 'node-b', '二层') },
  C: { deviceRef: 'duct', location: location(null, null, '位置未配置') },
}
const event = (key, deviceId, changedAt, extra = {}) => ({
  key, deviceId, occurredAt: '2027-01-01T00:00:00.000Z', changedAt,
  severity: 'critical', state: 'active', ...extra,
})

test('alert events deduplicate by event key, preserve separate events and public locations', () => {
  const events = mergeAlertEvents([
    event('a-1', 'A', '2027-01-01T00:10:00.000Z'),
    event('a-1', 'A', '2027-01-01T00:20:00.000Z', { severity: 'warning' }),
    event('a-1', 'A', '2027-01-01T00:15:00.000Z', { severity: 'info' }),
    event('a-2', 'A', '2027-01-01T00:25:00.000Z'),
    event('b-1', 'B', '2027-01-01T00:26:00.000Z'),
    event('c-1', 'C', '2027-01-01T00:27:00.000Z'),
    event('private-1', 'D', '2027-01-01T00:28:00.000Z'),
    event('a-2', 'A', '2027-01-01T00:29:00.000Z', { state: 'cleared' }),
  ], devices, now)
  assert.deepEqual(events.map(item => item.key), ['c-1', 'b-1', 'a-1'])
  assert.equal(new Set(events.map(item => item.deviceRef)).size, 3)
  assert.equal(events[0].location.label, '位置未配置')
  assert.equal(events[1].deviceRef, 'rack-b')
  assert.equal(events[2].severity, 'warning')
  assert.equal(events[2].location.sceneRef, 'floor-a')
  assert.equal(events.some(item => item.key === 'private-1'), false)
  assert.equal(events.some(item => item.key === 'a-2'), false)
  assert.ok(events.every(item => !('internalId' in item) && !('sourceUrl' in item) && !('token' in item)))
})

test('invalid authorized event contracts fail while unauthorized payloads stay excluded', () => {
  const valid = event('a-1', 'A', '2027-01-01T00:20:00.000Z')
  const invalid = [
    { ...valid, key: '' }, { ...valid, key: 1 }, { ...valid, key: 'x'.repeat(129) },
    { ...valid, deviceId: 1 }, { ...valid, occurredAt: 'bad' }, { ...valid, changedAt: 'bad' },
    { ...valid, changedAt: '2019-12-31T23:00:00.000Z' },
    { ...valid, changedAt: '2027-01-01T01:01:00.000Z' },
    { ...valid, severity: 'unknown' }, { ...valid, state: 'acknowledged' },
    null, 'event',
  ]
  for (const input of invalid) assert.throws(() => mergeAlertEvents([input], devices, now), /事件契约/)
  assert.deepEqual(mergeAlertEvents([{ ...valid, deviceId: 'private', severity: 'unknown' }], devices, now), [])
})

test('empty and unavailable event input has no fabricated active events', () => {
  assert.deepEqual(mergeAlertEvents([], devices, now), [])
  assert.throws(() => mergeAlertEvents({}, devices, now), /事件契约/)
})
