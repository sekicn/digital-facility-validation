import test from 'node:test'
import assert from 'node:assert/strict'
import { parseWorkHistoryQuery, aggregateWorkHistory } from '../apps/server/work-history.mjs'

const input = {
  device: 'rack-a', metric: 'metric-1',
  from: '2027-01-01T00:00:00.000Z', to: '2027-01-01T04:00:00.000Z',
  timeZone: 'Asia/Shanghai', intervalSeconds: '3600', aggregation: 'avg',
}
const sample = (minute, value, extra = {}) => ({
  deviceId: 'A', fieldPath: '/metrics/temperature', time: new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString(), value, ...extra,
})

test('history buckets use real authorized samples, sort out-of-order input, deduplicate and leave gaps null', () => {
  const query = parseWorkHistoryQuery(input)
  assert.equal(query.intervalSeconds, 3600)
  assert.equal(query.timeZone, 'Asia/Shanghai')
  assert.equal(query.fromMs, Date.parse(input.from))
  assert.equal(query.toMs, Date.parse(input.to))
  const result = aggregateWorkHistory({
    query, externalDeviceId: 'A', fieldPath: '/metrics/temperature',
    samples: [
      sample(180, 40), sample(60, 20), sample(60, 20), sample(75, 20), sample(0, 10), sample(300, 99),
      { deviceId: 'private', fieldPath: '/private', time: 'invalid', value: 'private' },
    ],
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.sampleCount, 4)
  assert.equal(result.completeBuckets, 3)
  assert.equal(result.completeness, 0.75)
  assert.deepEqual(result.points.map(point => point.value), [10, 20, null, 40])
  assert.deepEqual(result.points.map(point => point.sampleCount), [1, 2, 0, 1])
  assert.equal(result.points[0].start, input.from)
  assert.equal(result.points[0].end, '2027-01-01T01:00:00.000Z')
  assert.equal(result.points[3].end, input.to)
})

test('avg, min, max and last use unique samples within each UTC interval', () => {
  const samples = [sample(0, 20), sample(5, 10), sample(10, 40), sample(10, 40)]
  for (const [aggregation, expected] of [['avg', 70 / 3], ['min', 10], ['max', 40], ['last', 40]]) {
    const query = parseWorkHistoryQuery({ ...input, to: '2027-01-01T01:00:00.000Z', aggregation })
    const result = aggregateWorkHistory({ query, externalDeviceId: 'A', fieldPath: '/metrics/temperature', samples })
    assert.equal(result.points[0].value, expected)
    assert.equal(result.points[0].sampleCount, 3)
  }
  const query = parseWorkHistoryQuery({ ...input, to: '2027-01-01T01:00:00.000Z' })
  const empty = aggregateWorkHistory({ query, externalDeviceId: 'A', fieldPath: '/metrics/temperature', samples: [] })
  assert.equal(empty.status, 'empty')
  assert.equal(empty.completeness, 0)
  assert.deepEqual(empty.points, [{ start: query.from, end: query.to, value: null, sampleCount: 0 }])
})

test('invalid authorized values and conflicting duplicate timestamps fail closed', () => {
  const query = parseWorkHistoryQuery({ ...input, to: '2027-01-01T01:00:00.000Z' })
  const aggregate = samples => aggregateWorkHistory({ query, externalDeviceId: 'A', fieldPath: '/metrics/temperature', samples })
  for (const samples of [
    [sample(0, 20), sample(0, 21)],
    [sample(0, '20')],
    [{ deviceId: 'A', fieldPath: '/metrics/temperature', time: 'invalid', value: 20 }],
  ]) assert.throws(() => aggregate(samples), error => error.publicCode === 502)
  assert.throws(() => aggregateWorkHistory({ query, externalDeviceId: 'A', fieldPath: '/metrics/temperature', samples: null }), error => error.publicCode === 502)
  assert.throws(() => aggregate(Array.from({ length: 10001 }, (_, index) => sample('0', index))), error => error.publicCode === 502)
})

test('history query is explicit and bounded', () => {
  for (const query of [
    null,
    { ...input, unknown: 'x' },
    { ...input, device: 'internal id' },
    { ...input, metric: '/metrics/temperature' },
    { ...input, from: '2027-01-01T00:00:00' },
    { ...input, to: input.from },
    { ...input, to: '2027-01-09T00:00:00.000Z' },
    { ...input, intervalSeconds: '59' },
    { ...input, to: '2027-01-01T08:33:00.000Z', intervalSeconds: '60' },
    { ...input, timeZone: 'Invalid/Timezone' },
    { ...input, aggregation: 'raw' },
  ]) assert.throws(() => parseWorkHistoryQuery(query), error => error.publicCode === 400, JSON.stringify(query))
  assert.doesNotThrow(() => parseWorkHistoryQuery({ ...input, to: '2027-01-08T00:00:00.000Z', intervalSeconds: '86400' }))
})
