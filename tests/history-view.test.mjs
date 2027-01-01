import test from 'node:test'
import assert from 'node:assert/strict'
import { historyMetricOptions, buildHistoryQuery, historySegments, formatHistoryTime } from '../apps/studio/history-view.ts'

const card = {
  metricRef: 'metric-1', label: '进风温度', unit: '°C', precision: 1, valueType: 'number',
  fields: [
    { id: 'metric-2', label: '瞬时流量', unit: 'm³/h', precision: 0, valueType: 'number' },
    { id: 'metric-3', label: '运行状态', unit: '', valueType: 'string' },
    { id: 'metric-4', label: '未标类型', unit: '°C' },
  ],
}
const points = [
  { start: '2027-01-01T00:00:00.000Z', end: '2027-01-01T01:00:00.000Z', value: 15, sampleCount: 2 },
  { start: '2027-01-01T01:00:00.000Z', end: '2027-01-01T02:00:00.000Z', value: 20, sampleCount: 1 },
  { start: '2027-01-01T02:00:00.000Z', end: '2027-01-01T03:00:00.000Z', value: null, sampleCount: 0 },
  { start: '2027-01-01T03:00:00.000Z', end: '2027-01-01T04:00:00.000Z', value: 40, sampleCount: 1 },
]

test('history entry metrics include only authorized numeric main and additional fields', () => {
  assert.deepEqual(historyMetricOptions(card), [
    { value: 'metric-1', label: '进风温度', unit: '°C', precision: 1 },
    { value: 'metric-2', label: '瞬时流量', unit: 'm³/h', precision: 0 },
  ])
  assert.deepEqual(historyMetricOptions({ ...card, valueType: 'string' }), [
    { value: 'metric-2', label: '瞬时流量', unit: 'm³/h', precision: 0 },
  ])
  assert.deepEqual(historyMetricOptions({ ...card, metricRef: undefined }), [
    { value: 'metric-2', label: '瞬时流量', unit: 'm³/h', precision: 0 },
  ])
})

test('history query uses exact bounded UTC ranges and public parameters', () => {
  const now = Date.parse('2027-01-01T04:00:00.000Z')
  assert.deepEqual(buildHistoryQuery({
    device: 'rack-a', metric: 'metric-1', range: '4h', now,
    timeZone: 'Asia/Shanghai', intervalSeconds: '3600', aggregation: 'avg',
  }), {
    device: 'rack-a', metric: 'metric-1',
    from: '2027-01-01T00:00:00.000Z', to: '2027-01-01T04:00:00.000Z',
    timeZone: 'Asia/Shanghai', intervalSeconds: '3600', aggregation: 'avg',
  })
  assert.equal(buildHistoryQuery({ device: 'rack-a', metric: 'metric-1', range: '24h', now }).from, '2026-12-31T04:00:00.000Z')
  assert.equal(buildHistoryQuery({ device: 'rack-a', metric: 'metric-1', range: '7d', now }).from, '2026-12-25T04:00:00.000Z')
  assert.throws(() => buildHistoryQuery({ device: 'rack-a', metric: 'metric-1', range: '1y', now }))
  assert.throws(() => buildHistoryQuery({ device: 'rack-a', metric: 'metric-1', range: '4h', now, intervalSeconds: '1' }))
  assert.throws(() => buildHistoryQuery({ device: 'rack-a', metric: 'metric-1', range: '4h', now, aggregation: 'raw' }))
})

test('history chart breaks segments at every missing bucket and formats time in the requested zone', () => {
  const segments = historySegments([
    ...points,
    { ...points[2], start: '2027-01-01T04:00:00.000Z', end: '2027-01-01T05:00:00.000Z' },
    { ...points[3], start: '2027-01-01T05:00:00.000Z', end: '2027-01-01T06:00:00.000Z', value: 50 },
  ])
  assert.deepEqual(segments.map(segment => segment.map(point => point.value)), [[15, 20], [40], [50]])
  assert.equal(historySegments([points[2]]).length, 0)
  assert.equal(formatHistoryTime(points[0].start, 'Asia/Shanghai'), '01/01 08:00')
  assert.equal(formatHistoryTime(points[0].start, 'UTC'), '01/01 00:00')
  assert.equal(formatHistoryTime('invalid', 'UTC'), '时间无效')
})
