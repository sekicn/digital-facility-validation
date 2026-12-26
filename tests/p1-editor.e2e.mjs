import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { browserTest } from './browser.mjs'

const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
const fill = (page, name, value) => page.getByLabel(name, { exact: true }).fill(String(value))

test('P1-01 多选布局、单命令撤销与相机书签保存重载', { timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-p1-editor-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const base = `http://127.0.0.1:${app.server.address().port}`
  const newPage = await browserTest(t)
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const page = await newPage()
  await page.goto(base)
  await page.locator('[type=password]').fill(owner)
  await press(page, '进入工作区')
  await page.getByLabel('导入模型').setInputFiles('packages/test-fixtures/vessel.glb')
  await page.locator('article').filter({ hasText: '2048' }).waitFor()
  for (const name of ['甲', '乙', '丙']) {
    await press(page, '加入场景')
    await fill(page, '实例名称', name)
  }
  await page.locator('footer').filter({ hasText: '3 / 3' }).waitFor()
  await page.locator('.node').nth(1).click()
  await fill(page, '位置 · mX', 2)
  await page.keyboard.press('Tab')
  await fill(page, '位置 · mY', 2)
  await page.keyboard.press('Tab')
  await page.locator('.node').nth(2).click()
  await fill(page, '位置 · mX', 9)
  await page.keyboard.press('Tab')

  await page.locator('.node').nth(0).click()
  await page.locator('.node').nth(1).click({ modifiers: ['Meta'] })
  await page.locator('.node').nth(2).click({ modifiers: ['Meta', 'Shift'] })
  await page.locator('.selection-summary').filter({ hasText: '已选 3 个对象' }).waitFor()
  await page.screenshot({ path: 'evidence/p1-editor-multiselect.png' })
  await press(page, '等距分布 X')
  await press(page, '保存')
  await page.locator('header').filter({ hasText: '已保存 · r' }).waitFor()
  let workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.deepEqual(workspace.draft.nodes.map((node) => node.position[0]), [0, 4.5, 9])

  const axis = page.getByRole('combobox', { name: '布局轴' })
  await axis.click()
  await axis.press('Escape')
  assert.equal(await axis.getAttribute('aria-expanded'), 'false')
  await axis.click()
  await page.getByRole('option', { name: 'Y 轴' }).click()
  await press(page, '对齐 Y 最小')
  await press(page, '保存')
  await page.locator('header').filter({ hasText: '已保存 · r' }).waitFor()
  workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.deepEqual(workspace.draft.nodes.map((node) => node.position[1]), [0, 0, 0])
  await press(page, '撤销 Ctrl Z')
  await press(page, '保存')
  await page.locator('header').filter({ hasText: '已保存 · r' }).waitFor()
  workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.deepEqual(workspace.draft.nodes.map((node) => node.position[1]), [0, 2, 0], '一次撤销恢复整组布局')

  await press(page, '保存相机书签')
  await page.getByRole('dialog', { name: '保存相机书签' }).getByLabel('书签名称').fill('北侧巡检')
  await press(page, '确定')
  await press(page, '顶视图')
  await page.locator('summary').filter({ hasText: '相机书签' }).click()
  await press(page, '北侧巡检')
  await page.getByRole('status').filter({ hasText: '已应用相机书签：北侧巡检' }).waitFor()
  await press(page, '保存')
  await page.locator('header').filter({ hasText: '已保存 · r' }).waitFor()
  workspace = await (await page.request.get(base + '/api/manage/workspace')).json()
  assert.equal(workspace.draft.cameraBookmarks.length, 1)
  assert.equal(workspace.draft.cameraBookmarks[0].name, '北侧巡检')
  assert.deepEqual(workspace.draft.defaultCamera, { eye: [6, 5, 8], target: [0, 1, 0] })
  await page.screenshot({ path: 'evidence/p1-camera-bookmarks.png' })
  await page.reload()
  await page.locator('footer').filter({ hasText: '3 / 3' }).waitFor()
  await page.locator('summary').filter({ hasText: '相机书签' }).click()
  await press(page, '北侧巡检')
  await page.getByRole('status').filter({ hasText: '已应用相机书签：北侧巡检' }).waitFor()
  assert.equal(await page.locator('.node[aria-pressed="true"]').count(), 1)
  console.log('P1-01 真实 UI：3 对象多选、中心分布、Y 对齐、一次撤销、书签保存/应用/重载通过')
})
