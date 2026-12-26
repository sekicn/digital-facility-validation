import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { packGlb } from '../apps/server/archives.mjs'

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-compressed-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  return { app, cookie }
}
function upload(app, cookie, name, bytes) {
  return app.inject({ method: 'POST', url: '/api/manage/assets?name=' + encodeURIComponent(name), payload: bytes, headers: { cookie, 'x-studio': '1', 'content-type': 'model/gltf-binary' } })
}

test('P1-03 Draco/Meshopt/KTX2 真实上传、统计与原件回读', async (t) => {
  const { app, cookie } = await fixture(t)
  for (const [name, triangles, textures] of [
    ['vessel-draco.glb', 2048, 0],
    ['vessel-meshopt.glb', 2048, 0],
    ['textured-ktx2.glb', 2, 1],
  ]) {
    const bytes = readFileSync('packages/test-fixtures/' + name)
    const response = await upload(app, cookie, name, bytes)
    assert.equal(response.statusCode, 200, name + ': ' + response.body)
    const id = response.json().id
    const workspace = await app.inject({ method: 'GET', url: '/api/manage/workspace', headers: { cookie, 'x-studio': '1' } })
    const asset = workspace.json().assets.find((item) => item.id === id)
    assert.equal(asset.triangles, triangles, name)
    assert.equal(asset.textures, textures, name)
    assert.ok(asset.meshes > 0 && asset.materials > 0 && asset.bounds.every(Number.isFinite), name)
    assert.ok(Math.max(...asset.size) > 0 && Math.max(...asset.size) < 10, name)
    if (textures) assert.equal(asset.maxTexture, 4)
    const original = await app.inject({ method: 'GET', url: '/api/manage/assets/' + id, headers: { cookie, 'x-studio': '1' } })
    assert.deepEqual(original.rawPayload, bytes, name + ' 原件不可变')
    console.log(name, bytes.length, 'bytes', asset.size, '三角面', asset.triangles)
  }
})

test('P1-03 未知必需扩展和损坏压缩数据拒绝且不留资产', async (t) => {
  const { app, cookie } = await fixture(t)
  const source = readFileSync('packages/test-fixtures/vessel.glb')
  const jsonLength = source.readUInt32LE(12)
  const document = JSON.parse(source.toString('utf8', 20, 20 + jsonLength))
  document.extensionsRequired = ['KHR_vendor_unknown']
  document.extensionsUsed = ['KHR_vendor_unknown']
  const invalid = packGlb(document, source.subarray(jsonLength + 28))
  const unknown = await upload(app, cookie, 'unknown.glb', invalid)
  assert.equal(unknown.statusCode, 422)
  const damaged = readFileSync('packages/test-fixtures/vessel-draco.glb')
  const compressedDocument = JSON.parse(damaged.toString('utf8', 20, 20 + damaged.readUInt32LE(12)))
  const view = compressedDocument.bufferViews[compressedDocument.meshes[0].primitives[0].extensions.KHR_draco_mesh_compression.bufferView]
  const offset = damaged.readUInt32LE(12) + 28 + (view.byteOffset ?? 0) + Math.floor(view.byteLength / 2)
  for (let index = 0; index < 8; index++) damaged[offset + index] ^= 0xff
  const corrupt = await upload(app, cookie, 'damaged-draco.glb', damaged)
  assert.equal(corrupt.statusCode, 422)
  const workspace = await app.inject({ method: 'GET', url: '/api/manage/workspace', headers: { cookie, 'x-studio': '1' } })
  assert.equal(workspace.json().assets.length, 0)
})

test('P1-03 仅专用 KTX2 worker 放宽动态代码策略，主页面保持禁止 eval', async (t) => {
  const { app } = await fixture(t)
  const home = await app.inject({ method: 'GET', url: '/' })
  const policy = home.headers['content-security-policy']
  assert.ok(policy.includes("script-src 'self' 'wasm-unsafe-eval'"))
  assert.ok(!policy.includes(" 'unsafe-eval'"))
  const worker = await app.inject({ method: 'GET', url: '/basis/ktx2-worker.js' })
  assert.equal(worker.statusCode, 200)
  assert.ok(worker.headers['content-security-policy'].includes("script-src 'unsafe-eval' 'wasm-unsafe-eval'"))
  assert.ok(worker.headers['content-security-policy'].includes("default-src 'none'"))
})

test('P1-03 未使用 KTX2 的引擎销毁不释放未创建的转码 worker', async () => {
  const { StaticKTX2Loader } = await import('../packages/scene-engine/ktx2.ts')
  const loader = new StaticKTX2Loader()
  let disposed = false
  loader.workerPool.dispose = () => { disposed = true }
  loader.dispose()
  assert.equal(disposed, false)
})
