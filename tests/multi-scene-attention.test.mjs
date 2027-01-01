import test from 'node:test'
import assert from 'node:assert/strict'
import { unavailable } from '../packages/data-contract/index.ts'
import { buildMultiSceneAttention, filterMultiSceneDevices } from '../apps/studio/multi-scene-attention.ts'

const live = (value, extra = {}) => ({
  quality: 'live', status: 'normal', value, observedAt: null,
  receivedAt: '2027-01-01T00:00:00.000Z', sourceSequence: 1, reason: '', ...extra,
})
const doc = {
  sceneId: 'floor-a',
  nodes: [
    { id: 'node-a', name: '机柜 A', bindingId: 'rack-a' },
    { id: 'node-b', name: '列头柜', bindingId: 'rack-b' },
    { id: 'duct', name: '风道', bindingId: 'duct' },
    { id: 'hidden', name: '未授权机柜', bindingId: 'hidden', hidden: true },
  ],
  cards: {
    'rack-a': { title: '机柜 A', displayAlias: '机柜 A', label: '温度', unit: '°C', precision: 1, fields: [] },
    'rack-b': { title: '列头柜', displayAlias: '列头柜', label: '温度', unit: '°C', precision: 1, fields: [] },
    duct: { title: '风道温度', displayAlias: '风道温度', label: '回风', unit: '°C', precision: 1, fields: [{ label: '瞬时流量', unit: 'm³/h', precision: 1 }] },
  },
  multiScene: {
    locations: [
      { deviceRef: 'rack-a', sceneRef: 'floor-a', nodeRef: 'node-a' },
      { deviceRef: 'rack-b', sceneRef: 'floor-b', nodeRef: 'node-b' },
    ],
  },
}
const values = {
  'rack-a': live(24.1),
  'rack-b': live(66.9, { status: 'critical', comparison: { op: 'gte', operand: 35 } }),
  duct: live(32.4, { fields: [unavailable('no_data')] }),
  hidden: live(99, { status: 'critical' }),
  unauthorized: live(100, { status: 'critical' }),
}
const pages = [
  { id: 'overview', name: '一层', widgets: [{ sceneRef: 'floor-a' }] },
  { id: 'second', name: '二层', widgets: [{ sceneRef: 'floor-b' }] },
]

test('directory preserves current threshold and quality events without unauthorized devices', () => {
  const directory = buildMultiSceneAttention(doc, values, pages)
  assert.deepEqual(directory.map(item => item.id), ['rack-a', 'rack-b', 'duct'])
  const critical = directory.find(item => item.id === 'rack-b')
  assert.equal(critical.event.issues[0].value.status, 'critical')
  assert.match(critical.event.issues[0].measurement, /66\.9 °C ≥ 35\.0 °C/)
  const noModel = directory.find(item => item.id === 'duct')
  assert.equal(noModel.location, undefined)
  assert.equal(noModel.floor, undefined)
  assert.equal(noModel.event.issues[0].value.quality, 'no_data')
  assert.match(noModel.measurement, /32\.4/)
})

test('cross-floor authorized cards join the current attention query outside the entry scene', () => {
  const entryScene = { ...doc, nodes: doc.nodes.filter(node => node.id !== 'node-b') }
  const directory = buildMultiSceneAttention(entryScene, values, pages)
  assert.equal(directory.find(item => item.id === 'rack-b').event.issues[0].value.status, 'critical')
  assert.equal(directory.filter(item => item.event).length, 2)
  assert.equal(directory.find(item => item.id === 'hidden'), undefined)
})

test('stale quality keeps its real cause in the authorized current directory', () => {
  const stale = unavailable('stale', '已超过读数有效期')
  const directory = buildMultiSceneAttention(doc, { ...values, 'rack-a': stale }, pages)
  const issue = directory.find(item => item.id === 'rack-a').event.issues[0]
  assert.equal(issue.value.quality, 'stale')
  assert.match(issue.cause, /过期 · 已超过读数有效期/)
})

test('explicit filters distinguish all devices and current attention by text and floor', () => {
  const directory = buildMultiSceneAttention(doc, values, pages)
  assert.equal(filterMultiSceneDevices(directory, '', false).length, 3)
  assert.equal(filterMultiSceneDevices(directory, '', true).length, 2)
  assert.deepEqual(filterMultiSceneDevices(directory, '二层', true).map(item => item.id), ['rack-b'])
  assert.deepEqual(filterMultiSceneDevices(directory, '风道', true).map(item => item.id), ['duct'])
  assert.equal(filterMultiSceneDevices(directory, '列头柜', false).length, 1)
  assert.equal(filterMultiSceneDevices(directory, '不存在', true).length, 0)
})
