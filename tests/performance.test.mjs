import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { CylinderGeometry, TorusKnotGeometry } from 'three'
import { selectDenseLabels, buildDistanceLod } from '../packages/scene-engine/performance.ts'
import { createApp } from '../apps/server/index.mjs'

test('P1-03 标签超过 24 时选中与异常优先，其余按距离补足', () => {
  const candidates = Array.from({ length: 30 }, (_, id) => ({ id: String(id), attention: [5, 25].includes(id), distance: id }))
  const selected = selectDenseLabels(candidates, '29')
  assert.equal(selected.size, 24)
  for (const id of ['5', '25', '29', '0']) assert.ok(selected.has(id))
  assert.ok(!selected.has('28'))
  assert.equal(selectDenseLabels(candidates.slice(0, 12), '3').size, 12)
})

test('P1-03 距离 LOD 只处理可安全减面的 Float32 网格并保留原几何', async () => {
  const source = new TorusKnotGeometry(2, 0.5, 160, 24)
  const before = source.index.count
  const lod = await buildDistanceLod(source)
  assert.ok(lod)
  assert.ok(lod.index.count < before * 0.8)
  assert.equal(source.index.count, before)
  assert.equal(lod.attributes.position.count, source.attributes.position.count)
  const small = new CylinderGeometry(1, 1, 1, 12)
  assert.equal(await buildDistanceLod(small), null)
})

test('P1-03 原生实例化资产按内部实例统计三角面与包围盒', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-instancing-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const response = await app.inject({ method: 'POST', url: '/api/manage/assets?name=vessel-instanced.glb', payload: readFileSync('packages/test-fixtures/vessel-instanced.glb'), headers: { cookie, 'x-studio': '1', 'content-type': 'model/gltf-binary' } })
  assert.equal(response.statusCode, 200, response.body)
  const workspace = await app.inject({ method: 'GET', url: '/api/manage/workspace', headers: { cookie, 'x-studio': '1' } })
  const asset = workspace.json().assets[0]
  assert.equal(asset.triangles, 16384)
  assert.equal(asset.meshes, 24)
  assert.ok(asset.size[0] > 14, JSON.stringify(asset.size))
})
