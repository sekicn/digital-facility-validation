import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { archive } from '../apps/server/archives.mjs'
import { hash } from '../apps/server/store.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { PGlite } from '@electric-sql/pglite'
import { S3Client } from '@aws-sdk/client-s3'
import { createPostgresArchive, createS3Archive, createReleaseArchive } from '../apps/server/archive.mjs'
import { startS3Fixture } from '../apps/test-api/s3-fixture.mjs'
import { startOfflineServer } from '../scripts/offline-server.mjs'
import { browserTest } from './browser.mjs'

function node(assetVersionId, bindingId) {
  return { id: randomUUID(), assetVersionId, name: '离线储罐', bindingId, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
function binding(sourceVersion) {
  return { id: randomUUID(), deviceInstanceId: randomUUID(), sourceVersion, externalDeviceId: 'A', itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', title: '离线温度', label: '温度', unit: '°C', threshold: 35, valueType: 'number', maxAgeSeconds: 300 }
}

test('P1-05 静态离线包无密钥、可查看且上游变化后不更新', { timeout: 90000 }, async (t) => {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-offline-source-'))
  const owner = randomUUID()
  const db = new PGlite()
  const s3 = await startS3Fixture()
  const postgres = createPostgresArchive({ query: (text, params) => db.query(text, params) })
  const objects = createS3Archive({ client: new S3Client({ endpoint: s3.url, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'local-test', secretAccessKey: randomUUID() } }), bucket: 'archive', prefix: 'space-workshop' })
  const archiveAdapter = createReleaseArchive({ postgres, objects })
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: randomUUID(), archive: archiveAdapter })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  t.after(async () => {
    upstream.server.close()
    await app.close()
    await db.close()
    await s3.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const uploaded = await send('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))
  const workspace = await send('GET', 'workspace')
  const draft = workspace.json().draft
  const card = binding(workspace.json().source)
  draft.nodes = [node(uploaded.json().id, card.id)]
  draft.bindings = [card]
  const saved = await send('PUT', 'draft', draft)
  const published = await send('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  assert.equal(published.statusCode, 200, published.body)
  const release = published.json()
  const exported = await send('POST', 'releases/' + release.id + '/offline')
  assert.equal(exported.statusCode, 200, exported.body)
  assert.equal((await postgres.read(release.id)).name, draft.name)
  assert.deepEqual(await objects.readModel(release.id, uploaded.json().id), readFileSync('packages/test-fixtures/vessel.glb'))
  const files = await archive(exported.rawPayload)
  for (const required of ['index.html', 'offline-manifest.json', 'checksums.json', 'release/manifest.json', 'release/telemetry.json', `release/models/${uploaded.json().id}.glb`, 'draco/draco_decoder.wasm', 'basis/ktx2-worker.js'])
    assert.ok(files.has(required), '缺少 ' + required)
  const metadata = JSON.parse(files.get('offline-manifest.json'))
  assert.equal(metadata.realtime, false)
  assert.equal(metadata.releaseId, release.id)
  const checksums = JSON.parse(files.get('checksums.json'))
  for (const [name, data] of files) {
    if (name === 'checksums.json') continue
    assert.equal(hash(data), checksums[name], name)
    for (const prohibited of [release.token, upstream.url]) assert.ok(!data.toString().includes(prohibited), name + ' 含敏感信息')
  }

  const offlineDir = mkdtempSync(join(tmpdir(), 'studio-offline-package-'))
  const offline = await startOfflineServer(offlineDir)
  const newPage = await browserTest(t)
  t.after(async () => {
    await offline.close()
    rmSync(offlineDir, { recursive: true, force: true })
  })
  for (const [name, data] of files) {
    const path = join(offlineDir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  const page = await newPage()
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 390, height: 844 })
  const liveRequests = []
  page.on('request', (request) => {
    if (/\/api\/|\/telemetry(?:$|\?)/.test(request.url())) liveRequests.push(request.url())
  })
  await page.goto(offline.url + '/?offline=1')
  await page.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  await page.locator('footer').filter({ hasText: '1 / 1' }).waitFor()
  await page.locator('.dcim-connection').filter({ hasText: /离线.*非实时/ }).waitFor()
  assert.equal(await page.locator('[data-metric=live] strong').innerText(), '0')
  assert.equal(await page.locator('.quality').getAttribute('data-quality'), 'stale')
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390)
  assert.equal(await page.locator('canvas').count(), 1)
  assert.equal(await page.locator('.dcim-events').count(), 1)
  const search = page.getByRole('searchbox', { name: '搜索可见对象', exact: true })
  await search.fill('离线储罐')
  assert.equal(await page.locator('.dcim-object-list .node').count(), 1)
  await search.press('Escape')
  await page.screenshot({ path: 'evidence/pe16-offline-mobile-390.png' })
  await page.setViewportSize({ width: 844, height: 390 })
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 844)
  await page.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'evidence/p1-offline-viewer.png' })
  const changed = await fetch(upstream.url + '/__test__/devices/A', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ temperature: 41.8 }) })
  assert.equal(changed.status, 200)
  await page.reload()
  await page.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  assert.equal(await page.locator('.reading').innerText(), '24.1 °C')
  assert.deepEqual(liveRequests, [])
  await page.close()
  console.log('P1-05 离线 ZIP 校验和、静态模型/读数、非实时提示、无 API 连接均通过')
})
