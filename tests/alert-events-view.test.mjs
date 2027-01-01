import test from 'node:test'
import assert from 'node:assert/strict'
import { projectAlertEventView } from '../apps/studio/alert-events-view.ts'

const devices = [
  { id: 'rack-a', name: '一层机柜' },
  { id: 'rack-b', name: '二层机柜' },
  { id: 'duct', name: '风道温度' },
]
const event = (key, deviceRef, extra = {}) => ({
  source: 'source-1', key, deviceRef, occurredAt: '2027-01-01T00:00:00.000Z', changedAt: '2027-01-01T00:10:00.000Z',
  severity: 'critical', state: 'active', location: { sceneRef: null, nodeRef: null, label: '位置未配置' }, ...extra,
})
const body = {
  schema: 'work-alert-events@1',
  sources: [{ source: 'source-1', quality: 'live', lastSuccessAt: '2027-01-01T00:12:00.000Z', reason: '' }],
  deviceCount: 2,
  eventCount: 3,
  events: [event('a-1', 'rack-a'), event('a-2', 'rack-a', { severity: 'warning' }), event('b-1', 'rack-b')],
}

test('view maps public devices, event keys and source sync without internal fields', () => {
  const view = projectAlertEventView(body, devices)
  assert.equal(view.events[0].name, '一层机柜')
  assert.equal(view.events.filter(event => event.deviceRef === 'rack-a').length, 2)
  assert.equal(view.eventCount, 3)
  assert.equal(view.deviceCount, 2)
  assert.equal(view.status, 'live')
  assert.equal(view.sources[0].lastSuccessLabel.includes('2027'), true)
  assert.equal(view.events.some(event => 'sourceUrl' in event || 'internalId' in event || 'token' in event), false)
  assert.equal(projectAlertEventView(body, devices, 'a-2').events.length, 1)
  assert.equal(projectAlertEventView(body, devices, 'source-1').events.length, 3)
  assert.equal(projectAlertEventView(body, devices, '不存在').events.length, 0)
})

test('true empty, unavailable payload and stale cached events remain distinct', () => {
  const empty = projectAlertEventView({ ...body, eventCount: 0, deviceCount: 0, events: [] }, devices)
  assert.equal(empty.status, 'empty')
  const unavailable = projectAlertEventView({ ...body, sources: [{ source: 'source-1', quality: 'unavailable', lastSuccessAt: null, reason: '上游未提供活动事件' }], eventCount: 0, deviceCount: 0, events: [] }, devices)
  assert.equal(unavailable.status, 'unavailable')
  assert.equal(unavailable.sources[0].lastSuccessLabel, '尚无接收记录')
  const stale = projectAlertEventView({ ...body, sources: [{ source: 'source-1', quality: 'stale', lastSuccessAt: '2027-01-01T00:12:00.000Z', reason: 'HTTP 429' }] }, devices)
  assert.equal(stale.status, 'stale')
  assert.equal(stale.events.length, 3)
})
