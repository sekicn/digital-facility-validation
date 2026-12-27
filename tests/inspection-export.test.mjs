import test from 'node:test'
import assert from 'node:assert/strict'
import { createInspectionCsv, csvCell, inspectionCsvFilename, scopeInspectionEvents } from '../apps/studio/inspection-export.ts'

function reading(status, quality, value, observedAt = null, receivedAt = null, reason = '') {
  return { status, quality, value, observedAt, receivedAt, sourceSequence: null, reason }
}

test('CSV contains a truthful scoped summary and actual values, units, quality, causes and distinct timestamps', () => {
  const exportedAt = '2026-12-27T12:00:00.000Z'
  const observedAt = '2026-12-27T11:55:00.000Z'
  const receivedAt = '2026-12-27T11:55:01.000Z'
  const csv = createInspectionCsv({
    sceneName: '医院一层', scope: '一层 / ICU', filter: '显示范围=仅异常', exportedAt,
    events: [{
      path: '一层 / ICU', name: '输液泵 01', sourceUrl: 'https://secret.example', token: 'do-not-export',
      issues: [
        { label: '温度', unit: '°C', precision: 1, cause: '越限 · ≥ 40 °C', value: reading('critical', 'live', 41.8, observedAt, receivedAt, '≥ 40 °C') },
        { label: '转速', unit: 'rpm', cause: '无数据', value: reading('unknown', 'no_data', null) },
      ],
    }, {
      path: '一层', name: '离线设备', issues: [
        { label: '压力', unit: 'MPa', cause: '离线', value: reading('unknown', 'offline', null, observedAt, receivedAt) },
      ],
    }],
  })
  assert.ok(csv.startsWith('\uFEFF'))
  assert.match(csv, /医院一层/)
  assert.match(csv, /一层 \/ ICU/)
  assert.match(csv, /异常对象数","2/)
  assert.match(csv, /异常指标数","3/)
  assert.match(csv, /41.8","°C"/)
  assert.match(csv, /无数据","rpm"/)
  assert.match(csv, /失联","MPa"/)
  assert.match(csv, /采集时间","接收时间","原因/)
  assert.ok(csv.includes(new Date(observedAt).toLocaleString('zh-CN', { hour12: false })))
  assert.ok(csv.includes(new Date(receivedAt).toLocaleString('zh-CN', { hour12: false })))
  assert.ok(csv.includes(new Date(exportedAt).toLocaleString('zh-CN', { hour12: false })))
  assert.doesNotMatch(csv, /secret\.example|do-not-export/)
  assert.match(csv, /当前截面/)
})

test('empty scope exports a real zero-count summary without inventing an anomaly row', () => {
  const csv = createInspectionCsv({ sceneName: '园区', scope: '全部空间', filter: '无', exportedAt: '2026-12-27T12:00:00.000Z', events: [] })
  assert.match(csv, /异常对象数","0/)
  assert.match(csv, /异常指标数","0/)
  assert.match(csv, /当前范围无异常/)
  assert.match(csv, /空间路径","对象","指标/)
  assert.equal(csv.includes('模拟设备'), false)
})

test('CSV escaping prevents formula injection while preserving real negative numbers, quotes and commas', () => {
  for (const dangerous of ['=1+1', ' +SUM(A1:A2)', '-2+3', '@cmd', '\n=1+1']) {
    assert.ok(csvCell(dangerous).startsWith('"\''), dangerous)
  }
  assert.equal(csvCell(-2.5), '"-2.5"')
  assert.equal(csvCell('a,"b"'), '"a,""b"""')
  assert.equal(csvCell('普通文本'), '"普通文本"')
})

test('Chinese filenames are filesystem-safe and timestamped', () => {
  const name = inspectionCsvFilename('医院/一层', '2026-12-27T01:02:03.000Z')
  assert.match(name, /^现场巡检快照_医院_一层_\d{8}_\d{6}\.csv$/)
  assert.equal(inspectionCsvFilename('<>', '2026-12-27T01:02:03.000Z').includes('场景'), true)
})

test('scope filtering excludes objects outside the authorized current scope before prioritizing', () => {
  const events = [
    { node: { id: 'visible', name: '普通告警' }, issues: [{ value: reading('warning', 'live', 2) }] },
    { node: { id: 'hidden', name: '隐藏严重' }, issues: [{ value: reading('critical', 'live', 3) }] },
    { node: { id: 'other', name: '其他严重' }, issues: [{ value: reading('critical', 'live', 4) }] },
  ]
  const scoped = scopeInspectionEvents(events, new Set(['visible', 'other']))
  assert.deepEqual(scoped.map(event => event.node.id), ['other', 'visible'])
  assert.equal(scoped.some(event => event.node.id === 'hidden'), false)
})
