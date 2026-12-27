import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const gateText = '请用电脑搭建，手机请打开已发布的查看链接'
const settle = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )

async function fixture(t, withData = false) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-mobile-entry-'))
  const owner = randomUUID()
  const upstream = withData ? await startTest() : undefined
  let app
  t.after(async () => {
    if (app) await app.close()
    if (upstream) {
      upstream.server.closeAllConnections()
      await new Promise((resolve) => upstream.server.close(resolve))
    }
    rmSync(dir, { recursive: true, force: true })
  })
  app = await createApp({
    OWNER_KEY: owner,
    STORAGE: dir,
    TEST_ENDPOINT: upstream ? upstream.url + '/devices' : undefined,
    POLL_MS: '2000',
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const newPage = await browserTest(t)
  return { base, owner, upstream, newPage }
}
async function fill(page, label, value) {
  const input = page.getByLabel(label, { exact: true })
  await input.fill(String(value))
  await input.press('Tab')
}
async function selectTree(page, name) {
  await page.locator('.tree-row .node').filter({ hasText: name }).first().click()
}
async function choose(page, label, option) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
async function scale(page, value) {
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: value })
  await page.waitForFunction((expected) => Math.abs(visualViewport.scale - expected) < 0.001, value)
  await settle(page)
  await session.detach()
}
async function readLocalDraft(page, sceneId) {
  return page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('scene-studio', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const get = db.transaction('drafts', 'readonly').objectStore('drafts').get(id)
          get.onsuccess = () => {
            resolve(get.result)
            db.close()
          }
          get.onerror = () => {
            reject(get.error)
            db.close()
          }
        }
      }),
    sceneId,
  )
}
async function bind(page, name, id) {
  await selectTree(page, name)
  await button(page, '数据绑定').click()
  await button(page, '绑定设备').click()
  if (id !== 'A') await fill(page, '外部设备 ID', id)
  await button(page, '测试映射').click()
  await page.locator('.mapping-result[data-quality=live]').waitFor()
}

test(
  'PE16 手机首次搭建入口轻量提示，旋转和缩放不加载编辑器或发起写入',
  { timeout: 45000 },
  async (t) => {
    const { base, newPage } = await fixture(t)
    const page = await newPage()
    page.setDefaultTimeout(8000)
    await page.setViewportSize({ width: 390, height: 844 })
    const requests = []
    page.on('request', (request) => requests.push({ url: request.url(), method: request.method() }))
    await page.goto(base)
    await page.getByText(gateText, { exact: true }).waitFor()
    assert.equal(await page.locator('input, button, canvas').count(), 0)
    assert.equal(await page.locator('.dcim-shell, .title').count(), 0)
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 390)
    assert.ok(
      await page
        .locator('.mobile-entry-card')
        .evaluate((element) => element.getBoundingClientRect().width >= 320),
      '提示卡片应充分利用手机宽度',
    )
    await page.screenshot({ path: 'evidence/pe16-mobile-entry-390.png' })
    await page.setViewportSize({ width: 844, height: 390 })
    await page.getByText(gateText, { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 844)
    await scale(page, 1.25)
    await scale(page, 1)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByText(gateText, { exact: true }).waitFor()
    assert.equal(requests.filter((request) => request.url.includes('/assets/Editor-')).length, 0)
    assert.equal(requests.filter((request) => request.url.includes('/api/')).length, 0)
    assert.equal(requests.filter((request) => !['GET', 'HEAD'].includes(request.method)).length, 0)
    await page.close()
  },
)

test('PE16 桌面搭建与草稿保留，手机合法发布可读且无令牌不得访问', { timeout: 120000 }, async (t) => {
  const { base, owner, upstream, newPage } = await fixture(t, true)
  const editor = await newPage()
  editor.setDefaultTimeout(12000)
  await editor.setViewportSize({ width: 1440, height: 900 })
  await editor.goto(base)
  await editor.locator('[type=password]').fill(owner)
  await button(editor, '进入工作区').click()
  await editor.locator('main').waitFor()
  await fill(editor, '场景名', 'PE16 桌面管理')
  await editor.getByLabel('导入模型', { exact: true }).setInputFiles('packages/test-fixtures/vessel.glb')
  await editor.getByTitle('加入场景 · vessel.glb', { exact: true }).waitFor()
  for (const [name, x] of [
    ['北罐', -1.5],
    ['南罐', 1.5],
  ]) {
    await editor.getByTitle('加入场景 · vessel.glb', { exact: true }).click()
    await fill(editor, '实例名称', name)
    await fill(editor, '位置 · mX', x)
  }
  await selectTree(editor, '北罐')
  await editor.getByTitle('新建分组', { exact: true }).click()
  await fill(editor, '实例名称', '现场设备')
  await selectTree(editor, '南罐')
  await choose(editor, '所属分组', '现场设备')
  await bind(editor, '北罐', 'A')
  await bind(editor, '南罐', 'B')
  await button(editor, '保存').click()
  await editor.getByText(/已保存 · r/).waitFor()
  await button(editor, '预览').click()
  await editor.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
  await editor.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  await editor.setViewportSize({ width: 390, height: 844 })
  assert.equal(await editor.evaluate(() => document.body.scrollWidth), 390)
  assert.equal(await editor.locator('.dcim-title strong').innerText(), 'PE16 桌面管理')
  await editor.setViewportSize({ width: 1440, height: 900 })
  await button(editor, '退出预览').click()
  await button(editor, '发布只读版').click()
  const link = await editor.getByLabel('分享链接', { exact: true }).inputValue()
  const releaseId = new URL(link).searchParams.get('view')
  await editor.locator('.share').getByRole('button', { name: '关闭', exact: true }).click()
  await editor.screenshot({ path: 'evidence/pe16-desktop-editor-1440.png' })

  const viewer = await newPage()
  viewer.setDefaultTimeout(12000)
  await viewer.setViewportSize({ width: 390, height: 844 })
  const viewerWrites = []
  const viewerRequests = []
  viewer.on('request', (request) => {
    viewerRequests.push(request.url())
    if (request.url().includes('/api/') && !['GET', 'HEAD'].includes(request.method()))
      viewerWrites.push(new URL(request.url()).pathname)
  })
  await viewer.goto(link)
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
  await viewer.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  assert.equal(await viewer.locator('[data-metric=live] strong').innerText(), '2')
  assert.equal(await viewer.locator('canvas').count(), 1)
  assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
  const search = viewer.getByRole('searchbox', { name: '搜索可见对象', exact: true })
  await search.fill('南罐')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 1)
  await viewer.locator('.dcim-object-list .node').filter({ hasText: '南罐' }).click()
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '25.1' }).waitFor()
  await search.press('Escape')
  await choose(viewer, '空间分组', '现场设备')
  assert.equal(await viewer.locator('.dcim-object-list .node').count(), 2)
  await choose(viewer, '空间分组', '全部分组')
  await viewer.locator('.dcim-shell').evaluate((element) => {
    element.scrollTop = 0
  })
  await viewer.screenshot({ path: 'evidence/pe16-mobile-published-390.png' })
  const changed = await fetch(upstream.url + '/__test__/devices/A', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ temperature: 39.5 }),
  })
  assert.equal(changed.status, 200)
  const event = viewer.locator('.dcim-event-list button').filter({ hasText: '北罐' })
  await event.waitFor()
  await event.click()
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '39.5' }).waitFor()
  assert.equal(await viewer.locator('[data-metric=attention] strong').innerText(), '1')
  await viewer.screenshot({ path: 'evidence/pe16-mobile-alert-390.png' })
  await viewer.getByTitle('默认视角', { exact: true }).click()
  await viewer.setViewportSize({ width: 844, height: 390 })
  assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 844)
  await viewer.locator('.dcim-detail .reading').filter({ hasText: '39.5' }).waitFor()
  await scale(viewer, 1.25)
  await scale(viewer, 1)
  await viewer.setViewportSize({ width: 390, height: 844 })
  assert.deepEqual(viewerWrites, ['/api/releases/' + releaseId + '/session'])
  assert.equal(viewerRequests.filter((url) => url.includes('/assets/Editor-')).length, 0)

  for (const suffix of ['', '#invalid-test-token']) {
    const denied = await newPage()
    denied.setDefaultTimeout(8000)
    await denied.setViewportSize({ width: 390, height: 844 })
    const forbidden = denied.waitForResponse(
      (response) =>
        response.url().includes('/api/releases/' + releaseId + '/') && response.status() === 403,
    )
    await denied.goto(base + '/?view=' + releaseId + suffix)
    await forbidden
    await denied.getByText('无法打开，请检查网络与分享权限', { exact: true }).waitFor()
    assert.equal(await denied.locator('.dcim-shell, .reading').count(), 0)
    assert.equal(await denied.getByText('PE16 桌面管理', { exact: true }).count(), 0)
    await denied.close()
  }
  await viewer.close()

  const workspace = await (await editor.request.get(base + '/api/manage/workspace')).json()
  const sceneId = workspace.draft.sceneId
  let blockedDrafts = 0
  await editor.route('**/api/manage/draft', (route) => {
    blockedDrafts++
    return route.abort()
  })
  const draftName = 'PE16 未保存草稿 · 保留'
  await fill(editor, '场景名', draftName)
  await editor.getByText('保存失败', { exact: true }).waitFor()
  assert.equal((await readLocalDraft(editor, sceneId)).name, draftName)
  await editor.setViewportSize({ width: 390, height: 844 })
  assert.equal(await editor.getByLabel('场景名', { exact: true }).inputValue(), draftName)
  assert.equal(await editor.getByText(gateText, { exact: true }).count(), 0)
  await scale(editor, 1.25)
  await scale(editor, 1)
  await editor.screenshot({ path: 'evidence/pe16-desktop-resize-390.png' })
  editor.on('dialog', (dialog) => dialog.accept())
  const blockedBeforeGate = blockedDrafts
  const gateRequests = []
  editor.on('request', (request) => {
    if (request.url().includes('/api/')) gateRequests.push(request.url())
  })
  await editor.reload()
  await editor.getByText(gateText, { exact: true }).waitFor()
  assert.equal((await readLocalDraft(editor, sceneId)).name, draftName)
  assert.equal(blockedDrafts, blockedBeforeGate)
  assert.deepEqual(gateRequests, [])
  await editor.setViewportSize({ width: 1440, height: 900 })
  await editor.unroute('**/api/manage/draft')
  await editor.reload()
  await editor.locator('main').waitFor()
  await button(editor, '恢复草稿').click()
  assert.equal(await editor.getByLabel('场景名', { exact: true }).inputValue(), draftName)
  await editor.close()
})
