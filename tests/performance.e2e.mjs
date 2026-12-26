import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { browserTest } from './browser.mjs'

function node(assetVersionId, name, position, bindingId = null) {
  return { id: randomUUID(), assetVersionId, name, bindingId, position, rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
function binding(sourceVersion, threshold) {
  return { id: randomUUID(), deviceInstanceId: randomUUID(), sourceVersion, externalDeviceId: 'A', itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', title: '温度', label: '温度', unit: '°C', threshold, valueType: 'number', maxAgeSeconds: 300 }
}
function metric(text, name) {
  return Number(text.match(new RegExp('(\\d+) ' + name))?.[1] ?? 0)
}

test('P1-03 实例化 Draw Call、距离 LOD 与标签密度真实场景', { timeout: 120000 }, async (t) => {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-performance-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: randomUUID(), POLL_MS: '2000' })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const base = `http://127.0.0.1:${app.server.address().port}`
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  t.after(async () => {
    upstream.server.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const assets = new Map()
  for (const name of ['vessel.glb', 'vessel-instanced.glb']) {
    const response = await send('POST', 'assets?name=' + encodeURIComponent(name), readFileSync('packages/test-fixtures/' + name))
    assert.equal(response.statusCode, 200, response.body)
    assets.set(name, response.json().id)
  }
  const source = (await send('GET', 'workspace')).json().source
  async function publish(name, nodes, camera = { eye: [3, 8, 12], target: [3, 1, 2] }, bindings = []) {
    const scene = (await send('POST', 'scenes', { name })).json()
    scene.nodes = nodes
    scene.bindings = bindings
    scene.defaultCamera = camera
    const saved = await send('PUT', 'draft', scene)
    assert.equal(saved.statusCode, 200, saved.body)
    const published = await send('POST', 'publish', { scene: scene.sceneId, revision: saved.json().revision })
    assert.equal(published.statusCode, 200, published.body)
    return base + '/?view=' + published.json().id + '#' + published.json().token
  }
  const newPage = await browserTest(t)
  async function open(link, loaded) {
    const page = await newPage()
    page.setDefaultTimeout(15000)
    await page.goto(link)
    await page.locator('footer').filter({ hasText: `${loaded} / ${loaded}` }).waitFor()
    await page.locator('footer').filter({ hasText: /[1-9]\d* 面/ }).waitFor()
    return page
  }
  const clones = Array.from({ length: 8 }, (_, index) => node(assets.get('vessel.glb'), '独立-' + index, [index * 2, 0, 0]))
  const baseline = await open(await publish('8 个独立实例', clones), 8)
  const baselineText = await baseline.locator('footer').innerText()
  await baseline.close()
  const batchPage = await open(await publish('原生批处理', [node(assets.get('vessel-instanced.glb'), '8 实例批处理', [0, 0, 0])], { eye: [7, 10, 22], target: [7, 1, 0] }), 1)
  const batchText = await batchPage.locator('footer').innerText()
  assert.ok(metric(batchText, 'Draw Call') < metric(baselineText, 'Draw Call'), JSON.stringify({ baselineText, batchText }))
  assert.equal(await batchPage.locator('footer').getAttribute('data-instanced'), '24')
  assert.ok(metric(batchText, '面') >= 16384, batchText)
  await batchPage.screenshot({ path: 'evidence/p1-instancing.png' })
  await batchPage.close()

  const lodNodes = Array.from({ length: 12 }, (_, index) => node(assets.get('vessel.glb'), 'LOD-' + index, [(index % 4) * 2, 0, Math.floor(index / 4) * 2]))
  const nearPage = await open(await publish('LOD 近景', lodNodes), 12)
  await nearPage.locator('footer[data-lod-meshes="24"]').waitFor()
  const nearText = await nearPage.locator('footer').innerText()
  await nearPage.close()
  const farPage = await open(await publish('LOD 远景', lodNodes, { eye: [3, 30, 24], target: [3, 1, 2] }), 12)
  await farPage.locator('footer[data-lod-meshes="24"]').waitFor()
  const farText = await farPage.locator('footer').innerText()
  assert.ok(metric(farText, '面') < metric(nearText, '面') * 0.8, JSON.stringify({ nearText, farText }))
  await farPage.screenshot({ path: 'evidence/p1-lod-far.png' })
  await farPage.close()

  const labelNodes = [], bindings = []
  for (let index = 0; index < 30; index++) {
    const card = binding(source, index === 29 ? 0 : 35)
    bindings.push(card)
    labelNodes.push(node(assets.get('vessel.glb'), '标签-' + index, [(index % 6) * 2, 0, Math.floor(index / 6) * 2], card.id))
  }
  const labelPage = await open(await publish('30 标签限密', labelNodes, { eye: [5, 12, 18], target: [5, 1, 4] }, bindings), 30)
  await labelPage.locator('footer[data-visible-labels="24"]').waitFor()
  await labelPage.locator('[data-metric="live"] strong').filter({ hasText: /^30$/ }).waitFor()
  await labelPage.locator('[data-metric="normal"] strong').filter({ hasText: /^29$/ }).waitFor()
  assert.equal(await labelPage.locator('.node').count(), 30)
  assert.equal(await labelPage.locator('footer').getAttribute('data-selected-label'), 'true')
  assert.ok(Number(await labelPage.locator('footer').getAttribute('data-attention-labels')) >= 1)
  await labelPage.screenshot({ path: 'evidence/p1-label-density.png' })
  await labelPage.close()
  console.log('P1-03 实际渲染', { baselineText, batchText, nearText, farText, labels: 24, objects: 30 })
})
