import test from 'node:test'
import assert from 'node:assert/strict'
import { unavailable } from '../packages/data-contract/index.ts'
import { buildMultiSceneAttention, buildMultiSceneInspection } from '../apps/studio/multi-scene-attention.ts'
import { inspectionIndex } from '../apps/studio/inspection.ts'

const live = (value, status = 'normal') => ({
  quality: 'live', status, value, observedAt: null, receivedAt: '2027-01-01T00:00:00.000Z', sourceSequence: 1, reason: '',
})
const doc = {
  sceneId: 'floor-a',
  nodes: [
    { id: 'node-a', name: '机柜 A', bindingId: 'rack-a' },
    { id: 'duct-group', name: '风道', kind: 'group', bindingId: 'duct' },
    { id: 'hidden', name: '隐藏设备', bindingId: 'hidden', hidden: true },
  ],
  cards: {
    'rack-a': { title: '机柜 A', label: '温度', unit: '°C', precision: 1, fields: [] },
    'rack-b': { title: '机柜 B', label: '温度', unit: '°C', precision: 1, fields: [] },
    duct: { title: '风道温度', label: '回风', unit: '°C', precision: 1, fields: [{ label: '流量', unit: 'm³/h' }] },
  },
  multiScene: {
    locations: [
      { deviceRef: 'rack-a', sceneRef: 'floor-a', nodeRef: 'node-a' },
      { deviceRef: 'rack-b', sceneRef: 'floor-b', nodeRef: 'node-b' },
    ],
  },
}
const pages = [
  { id: 'overview', name: '一层', widgets: [{ sceneRef: 'floor-a' }] },
  { id: 'second', name: '二层', widgets: [{ sceneRef: 'floor-b' }] },
]
const values = {
  'rack-a': live(39.5, 'warning'),
  'rack-b': live(66.9, 'critical'),
  duct: { ...live(32.4), fields: [live(128)] },
  hidden: live(99, 'critical'),
}

test('multi-scene inspection reuses severity priority and includes authorized no-model quality events only', () => {
  const withMissing = { ...values, duct: { ...values.duct, fields: [unavailable('no_data')] } }
  const queue = buildMultiSceneInspection(buildMultiSceneAttention(doc, withMissing, pages))
  assert.deepEqual(queue.map(item => item.id), ['rack-b', 'rack-a', 'duct'])
  assert.equal(queue[0].event.issues[0].value.status, 'critical')
  assert.equal(queue[1].event.issues[0].value.status, 'warning')
  assert.equal(queue[2].location, undefined)
  assert.equal(queue[2].event.issues[0].value.quality, 'no_data')
  assert.equal(queue.some(item => item.id === 'hidden'), false)
})

test('multi-scene inspection navigation clamps at both ends and follows an id across reorder', () => {
  const queue = buildMultiSceneInspection(buildMultiSceneAttention(doc, values, pages))
  assert.equal(inspectionIndex(queue, 'rack-b', 0, -1), 0)
  assert.equal(inspectionIndex(queue, 'rack-b', 0, 1), 1)
  assert.equal(inspectionIndex(queue, 'rack-a', 0, 1), 1)
  assert.equal(inspectionIndex(queue, 'rack-a', 0, -1), 0)
  const reordered = [...queue].reverse()
  assert.equal(inspectionIndex(reordered, 'rack-b', 0), 1)
})

test('empty and recovered queues require an explicit continuation choice', () => {
  const normal = Object.fromEntries(Object.entries(values).map(([id, reading]) => [id, { ...reading, status: 'normal' }]))
  const empty = buildMultiSceneInspection(buildMultiSceneAttention(doc, normal, pages))
  assert.deepEqual(empty, [])
  assert.equal(inspectionIndex(empty, 'rack-b', 0), -1)
  const remaining = buildMultiSceneInspection(buildMultiSceneAttention(doc, { ...values, 'rack-b': live(20) }, pages))
  assert.equal(remaining.some(item => item.id === 'rack-b'), false)
  assert.equal(remaining[inspectionIndex(remaining, 'rack-b', 1)].id, 'rack-a')
})
