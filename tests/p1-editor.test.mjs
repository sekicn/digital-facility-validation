import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Box3, Vector3 } from 'three'
import Ajv from 'ajv'
import { layoutSelection } from '../packages/scene-engine/layout.ts'
import { initialScene, schema } from '../packages/scene-contract/index.ts'
import { world } from '../packages/scene-engine/tree.ts'

function model(name, position = [0, 0, 0]) {
  return {
    id: randomUUID(),
    name,
    assetVersionId: randomUUID(),
    bindingId: null,
    position,
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
  }
}
function box(cx, cy, cz, sx = 2, sy = 2, sz = 2) {
  return new Box3(
    new Vector3(cx - sx / 2, cy - sy / 2, cz - sz / 2),
    new Vector3(cx + sx / 2, cy + sy / 2, cz + sz / 2),
  )
}
function apply(nodes, changes) {
  return nodes.map((node) => changes.has(node.id) ? { ...node, position: changes.get(node.id) } : node)
}

test('P1-01 包围盒最小边、中心和最大边对齐不直接修改原文档', () => {
  const nodes = [model('甲', [-2, 0, 0]), model('乙', [4, 2, 0])]
  const boxes = new Map([[nodes[0].id, box(-2, 0, 0)], [nodes[1].id, box(4, 2, 0, 4, 2, 2)]])
  const before = structuredClone(nodes)
  const aligned = apply(nodes, layoutSelection(nodes, boxes, { type: 'align', axis: 0, edge: 'min' }))
  assert.deepEqual(aligned.map((node) => node.position[0]), [-2, -1])
  assert.deepEqual(nodes, before)
  const centered = apply(nodes, layoutSelection(nodes, boxes, { type: 'align', axis: 0, edge: 'center' }))
  assert.deepEqual(centered.map((node) => node.position[0]), [1.5, 1.5])
  const maximum = apply(nodes, layoutSelection(nodes, boxes, { type: 'align', axis: 1, edge: 'max' }))
  assert.deepEqual(maximum.map((node) => node.position[1]), [2, 2])
})

test('P1-01 三对象按中心等距分布并固定首尾', () => {
  const nodes = [model('甲', [0, 0, 0]), model('乙', [2, 0, 0]), model('丙', [9, 0, 0])]
  const boxes = new Map(nodes.map((node) => [node.id, box(node.position[0], 0, 0, node.name === '乙' ? 4 : 2)]))
  const result = apply(nodes, layoutSelection(nodes, boxes, { type: 'distribute', axis: 0 }))
  assert.deepEqual(result.map((node) => node.position[0]), [0, 4.5, 9])
  assert.throws(() => layoutSelection(nodes, new Map([...boxes].slice(0, 2)), { type: 'distribute', axis: 0 }), /至少三个/)
})

test('P1-01 分组内对象按父矩阵换算且父子同时选中只移动父级', () => {
  const group = { ...model('组', [10, 0, 0]), kind: 'group', assetVersionId: null, rotationRadiansXYZ: [0, Math.PI / 2, 0], scale: [2, 2, 2] }
  const child = { ...model('子', [1, 0, 0]), parentId: group.id }
  const other = model('外', [0, 0, 0])
  const nodes = [group, child, other]
  const boxes = new Map([[child.id, box(10, 0, -2)], [other.id, box(0, 0, 0)]])
  const changes = layoutSelection(nodes, boxes, { type: 'align', axis: 2, edge: 'center' })
  const result = apply(nodes, changes)
  const beforeWorld = new Vector3().setFromMatrixPosition(world(child, nodes))
  const afterWorld = new Vector3().setFromMatrixPosition(world(result.find((node) => node.id === child.id), result))
  assert.ok(Math.abs(afterWorld.z - beforeWorld.z - 1) < 1e-9)
  assert.ok(Math.abs(afterWorld.x - beforeWorld.x) < 1e-9)
  const both = layoutSelection(nodes, new Map([[group.id, box(10, 0, -2)], [child.id, box(10, 0, -2)]]), { type: 'align', axis: 2, edge: 'center' })
  assert.equal(both.size, 0)
})

test('P1-01 锁定、缺失和无效包围盒给出可定位错误', () => {
  const locked = model('锁定')
  locked.locked = true
  const other = model('其他', [3, 0, 0])
  assert.throws(() => layoutSelection([locked, other], new Map([[locked.id, box(0, 0, 0)], [other.id, box(3, 0, 0)]]), { type: 'align', axis: 0, edge: 'min' }), /锁定/)
  assert.throws(() => layoutSelection([other], new Map(), { type: 'align', axis: 0, edge: 'min' }), /至少两个.*包围盒/)
  assert.throws(() => layoutSelection([other], new Map([[other.id, new Box3()]]), { type: 'align', axis: 0, edge: 'min' }), /至少两个.*包围盒/)
})

test('P1-01 Scene v1 可选相机书签通过 Schema，名称与数量受限', () => {
  const validate = new Ajv({ strict: true }).compile(schema)
  const scene = initialScene()
  scene.cameraBookmarks = [{ id: randomUUID(), name: '北侧巡检', eye: [6, 5, 8], target: [0, 1, 0] }]
  assert.equal(validate(scene), true, JSON.stringify(validate.errors))
  assert.deepEqual(scene.defaultCamera, { eye: [6, 5, 8], target: [0, 1, 0] })
  scene.cameraBookmarks = Array.from({ length: 9 }, (_, index) => ({ id: randomUUID(), name: '视角' + index, eye: [1, 2, 3], target: [0, 0, 0] }))
  assert.equal(validate(scene), false)
  scene.cameraBookmarks = [{ id: randomUUID(), name: '<script>', eye: [1, 2, 3], target: [0, 0, 0] }]
  assert.equal(validate(scene), false)
})
