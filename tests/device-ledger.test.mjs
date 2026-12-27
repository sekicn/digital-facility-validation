import test from 'node:test'
import assert from 'node:assert/strict'
import { filterDeviceLedger, formatLedgerTime, ledgerReadingValue, summarizeDeviceLedger } from '../apps/studio/device-ledger.ts'

const rows = [
  { id: 'a', name: '机柜 A01', path: '北排 / A 区', alias: 'Rack-A01', bound: true, label: '温度', value: '24.1 °C', quality: 'live', status: 'normal', receivedAt: '2026-12-27T12:00:00.000Z', attention: false },
  { id: 'b', name: '机柜 B01', path: '北排 / B 区', alias: 'Rack-B01', bound: true, label: '温度', value: '—', quality: 'stale', status: 'unknown', receivedAt: '2026-12-27T11:00:00.000Z', attention: true },
  { id: 'c', name: '新阵列 R01C03', path: '北排 / A 区', alias: '', bound: false, label: '未配置', value: '—', quality: 'unmapped', status: 'unknown', receivedAt: null, attention: false },
  { id: 'd', name: '泵 01', path: '泵房', alias: 'Pump-A', bound: true, label: '压力', value: '0.4 MPa', quality: 'live', status: 'critical', receivedAt: '2026-12-27T12:01:00.000Z', attention: true },
]
const filters = extra => ({ query: '', binding: 'all', quality: 'all', ...extra })

test('binding, quality and attention filters are explicit and preserve real rows', () => {
  assert.deepEqual(filterDeviceLedger(rows, filters({ binding: 'unbound' })).map(row => row.id), ['c'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ binding: 'bound', quality: 'live' })).map(row => row.id), ['a', 'd'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ quality: 'stale' })).map(row => row.id), ['b'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ quality: 'attention' })).map(row => row.id), ['b', 'd'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ binding: 'unbound', quality: 'live' })), [])
})

test('search matches full path, object name, public alias and metric without inventing metadata', () => {
  assert.deepEqual(filterDeviceLedger(rows, filters({ query: 'a 区' })).map(row => row.id), ['a', 'c'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ query: 'rack-a' })).map(row => row.id), ['a'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ query: '压力' })).map(row => row.id), ['d'])
  assert.deepEqual(filterDeviceLedger(rows, filters({ query: '序列号' })), [])
})

test('summary distinguishes current scope total and filtered binding/attention counts', () => {
  const filtered = filterDeviceLedger(rows, filters({ path: '', query: '北排' }))
  assert.deepEqual(summarizeDeviceLedger(rows, filtered), {
    scopeTotal: 4, shown: 3, bound: 2, unbound: 1, attention: 1,
  })
  assert.deepEqual(summarizeDeviceLedger(rows, []), { scopeTotal: 4, shown: 0, bound: 0, unbound: 0, attention: 0 })
})

test('display values keep zero and false while missing data stays a dash', () => {
  assert.equal(ledgerReadingValue({ value: 0 }, '°C', 1), '0.0 °C')
  assert.equal(ledgerReadingValue({ value: false }, ''), 'false')
  assert.equal(ledgerReadingValue({ value: null }, 'V'), '—')
  assert.equal(ledgerReadingValue({ value: NaN }, 'V'), '—')
})

test('last receive time distinguishes missing, invalid and actual timestamps', () => {
  assert.equal(formatLedgerTime(null), '尚无接收记录')
  assert.equal(formatLedgerTime('invalid'), '时间无效')
  const actual = '2026-12-27T12:00:00.000Z'
  assert.equal(formatLedgerTime(actual), new Date(actual).toLocaleString('zh-CN', { hour12: false }))
})
