import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { browserTest } from './browser.mjs'

const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
function node(assetVersionId, name) {
  return { id: randomUUID(), assetVersionId, name, bindingId: null, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}

test('P1-06 真实模型差异预览、选择性迁移与单次撤销', { timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-asset-diff-ui-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const base = `http://127.0.0.1:${app.server.address().port}`
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const v1 = (await send('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))).json().id
  const v2 = (await send('POST', `assets/${v1}/versions?name=${encodeURIComponent('循环泵.glb')}`, readFileSync('packages/test-fixtures/循环泵.glb'))).json().id
  const draft = (await send('GET', 'workspace')).json().draft
  draft.nodes = [node(v1, '迁移对象'), node(v1, '保留对象')]
  const saved = await send('PUT', 'draft', draft)
  const published = await send('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  const release = published.json()
  const session = await app.inject({ method: 'POST', url: `/api/releases/${release.id}/session`, headers: { 'x-studio': '1' }, payload: { token: release.token } })
  const releaseCookie = session.cookies[0].name + '=' + session.cookies[0].value

  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(10000)
  await page.goto(base)
  await page.locator('[type=password]').fill(owner)
  await press(page, '进入工作区')
  await page.locator('article summary').first().click()
  await press(page, '版本差异')
  const dialog = page.getByRole('dialog', { name: '模型版本差异', exact: true })
  await dialog.locator('canvas').first().waitFor()
  await dialog.locator('footer').filter({ hasText: '1 / 1' }).first().waitFor()
  assert.equal(await dialog.locator('canvas').count(), 2)
  assert.ok((await dialog.innerText()).includes('2048'))
  await page.screenshot({ path: 'evidence/p1-asset-diff.png' })
  await dialog.getByLabel('保留对象', { exact: true }).uncheck()
  await press(dialog, '迁移所选对象')
  await page.locator('header').filter({ hasText: '已保存 · r2' }).waitFor()
  let workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.equal(workspace.draft.nodes[0].assetVersionId, v2)
  assert.equal(workspace.draft.nodes[1].assetVersionId, v1)
  await press(page, '撤销 Ctrl Z')
  await page.locator('header').filter({ hasText: '已保存 · r3' }).waitFor()
  workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.deepEqual(workspace.draft.nodes.map((node) => node.assetVersionId), [v1, v1])
  const manifest = await page.request.get(`${base}/api/releases/${release.id}/manifest`, { headers: { cookie: releaseCookie, 'x-studio': '1' } })
  assert.deepEqual((await manifest.json()).nodes.map((node) => node.assetVersionId), [v1, v1])
  await page.context().close()
  console.log('P1-06 双真实模型预览、选择性迁移、一次撤销与发布快照不变通过')
})
