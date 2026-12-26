import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { archive } from '../apps/server/archives.mjs'

mkdirSync('.storage', { recursive: true })
const dir = mkdtempSync('.storage/import-acceptance-')
const owner = randomUUID()
const upstream = await startTest()
const app = await createApp({
  OWNER_KEY: owner,
  STORAGE: dir,
  TEST_ENDPOINT: upstream.url + '/devices',
  POLL_MS: '2000',
})
const base = await app.listen({ host: '127.0.0.1', port: 0 })
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
})
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (response.status() === 404) errors.push(new URL(response.url()).pathname)
  })
  await page.goto(base)
  await page.locator('[type=password]').fill(owner)
  await page.getByRole('button', { name: '进入工作区', exact: true }).click()
  await page.waitForSelector('main')
  const upload = await page.request.post(base + '/api/manage/assets?name=vessel.glb', {
    headers: { 'X-Studio': '1', 'Content-Type': 'model/gltf-binary' },
    data: readFileSync('packages/test-fixtures/vessel.glb'),
  })
  assert.equal(upload.status(), 200, await upload.text())
  const asset = (await upload.json()).id
  const initial = await (await page.request.get(base + '/api/manage/workspace')).json()
  const draft = initial.draft
  const bindingId = randomUUID()
  draft.nodes = [{
    id: randomUUID(), assetVersionId: asset, name: '待迁移储罐', bindingId,
    position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1],
  }]
  draft.bindings = [{
    id: bindingId, deviceInstanceId: randomUUID(), sourceVersion: initial.source,
    externalDeviceId: 'A', itemsPath: '/items', deviceIdPath: '/id',
    sourceTimestampPath: '/time', fieldPath: '/metrics/temperature',
    title: '储罐监测', label: '进水温度', unit: '°C', threshold: 35,
    valueType: 'number', maxAgeSeconds: 300,
  }]
  const saved = await page.request.put(base + '/api/manage/draft', {
    headers: { 'X-Studio': '1', 'If-Match': '"' + draft.revision + '"' },
    data: draft,
  })
  assert.equal(saved.status(), 200, await saved.text())
  const exported = await page.request.get(base + '/api/manage/projects/' + draft.sceneId)
  assert.equal(exported.status(), 200)
  const exportedFiles = await archive(Buffer.from(await exported.body()))
  const exportedScene = JSON.parse(exportedFiles.get('scene.json'))
  assert.equal(exportedScene.bindings[0].sourceVersion, null)
  console.log('导出包诊断', JSON.stringify({ sceneId: exportedScene.sceneId, revision: exportedScene.revision, sourceVersion: exportedScene.bindings[0].sourceVersion }))
  await page.getByTitle('场景管理').click()
  const importResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/manage/projects')
  await page.getByLabel('导入项目包', { exact: true }).setInputFiles({
    name: 'acceptance-project.zip', mimeType: 'application/zip', buffer: await exported.body(),
  })
  const importedResult = await (await importResponse).json()
  assert.equal(importedResult.bindings[0].sourceVersion, null)
  await page.getByText('项目包已导入', { exact: true }).waitFor()
  await page.locator('.tree-row .node').filter({ hasText: '待迁移储罐' }).click()
  await page.getByRole('button', { name: '数据绑定', exact: true }).click()
  const importedWorkspace = base + '/api/manage/workspace?scene=' + encodeURIComponent(importedResult.sceneId)
  const diagnostic = await (await page.request.get(importedWorkspace)).json()
  assert.equal(diagnostic.draft.sceneId, importedResult.sceneId)
  assert.equal(diagnostic.draft.bindings[0].sourceVersion, null)
  console.log('导入回读', JSON.stringify({
    originalSceneId: initial.draft.sceneId,
    importedSceneId: diagnostic.draft.sceneId,
    importedRevision: diagnostic.draft.revision,
    storedSourceVersion: diagnostic.draft.bindings[0].sourceVersion,
  }))
  const source = page.getByLabel('数据源')
  await source.waitFor()
  assert.equal(await source.locator('option:checked').innerText(), '待配置凭证')
  await page.screenshot({ path: 'evidence/import-pending.png' })
  const imported = await (await page.request.get(importedWorkspace)).json()
  assert.equal(imported.draft.sceneId, importedResult.sceneId)
  assert.equal(imported.draft.bindings[0].sourceVersion, null)
  const publish = await page.request.post(base + '/api/manage/publish', {
    headers: { 'X-Studio': '1' },
    data: { scene: imported.draft.sceneId, revision: imported.draft.revision, days: 1 },
  })
  assert.equal(publish.status(), 400)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    result: 'PASS',
    operation: '真实 UI 导入含来源的项目包，检查数据源并直接请求发布',
    selectedSource: await source.locator('option:checked').innerText(),
    storedSourceVersion: imported.draft.bindings[0].sourceVersion,
    publishStatus: publish.status(),
    chrome: browser.version(),
    unexpectedErrors: errors.length,
    screenshot: 'evidence/import-pending.png',
  }, null, 2))
} finally {
  await browser.close()
  await app.close()
  await new Promise((resolve) => upstream.server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
}
