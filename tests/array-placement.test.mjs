import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canArrayOn, planArrayPlacement } from '../apps/studio/array-placement.ts'
import { createApp } from '../apps/server/index.mjs'

function model(id, name = id, extra = {}) {
  return {
    id, name, assetVersionId: 'asset', bindingId: null,
    position: [1, 1, 1], rotationRadiansXYZ: [0.1, 0.2, 0.3], scale: [1, 2, 1], ...extra,
  }
}
function fixture() {
  return {
    nodes: [
      { id: 'parent', name: '北排', kind: 'group', assetVersionId: null, bindingId: null, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] },
      model('source', '机柜', { parentId: 'parent', bindingId: 'source-binding' }),
    ],
    bindings: [{ id: 'source-binding', externalDeviceId: 'SECRET-ID' }],
  }
}
function options(extra = {}) {
  return { rows: 2, columns: 3, spacingX: 2, spacingZ: 3, ...extra }
}

test('row-major array preserves source and asset transforms while creating independent unbound objects in one command', () => {
  const scene = fixture()
  const before = structuredClone(scene)
  const ids = ['new-2', 'new-3', 'new-4', 'new-5', 'new-6']
  const next = planArrayPlacement(scene, 'source', options(), () => ids.shift())
  assert.deepEqual(scene, before)
  assert.equal(next.nodes.length, 7)
  assert.deepEqual(next.bindings, scene.bindings)
  assert.deepEqual(next.nodes.slice(2).map(node => [node.id, node.name, node.position]), [
    ['new-2', '机柜 R01C02', [3, 1, 1]],
    ['new-3', '机柜 R01C03', [5, 1, 1]],
    ['new-4', '机柜 R02C01', [1, 1, 4]],
    ['new-5', '机柜 R02C02', [3, 1, 4]],
    ['new-6', '机柜 R02C03', [5, 1, 4]],
  ])
  for (const node of next.nodes.slice(2)) {
    assert.equal(node.parentId, 'parent')
    assert.equal(node.assetVersionId, 'asset')
    assert.equal(node.bindingId, null)
    assert.equal(node.inherit, false)
    assert.notEqual(node.rotationRadiansXYZ, next.nodes[1].rotationRadiansXYZ)
    assert.notEqual(node.scale, next.nodes[1].scale)
  }
})

test('one-dimensional arrays and deterministic name conflict handling are stable', () => {
  const scene = fixture()
  scene.nodes.push(model('existing'))
  const longName = '很长'.repeat(40)
  scene.nodes[1].name = longName
  scene.nodes[2].name = longName.slice(0, 73) + ' R01C02'
  const next = planArrayPlacement(scene, 'source', options({ rows: 1, columns: 2 }), () => 'new-id')
  assert.equal(next.nodes.length, 4)
  assert.equal(next.nodes.at(-1).name.endsWith(' 2'), true)
  assert.ok(next.nodes.at(-1).name.length <= 80)
  assert.equal(new Set(next.nodes.map(node => node.name)).size, next.nodes.length)
  assert.equal(next.nodes.at(-1).position[2], 1)
})

test('only editable asset models are eligible, including ancestor lock protection', () => {
  const scene = fixture()
  assert.equal(canArrayOn(scene.nodes[1], scene.nodes), true)
  for (const invalid of [
    model('group', '组', { kind: 'group', assetVersionId: null }),
    model('hotspot', '热点', { kind: 'hotspot', assetVersionId: null }),
    model('locked', '锁定', { locked: true }),
    model('no-asset', '无资产', { assetVersionId: null }),
  ]) assert.equal(canArrayOn(invalid, [invalid]), false)
  const parent = { ...scene.nodes[0], locked: true }
  const child = { ...scene.nodes[1] }
  assert.equal(canArrayOn(child, [parent, child]), false)
})

test('invalid dimensions, spacing, coordinates and capacities never partially modify the scene', () => {
  for (const [change, message] of [
    [{ rows: 0 }, /行列/],
    [{ columns: 1.5 }, /行列/],
    [{ rows: 101 }, /100/],
    [{ rows: 20, columns: 20 }, /100/],
    [{ spacingX: 0 }, /间距/],
    [{ spacingZ: NaN }, /间距/],
    [{ spacingX: Infinity }, /间距/],
    [{ currentTriangles: 1499000, sourceTriangles: 2000 }, /150 万/],
  ]) {
    const scene = fixture()
    const before = structuredClone(scene)
    assert.throws(() => planArrayPlacement(scene, 'source', options(change), randomUUID), message)
    assert.deepEqual(scene, before)
  }
  const full = fixture()
  full.nodes.push(...Array.from({ length: 299 }, (_, index) => model('extra-' + index)))
  assert.throws(() => planArrayPlacement(full, 'source', options({ rows: 1, columns: 2 }), randomUUID), /300/)
  const edge = fixture()
  edge.nodes[1].position[0] = 9999
  assert.throws(() => planArrayPlacement(edge, 'source', options({ rows: 1, columns: 2 }), randomUUID), /10000/)
})

test('real room-space fixture array passes the draft API without duplicating bindings or assets', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'array-placement-'))
  const key = randomUUID()
  const app = await createApp({ STORAGE: dir, OWNER_KEY: key })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { 'x-studio': '1' }
  const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { key } })
  headers.cookie = login.headers['set-cookie'].split(';')[0]
  const call = (method, path, payload) => app.inject({ method, url: '/api/manage/' + path, headers, payload })
  const created = await call('POST', 'templates/room-space')
  assert.equal(created.statusCode, 200, created.body)
  const draft = created.json()
  const workspace = (await call('GET', 'workspace')).json()
  const triangles = node => workspace.assets.find(asset => asset.id === node.assetVersionId)?.triangles ?? 0
  const currentTriangles = draft.nodes.reduce((total, node) => total + triangles(node), 0)
  const source = draft.nodes[0]
  const next = planArrayPlacement(draft, source.id, {
    rows: 2, columns: 3, spacingX: 1.2, spacingZ: 2,
    currentTriangles, sourceTriangles: triangles(source),
  }, randomUUID)
  const response = await call('PUT', 'draft', next)
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.json().nodes.length, draft.nodes.length + 5)
  assert.equal(response.json().bindings.length, 0)
  assert.equal(new Set(response.json().nodes.map(node => node.assetVersionId)).size, new Set(draft.nodes.map(node => node.assetVersionId)).size)
  assert.equal(new Set(response.json().nodes.map(node => node.name)).size, response.json().nodes.length)
})
