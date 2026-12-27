import test from 'node:test'
import assert from 'node:assert/strict'
import { unavailable } from '../packages/data-contract/index.ts'
import { createViewerQuery, viewerEventLabel, viewerStatusLabel } from '../apps/studio/viewer-query.ts'

const nodes = [
  { id: 'site', kind: 'group', name: '园区' },
  { id: 'floor', kind: 'group', name: '二层', parentId: 'site' },
  { id: 'room', kind: 'group', name: '机房', parentId: 'floor' },
  { id: 'empty', kind: 'group', name: '空置空间', parentId: 'floor' },
  { id: 'a', name: '机柜 A', parentId: 'room', bindingId: 'card-a' },
  { id: 'b', name: '机柜 B', parentId: 'room', bindingId: 'card-b' },
  { id: 'c', name: '未绑定 C', parentId: 'room', bindingId: null },
  { id: 'hotspot', kind: 'hotspot', name: 'A 热点', parentId: 'a', inherit: true, bindingId: null },
  { id: 'stale', name: '过期设备', parentId: 'room', bindingId: 'card-a' },
  { id: 'waiting', name: '等待设备', parentId: 'room', bindingId: 'card-a' },
  { id: 'hidden', kind: 'group', name: '隐藏分支', parentId: 'room', hidden: true },
  { id: 'hidden-child', name: '隐藏机柜', parentId: 'hidden', bindingId: 'card-b' },
]
const doc = {
  nodes,
  cards: {
    'card-a': { title: '机柜 A', label: '温度', unit: '°C', precision: 1, displayAlias: 'A', fields: [{ label: '湿度', unit: '%', precision: 0 }] },
    'card-b': { title: '机柜 B', label: '温度', unit: '°C', precision: 1, displayAlias: 'B', fields: [{ label: '湿度', unit: '%', precision: 0 }] },
  },
}
const live = (value, extra = {}) => ({ ...unavailable('live'), status: 'normal', value, ...extra })
const values = {
  a: live(24.1, { fields: [live(48)] }),
  b: live(39.5, {
    status: 'critical',
    comparison: { op: 'gte', operand: 35 },
    fields: [unavailable('no_data')],
  }),
  c: live(99, { status: 'critical' }),
  hotspot: live(26, { status: 'warning', fields: [live(50)] }),
  stale: unavailable('stale', '上游中断'),
  'hidden-child': live(88, { status: 'critical' }),
}

test('selection resolves primary and additional readings, inherited hotspots and unmapped clearing', () => {
  const query = createViewerQuery(doc)
  const a = query.selection('a', values)
  assert.equal(a.item, nodes[4])
  assert.equal(a.card, doc.cards['card-a'])
  assert.equal(a.reading.value, 24.1)
  assert.equal(a.reading.fields[0].value, 48)

  const hotspot = query.selection('hotspot', values)
  assert.equal(query.bindingId(nodes[7]), 'card-a')
  assert.equal(hotspot.card, doc.cards['card-a'])
  assert.equal(hotspot.reading.value, 26)
  assert.equal(hotspot.reading.fields[0].value, 50)

  const unmapped = query.selection('c', values)
  assert.equal(unmapped.card, undefined)
  assert.equal(unmapped.reading.quality, 'unmapped')
  assert.equal(unmapped.reading.value, null, '未绑定对象不得保留上一设备读数')
  assert.equal(query.selection('', values).item, undefined)
  assert.equal(query.selection('', values).reading.quality, 'unmapped')
  assert.equal(query.selection('waiting', values).reading.quality, 'loading')
})

test('space scope preserves stable paths, children and hidden ancestor filtering', () => {
  const query = createViewerQuery(doc)
  assert.equal(query.visibleNodes.some(node => node.id === 'hidden' || node.id === 'hidden-child'), false)
  assert.deepEqual(query.scope('floor').trail.map(node => node.id), ['site', 'floor'])
  assert.deepEqual(query.scope('floor').children.map(node => node.id), ['room', 'empty'])
  assert.equal(query.scope('floor').label, '园区 / 二层')
  assert.equal(query.scope('').label, '全部空间')
  assert.deepEqual(query.scope('').children.map(node => node.id), ['site'])
  assert.equal(query.groupPath(nodes[4]), '园区 / 二层 / 机房')
  assert.equal(query.inGroup(nodes[7], 'floor'), true)
  assert.equal(query.inGroup(nodes[4], 'empty'), false)
})

test('attention keeps primary and supplemental issues, ordering and visible bound nodes only', () => {
  const query = createViewerQuery(doc)
  const events = query.attention(values)
  assert.deepEqual(events.map(event => event.node.id), ['b', 'hotspot', 'stale'])
  assert.deepEqual(events[0].issues.map(issue => issue.label), ['温度', '湿度'])
  assert.equal(events[0].issues[0].measurement, '39.5 °C ≥ 35.0 °C')
  assert.equal(events[0].issues[0].cause, '越限')
  assert.equal(events[0].issues[1].measurement, '—')
  assert.equal(events[0].issues[1].cause, '无数据')
  assert.equal(events[1].issues[0].cause, '告警')
  assert.equal(events[2].issues[0].cause, '过期 · 上游中断')
  assert.equal(events.some(event => event.node.id === 'c' || event.node.id === 'hidden-child'), false)
})

test('classic status and event labels stay unchanged', () => {
  assert.equal(viewerStatusLabel(live(1)), '正常')
  assert.equal(viewerStatusLabel(live(2, { status: 'warning' })), '告警')
  assert.equal(viewerStatusLabel(live(3, { status: 'critical' })), '越限')
  assert.equal(viewerStatusLabel(unavailable('stale')), '未知')
  assert.equal(viewerEventLabel(unavailable('offline')), '离线')
})
