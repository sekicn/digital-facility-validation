import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSpaces } from '../apps/studio/spaces.ts'

test('visible groups keep their identity, including same-name branches and empty spaces', () => {
  const groups = ['site', 'building', 'floor', 'room'].map((id, index, ids) => ({
    id, kind: 'group', parentId: ids[index - 1], name: '同名空间',
  }))
  const device = { id: 'device', parentId: 'room' }
  const hotspot = { id: 'hotspot', parentId: 'device', kind: 'hotspot' }
  const sibling = { ...groups[3], id: 'empty' }
  const spaces = buildSpaces([...groups, sibling, device, hotspot])
  assert.deepEqual(spaces.children.get(''), [groups[0]])
  assert.deepEqual(spaces.children.get('floor'), [groups[3], sibling])
  assert.deepEqual(spaces.path('hotspot'), groups)
  const counts = spaces.count([device, hotspot], new Map([['hotspot', ['a', 'b']]]))
  for (const id of ['', ...groups.map(group => group.id)]) {
    assert.deepEqual(counts.get(id), { total: 2, alerts: 1 })
  }
  assert.deepEqual(counts.get('empty'), { total: 0, alerts: 0 })
  assert.equal(spaces.count([device, hotspot], new Map()).get('room').alerts, 0)
})

test('legacy ungrouped objects stay at the root', () => {
  const device = { id: 'legacy' }
  const spaces = buildSpaces([device])
  assert.deepEqual(spaces.path(device.id), [])
  assert.deepEqual(spaces.count([device], new Map()).get(''), { total: 1, alerts: 0 })
})

test('hidden branches contribute neither models nor private bindings to the Viewer', async () => {
  const { viewerScene } = await import('../packages/scene-contract/visibility.ts')
  const scene = {
    nodes: [
      { id: 'child', parentId: 'branch', bindingId: 'private', assetVersionId: 'hidden-model' },
      { id: 'branch', parentId: 'hidden' },
      { id: 'hidden', hidden: true, bindingId: 'shared' },
      { id: 'public', bindingId: 'shared' },
    ],
    bindings: [{ id: 'private' }, { id: 'shared' }],
  }
  const result = viewerScene(scene)
  assert.deepEqual(result.nodes, [scene.nodes[3]])
  assert.deepEqual(result.bindings, [{ id: 'shared' }])
  assert.equal(scene.nodes.length, 4)
})
