import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { browserTest } from './browser.mjs'

const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
function node(assetVersionId, bindingId) {
  return { id: randomUUID(), assetVersionId, name: '角色演示', bindingId, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
function binding(sourceVersion) {
  return { id: randomUUID(), deviceInstanceId: randomUUID(), sourceVersion, externalDeviceId: 'A', itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', title: '温度', label: '温度', unit: '°C', threshold: 35, valueType: 'number', maxAgeSeconds: 300 }
}

test('P1-04 Editor 界面最小权限与 Owner 审计/发布访问界面', { timeout: 90000 }, async (t) => {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-roles-ui-'))
  const owner = randomUUID(), editor = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: randomUUID(), EDITORS: JSON.stringify([{ id: 'alice', key: editor }]) })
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
  const uploaded = await send('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))
  const workspace = await send('GET', 'workspace')
  const draft = workspace.json().draft
  const card = binding(workspace.json().source)
  draft.nodes = [node(uploaded.json().id, card.id)]
  draft.bindings = [card]
  const saved = await send('PUT', 'draft', draft)
  const published = await send('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  const release = published.json()
  await app.inject({ method: 'POST', url: `/api/releases/${release.id}/session`, headers: { 'x-studio': '1' }, payload: { token: release.token } })

  const newPage = await browserTest(t)
  const editorPage = await newPage()
  editorPage.setDefaultTimeout(8000)
  await editorPage.goto(base)
  await editorPage.locator('[type=password]').fill(editor)
  await press(editorPage, '进入工作区')
  await editorPage.locator('main').waitFor()
  await editorPage.locator('.workspace-role').filter({ hasText: 'EDITOR' }).waitFor()
  for (const name of ['发布只读版', '发布设置', '管理数据源', '审计日志']) assert.equal(await editorPage.getByRole('button', { name, exact: true }).count(), 0)
  await editorPage.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await editorPage.locator('article').first().waitFor()
  await press(editorPage, '加入场景')
  try {
    await editorPage.locator('footer').filter({ hasText: '2 / 2' }).waitFor()
  } catch (error) {
    console.log('Editor 模型阶段', await editorPage.locator('body').innerText())
    await editorPage.screenshot({ path: 'evidence/p1-role-load-diagnostic.png' })
    throw error
  }
  await editorPage.screenshot({ path: 'evidence/p1-editor-role.png' })
  await press(editorPage, '预览')
  await editorPage.locator('.dcim-shell').waitFor()
  assert.equal(await editorPage.locator('.dcim-shell input[type=password]').count(), 0)
  assert.equal(await editorPage.locator('.dcim-shell input[aria-label="分享链接"]').count(), 0)
  await editorPage.close()

  const ownerPage = await newPage()
  await ownerPage.goto(base)
  await ownerPage.locator('[type=password]').fill(owner)
  await press(ownerPage, '进入工作区')
  await ownerPage.locator('.workspace-role').filter({ hasText: 'OWNER' }).waitFor()
  assert.equal(await ownerPage.getByRole('button', { name: '发布只读版', exact: true }).count(), 1)
  await press(ownerPage, '审计日志')
  const dialog = ownerPage.getByRole('dialog', { name: '审计日志', exact: true })
  await dialog.locator('tbody tr').first().waitFor()
  await dialog.getByRole('combobox', { name: '日志范围' }).click()
  await dialog.getByRole('option', { name: new RegExp(release.id.slice(0, 8)) }).click()
  await dialog.locator('tbody tr').filter({ hasText: 'release.session' }).first().waitFor()
  assert.ok((await dialog.innerText()).includes('release'))
  assert.ok(!(await dialog.innerText()).includes(release.token))
  await ownerPage.screenshot({ path: 'evidence/p1-owner-audit.png' })
  console.log('P1-04 真实 UI：Editor 无 Owner 按钮且可预览；Owner 可筛选发布访问日志')
})
