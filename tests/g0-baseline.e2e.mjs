import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { browserTest } from './browser.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const evidenceDir = process.env.G0_EVIDENCE_DIR || 'evidence'
mkdirSync(evidenceDir, { recursive: true })
const evidence = (name) => join(evidenceDir, 'g0-t01-' + name + '.png')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

async function eventually(check, timeout = 12000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('等待浏览器状态超时')
}

async function canvasImage(page) {
  await page.mouse.move(1, 1)
  await settle(page)
  return page.locator('.render canvas').screenshot()
}

async function bind(page, externalId) {
  await button(page, '绑定设备').click()
  if (externalId !== 'A') {
    await page.getByLabel('外部设备 ID', { exact: true }).fill(externalId)
    await page.keyboard.press('Tab')
  }
  await button(page, '测试映射').click()
  await page.locator('.mapping-result[data-quality=live]').waitFor()
}

async function publish(page) {
  await button(page, '保存').click()
  await page.getByText(/已保存 · r/).waitFor()
  await button(page, '发布只读版').click()
  const input = page.getByLabel('分享链接', { exact: true })
  await input.waitFor()
  const link = await input.inputValue()
  await button(page.locator('.share'), '关闭').click()
  return { link, id: new URL(link).searchParams.get('view') }
}

test('G0/F01 机房与泵站台账筛选、清空、ARIA、定位及基线回归', { timeout: 180000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-g0-t01-'))
  const owner = randomUUID()
  const editorKey = randomUUID()
  const upstream = await startTest()
  let app
  t.after(async () => {
    if (app) await app.close()
    upstream.server.closeAllConnections()
    await new Promise((resolve) => upstream.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  app = await createApp({
    OWNER_KEY: owner,
    EDITORS: JSON.stringify([{ id: 'g0-editor', key: editorKey }]),
    STORAGE: dir,
    TEST_ENDPOINT: upstream.url + '/devices',
    POLL_MS: '2000',
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const newPage = await browserTest(t)
  console.log('G0/T01 隔离服务', base, '上游', upstream.url)

  async function login(key = owner) {
    const page = await newPage()
    page.setDefaultTimeout(15000)
    await page.goto(base)
    await page.locator('[type=password]').fill(key)
    await button(page, '进入工作区').click()
    await page.locator('main').waitFor()
    return page
  }

  async function put(patch) {
    const response = await fetch(upstream.url + '/__test__/devices/A', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }

  const editor = await login()
  const firstReleases = {}
  for (const [key, second] of [['room', '机架 B'], ['pump', '循环泵 B']]) {
    if (key === 'pump') await editor.getByTitle('场景管理').click()
    await editor.getByRole('button', { name: key === 'room' ? '从机房模板开始' : '使用泵站模板', exact: true }).click()
    await editor.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
    await button(editor, '配置首台设备').click()
    await bind(editor, 'A')
    await editor.locator('.tree-row .node').nth(1).click()
    await button(editor, '数据绑定').click()
    await bind(editor, 'B')
    await button(editor, '保存').click()
    await editor.getByText(/已保存 · r/).waitFor()

    await button(editor, '预览').click()
    await editor.locator('.dcim-title').filter({ hasText: '草稿预览' }).waitFor()
    await editor.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
    await editor.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
    await editor.screenshot({ path: evidence(key + '-preview') })
    await button(editor, '退出预览').click()

    const first = await publish(editor)
    firstReleases[key] = first
    const viewer = await newPage()
    viewer.setDefaultTimeout(15000)
    const activeTelemetry = new Set()
    let telemetryAttempts = 0
    viewer.on('request', (request) => {
      if (!request.url().endsWith('/telemetry')) return
      activeTelemetry.add(request)
      telemetryAttempts++
    })
    viewer.on('requestfinished', (request) => activeTelemetry.delete(request))
    viewer.on('requestfailed', (request) => activeTelemetry.delete(request))
    await viewer.goto(first.link)
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
    await viewer.locator('.dcim-detail .quality[data-quality=live]').waitFor()
    await viewer.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
    assert.equal(await viewer.locator('input[type=password], .title').count(), 0)
    await viewer.screenshot({ path: evidence(key + '-published') })

    const secondNode = viewer.locator('.dcim-object-list .node').filter({ hasText: second })
    await secondNode.click()
    await viewer.locator('.dcim-detail h2').filter({ hasText: second }).waitFor()
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '25.1' }).waitFor()
    await viewer.getByTitle('默认视角', { exact: true }).click()
    const beforeSingle = await canvasImage(viewer)
    await secondNode.click()
    const afterSingle = await canvasImage(viewer)
    assert.ok(beforeSingle.equals(afterSingle), key + ' 单击选择不得自动聚焦')
    const canvas = await viewer.locator('.render canvas').boundingBox()
    assert.ok(canvas)
    await viewer.mouse.move(canvas.x + canvas.width * .45, canvas.y + canvas.height * .55)
    await viewer.mouse.down()
    await viewer.mouse.move(canvas.x + canvas.width * .45 + 70, canvas.y + canvas.height * .55 + 24, { steps: 6 })
    await viewer.mouse.up()
    await settle(viewer)
    assert.match(await viewer.locator('.dcim-detail h2').innerText(), new RegExp(second))
    assert.equal(await secondNode.getAttribute('aria-pressed'), 'true', key + ' 拖拽不得改选设备')
    await viewer.screenshot({ path: evidence(key + '-drag') })
    await viewer.getByTitle('默认视角', { exact: true }).click()
    const beforeFocus = await canvasImage(viewer)
    await secondNode.dblclick()
    const afterFocus = await canvasImage(viewer)
    assert.ok(!beforeFocus.equals(afterFocus), key + ' 双击必须实际改变相机')
    await viewer.screenshot({ path: evidence(key + '-focused') })

    await viewer.getByTitle('默认视角', { exact: true }).click()
    const beforeUnfilteredLedger = await canvasImage(viewer)
    await button(viewer, '设备台账').click()
    const ledger = viewer.getByRole('dialog', { name: '设备台账', exact: true })
    await ledger.waitFor()
    const filterForm = viewer.getByRole('search', { name: '台账筛选', exact: true })
    await filterForm.waitFor()
    assert.equal(await filterForm.evaluate((element) => element instanceof HTMLFormElement), true)
    const search = ledger.getByRole('searchbox', { name: '搜索对象、路径、别名或指标', exact: true })
    await search.waitFor()
    assert.equal(await search.evaluate((element) => element.namespaceURI), 'http://www.w3.org/1999/xhtml')
    assert.equal(await search.evaluate((element) => element.type), 'search')
    await ledger.getByRole('combobox', { name: '绑定状态', exact: true }).waitFor()
    await ledger.getByRole('combobox', { name: '数据质量', exact: true }).waitFor()
    assert.equal(await ledger.locator('tbody tr').count(), 3)
    let row = ledger.locator('tbody tr').filter({ hasText: second })
    assert.match(await row.innerText(), /已绑定[\s\S]*25\.1[\s\S]*实时/)
    await button(row, '定位').click()
    await ledger.waitFor({ state: 'hidden' })
    assert.equal(await secondNode.getAttribute('aria-pressed'), 'true')
    const afterUnfilteredLedger = await canvasImage(viewer)
    assert.ok(!beforeUnfilteredLedger.equals(afterUnfilteredLedger), key + ' 旧未筛选台账定位必须保持有效')

    await viewer.getByTitle('默认视角', { exact: true }).click()
    const beforeFilteredLedger = await canvasImage(viewer)
    await button(viewer, '设备台账').click()
    await search.waitFor()
    await search.fill(second)
    row = ledger.locator('tbody tr').filter({ hasText: second })
    assert.equal(await ledger.locator('tbody tr').count(), 1)
    assert.equal(await row.count(), 1)
    assert.match(await row.innerText(), /已绑定[\s\S]*25\.1[\s\S]*实时/)
    assert.match(await ledger.locator('.ledger-summary').innerText(), /筛选 1 台/)
    await viewer.screenshot({ path: evidence(key + '-ledger-filtered') })
    await button(ledger, '清除筛选').click()
    assert.equal(await search.inputValue(), '')
    assert.equal(await ledger.locator('tbody tr').count(), 3)
    await viewer.screenshot({ path: evidence(key + '-ledger-cleared') })
    await search.fill(second)
    row = ledger.locator('tbody tr').filter({ hasText: second })
    assert.equal(await ledger.locator('tbody tr').count(), 1)
    await button(row, '定位').click()
    await ledger.waitFor({ state: 'hidden' })
    await viewer.locator('.dcim-detail h2').filter({ hasText: second }).waitFor()
    assert.equal(await secondNode.getAttribute('aria-pressed'), 'true')
    const afterFilteredLedger = await canvasImage(viewer)
    assert.ok(!beforeFilteredLedger.equals(afterFilteredLedger), key + ' 筛选后设备定位必须实际改变相机')
    console.log('G0/F01', key, 'HTML 表单、ARIA、文本筛选、清空及两种定位通过')

    const received = await viewer.locator('.dcim-release-meta').innerText()
    app.server.closeAllConnections()
    await viewer.locator('.dcim-detail .quality[data-quality=offline]').waitFor()
    assert.equal(await viewer.locator('.dcim-detail .reading').innerText(), '—')
    assert.equal(await viewer.locator('.dcim-detail .status').innerText(), '未知')
    assert.equal(await viewer.locator('.dcim-release-meta').innerText(), received)
    await viewer.screenshot({ path: evidence(key + '-offline') })
    await viewer.locator('.dcim-detail .quality[data-quality=live]').waitFor()
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '25.1' }).waitFor()
    await viewer.waitForFunction(
      (previous) => document.querySelector('.dcim-release-meta')?.textContent !== previous,
      received,
    )
    await eventually(() => activeTelemetry.size === 1)
    assert.ok(telemetryAttempts >= 2, key + ' 断流后必须重新建立遥测')
    await viewer.screenshot({ path: evidence(key + '-recovered') })

    const manifestUrl = base + '/api/releases/' + first.id + '/manifest'
    const frozenResponse = await viewer.request.get(manifestUrl)
    assert.equal(frozenResponse.status(), 200)
    const frozen = await frozenResponse.json()
    assert.doesNotMatch(JSON.stringify(frozen), /externalDeviceId|metrics\/temperature|privateNote|127\.0\.0\.1/)
    assert.equal((await viewer.request.get(base + '/api/manage/workspace')).status(), 403)
    assert.equal((await viewer.request.post(base + '/api/manage/publish', {
      headers: { 'X-Studio': '1' }, data: {},
    })).status(), 403)

    const changedName = 'G0 ' + key + ' · R2'
    await editor.getByLabel('场景名', { exact: true }).fill(changedName)
    await editor.keyboard.press('Tab')
    await button(editor, '保存').click()
    await editor.getByText(/已保存 · r/).waitFor()
    const unchanged = await viewer.request.get(manifestUrl)
    assert.equal(unchanged.status(), 200)
    assert.deepEqual(await unchanged.json(), frozen)

    const secondRelease = await publish(editor)
    assert.notEqual(secondRelease.id, first.id)
    assert.equal((await viewer.request.get(base + '/api/releases/' + secondRelease.id + '/manifest')).status(), 403)

    await viewer.reload()
    await viewer.locator('.dcim-title strong').filter({ hasText: frozen.name }).waitFor()
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
    await put({ temperature: 26.7 })
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '26.7' }).waitFor()
    await put({ mode: 'ok', temperature: 24.1 })
    await viewer.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
    assert.deepEqual(await (await viewer.request.get(manifestUrl)).json(), frozen)
    await viewer.setViewportSize({ width: 390, height: 844 })
    await settle(viewer)
    assert.equal(await viewer.evaluate(() => document.body.scrollWidth), 390)
    assert.equal(await viewer.locator('input[type=password], .title').count(), 0)
    await viewer.screenshot({ path: evidence(key + '-mobile-390'), fullPage: true })
    console.log('G0/T01', key, '遥测连接次数', telemetryAttempts, '恢复后活动流', activeTelemetry.size)
    await viewer.close()
  }

  const restrictedEditor = await login(editorKey)
  await restrictedEditor.locator('.workspace-role').filter({ hasText: 'EDITOR' }).waitFor()
  for (const name of ['发布只读版', '发布设置', '管理数据源'])
    assert.equal(await button(restrictedEditor, name).count(), 0)
  assert.equal((await restrictedEditor.request.post(base + '/api/manage/publish', {
    headers: { 'X-Studio': '1' }, data: {},
  })).status(), 403)
  await restrictedEditor.screenshot({ path: evidence('editor-permission') })
  await restrictedEditor.close()
  await editor.close()

  const mobile = await newPage()
  await mobile.setViewportSize({ width: 390, height: 844 })
  const mobileRequests = []
  mobile.on('request', (request) => mobileRequests.push(request.url()))
  await mobile.goto(base)
  await mobile.getByText('请用电脑搭建，手机请打开已发布的查看链接', { exact: true }).waitFor()
  assert.equal(await mobile.locator('input, button, canvas').count(), 0)
  assert.equal(mobileRequests.filter((url) => url.includes('/api/')).length, 0)
  assert.equal(mobileRequests.filter((url) => url.includes('/assets/Editor-')).length, 0)
  await mobile.screenshot({ path: evidence('mobile-entry-390') })
  await mobile.close()

  const denied = await newPage()
  denied.setDefaultTimeout(10000)
  await denied.setViewportSize({ width: 390, height: 844 })
  const forbidden = denied.waitForResponse(
    (response) => response.url().endsWith('/api/releases/' + firstReleases.room.id + '/manifest'),
  )
  await denied.goto(base + '/?view=' + firstReleases.room.id)
  assert.equal((await forbidden).status(), 403)
  await denied.getByText('无法打开，请检查网络与分享权限', { exact: true }).waitFor()
  assert.equal(await denied.locator('.dcim-shell, .reading').count(), 0)
  await denied.screenshot({ path: evidence('mobile-no-token-390') })
  await denied.close()
})
