import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startTest } from '../apps/test-api/index.mjs'

const evidence = process.env.G4_2C2_EVIDENCE || 'evidence/g4-2c2'
async function shot(page, name) {
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, name + '.png') })
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function ready(page) {
  await page.locator('.work-host .load-complete').waitFor({ state: 'attached' })
}
async function choose(page, name, option) {
  await page.getByRole('combobox', { name, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
const short = id => id.slice(0, 8)

async function author(page, site) {
  const { a, b, c, work, data, base, headers, owner, key } = site
  const shared = structuredClone(work)
  delete shared.multiScene
  for (const page of shared.additionalPages) page.widgets[0].sceneRef = a.sceneId
  const original = await data('POST', 'works', { document: shared })
  const path = 'works/' + original.id
  const session = await page.request.post(base + '/api/login', { headers, data: { key: owner } })
  assert.equal(session.status(), 200)
  await page.addInitScript(id => localStorage.setItem('studio:last', id), a.sceneId)
  await page.goto(base)
  await button(page, '作品编排').click()
  await ready(page)
  await button(page, '启用多场景导航').click()
  for (const [tab, floor] of [['内部预案', c], ['二层', b]]) {
    await button(page.locator('.work-pages'), tab).click()
    const manifest = page.waitForResponse(r => r.url().includes('/previews/') && r.url().endsWith('/manifest'))
    await choose(page, '页面场景', floor.name + ' · ' + short(floor.sceneId))
    await manifest
    await ready(page)
  }
  for (const floor of [a, b]) {
    await choose(page, '定位设备', '列头柜 · ' + short(key(floor)))
    await choose(page, '首选位置', floor.name + ' · 列头柜 · ' + short(floor.nodes[0].id))
    await choose(page, '定位书签', '正面')
  }
  const save = page.waitForResponse(r => r.url().endsWith('/' + path) && r.request().method() === 'PUT')
  await button(page, '保存').click()
  assert.equal((await save).status(), 200)
  await page.locator('.save-state').filter({ hasText: '已保存' }).waitFor()
  await button(page, '发布').click()
  const dialog = page.getByRole('dialog').filter({ hasText: '发布作品' })
  await dialog.getByRole('checkbox', { name: '二层' }).check()
  for (const option of await dialog.locator('.multi-list input').all()) await option.check()
  await dialog.getByRole('checkbox', { name: '列头柜 · 未映射字段', exact: true }).check()
  const permission = dialog.getByRole('checkbox', { name: '允许导出当前异常巡检CSV', exact: true })
  assert.equal(await permission.isChecked(), false)
  await permission.check()
  await shot(page, '01-owner-grant')
  const response = page.waitForResponse(r => r.url().endsWith(path + '/releases') && r.request().method() === 'POST')
  await button(dialog, '确认发布').click()
  const r1 = await (await response).json()
  const request = (await response).request().postDataJSON()
  assert.equal(request.audience.inspectionExport, true)
  assert.equal(r1.number, 1, r1.error)
  await button(dialog, '关闭').click()
  await button(page, '发布').click()
  assert.equal(await dialog.getByRole('checkbox', { name: '允许导出当前异常巡检CSV', exact: true }).isChecked(), false)
  await shot(page, '02-new-default-off')
  await button(dialog, '取消').click()
  await page.close()
  return { r1, path }
}

async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startTest()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  let dir
  const site = await floorFixture(t, (_app, settings) => { dir = settings.STORAGE }, { env: { TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret, POLL_MS: '2000' } })
  const { a, b } = site
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 35
  a.bindings[0].rules = []
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].threshold = 30
  a.bindings[1].rules = []
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].threshold = 35
  b.bindings[0].rules = []
  const savedA = await site.data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await site.data('PUT', 'draft', b, { 'If-Match': '"0"' })
  const putDevice = async (id, patch) => {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + secret }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  await putDevice('B', { temperature: 66.9 })
  await putDevice('C', { tankLevel: 32.4 })
  await putDevice('A', { mode: 'missing-flow' })
  const body = site.releaseBody()
  body.audience.fields[site.key(a)] = ['value', 'field-0']
  return { ...site, dir, body, savedA, secret, upstream, putDevice }
}

async function openReader(open, site, release) {
  const page = await open()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(site.base + '/?work=' + release.id + '#' + release.token)
  await ready(page)
  return page
}
async function expectRevokedDownload(page, action) {
  let releaseRoute
  const started = new Promise(resolve => { releaseRoute = resolve })
  let releaseHeld
  const held = new Promise(resolve => { releaseHeld = resolve })
  await page.route('**/inspection-export.csv*', async route => {
    releaseRoute()
    await held
    await route.continue()
  }, { times: 1 })
  let downloaded = 0
  page.on('download', () => { downloaded++ })
  await page.locator('.inspection-download').click()
  await started
  await action()
  releaseHeld()
  await page.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
  assert.equal(downloaded, 0)
}

async function takeDownload(page, name) {
  const pending = page.waitForEvent('download')
  await page.locator('.inspection-download').click()
  const download = await pending
  await mkdir(evidence, { recursive: true })
  const path = join(evidence, name + '.csv')
  await download.saveAs(path)
  const bytes = await readFile(path)
  return { name: download.suggestedFilename(), text: bytes.toString('utf8'), bytes }
}

test('G4-2c2 Owner grants in UI and a read-only user downloads truthful scoped server CSV', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const editor = await open()
  await editor.setViewportSize({ width: 1440, height: 900 })
  const { r1, path } = await author(editor, site)
  const [published, publicView] = await site.snapshot(r1)
  const [locA, locB] = published.multiScene.locations
  const ductId = Object.keys(publicView.cards).find(id => id !== locA.deviceRef && id !== locB.deviceRef)
  const page = await openReader(open, site, r1)
  const exportRequests = []
  page.on('request', request => {
    if (request.url().includes('/inspection-export.csv')) exportRequests.push(request.url())
  })
  try {
    await page.locator('.inspection-download').waitFor()
    await page.locator('.floor-list [data-device="' + locA.deviceRef + '"]').filter({ hasText: '24.1' }).waitFor()
    await page.locator('.floor-list [data-device="' + locB.deviceRef + '"]').filter({ hasText: '66.9' }).waitFor()
    await page.locator('.floor-list [data-device="' + ductId + '"]').filter({ hasText: '32.4' }).waitFor()
    await page.getByLabel('筛选设备').fill('列头柜')
    const filtered = await takeDownload(page, 'filtered')
    assert.equal(filtered.name, 'inspection-current.csv')
    assert.ok(filtered.bytes[0] === 0xef && filtered.bytes[1] === 0xbb && filtered.bytes[2] === 0xbf)
    assert.match(filtered.text, /异常对象数","2/)
    assert.equal(filtered.text.includes('风道温度'), false)
    await shot(page, '03-filtered-download')

    await page.getByLabel('筛选设备').fill('')
    const full = await takeDownload(page, 'full')
    assert.match(full.text, /异常对象数","3/)
    assert.match(full.text, /66\.9/)
    assert.match(full.text, /无数据/)
    await button(page, '开始巡检').click()
    await page.locator('.inspection-panel[data-inspection="' + ductId + '"]').waitFor()
    const current = await takeDownload(page, 'inspection-device')
    assert.match(current.text, /异常对象数","1/)
    assert.match(current.text, /位置未配置/)
    await button(page.locator('.inspection-panel'), '退出巡检').click()
    await page.locator('.inspection-start').waitFor()

    await page.route('**/inspection-export.csv*', route => route.fulfill({ status: 500, body: 'failure' }), { times: 1 })
    await page.locator('.inspection-download').click()
    await page.locator('.inspection-export-message[role=alert]').filter({ hasText: '导出失败，请重试' }).waitFor()
    assert.equal(await page.locator('.inspection-download').isEnabled(), true)
    await shot(page, '04-download-failed')

    let releaseRoute
    const routeStarted = new Promise(resolve => { releaseRoute = resolve })
    let releaseHeld
    const held = new Promise(resolve => { releaseHeld = resolve })
    await page.route('**/inspection-export.csv*', async route => {
      releaseRoute()
      await held
      await route.continue()
    }, { times: 1 })
    let lateDownloads = 0
    const late = () => { lateDownloads++ }
    page.on('download', late)
    await page.locator('.inspection-download').click()
    await routeStarted
    assert.equal(await page.locator('.inspection-download').isDisabled(), true)
    assert.match(await page.locator('.inspection-download').innerText(), /正在生成/)
    await button(page.locator('.work-pages'), '二层').click()
    releaseHeld()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    assert.equal(lateDownloads, 0)
    page.off('download', late)

    await page.getByLabel('筛选设备').fill('不存在')
    const empty = await takeDownload(page, 'empty')
    assert.match(empty.text, /异常对象数","0/)
    assert.match(empty.text, /异常指标数","0/)
    await page.locator('.inspection-export-message').filter({ hasText: '当前范围无异常，已下载空截面' }).waitFor()
    await shot(page, '05-empty-download')
    for (const forbidden of [r1.token, site.a.sceneId, site.b.sceneId, site.key(site.a), site.key(site.b), 'sourceVersion', 'fieldPath', '/metrics/']) {
      for (const text of [filtered.text, full.text, current.text, empty.text]) assert.equal(text.includes(forbidden), false, 'CSV 含敏感内容')
      for (const url of exportRequests) assert.equal(url.includes(forbidden), false, '导出请求含敏感内容')
    }
    assert.ok(exportRequests.every(url => !url.includes('readings=')))
    const closing = await openReader(open, site, r1)
    await closing.locator('.inspection-download').waitFor()
    let releaseClose
    const closeStarted = new Promise(resolve => { releaseClose = resolve })
    let releaseClosed
    const closed = new Promise(resolve => { releaseClosed = resolve })
    await closing.route('**/inspection-export.csv*', async route => {
      releaseClose()
      await closed
      await route.continue().catch(() => {})
    }, { times: 1 })
    await closing.locator('.inspection-download').click()
    await closeStarted
    await closing.close()
    releaseClosed()
    await page.close()
    t.diagnostic('Owner checkbox, default reset, real BOM, full/filter/current-device/empty CSV, HTTP failure and scene-change/unmount late abort passed.')
  } catch (error) {
    await shot(page, 'failure')
    throw error
  }
})

test('G4-2c2 legacy, copy, cross-release, revoke and expiry keep export denied', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const work = await site.data('POST', 'works', { document: site.work })
  const path = 'works/' + work.id
  const granted = await site.data('POST', path + '/releases', { ...site.body, audience: { ...site.body.audience, inspectionExport: true } })
  const legacy = await site.data('POST', path + '/releases', site.body)
  const copied = await site.data('POST', path + '/copies', { revision: 0 })
  const copiedRelease = await site.data('POST', 'works/' + copied.id + '/releases', site.body)
  for (const release of [legacy, copiedRelease]) {
    const page = await openReader(open, site, release)
    await page.locator('.floor-list').waitFor()
    assert.equal(await page.locator('.inspection-download').count(), 0)
    assert.equal((await page.request.get(site.base + '/api/work-releases/' + release.id + '/capabilities')).status(), 200)
    await page.close()
  }
  const page = await openReader(open, site, granted)
  await page.locator('.inspection-download').waitFor()
  const cross = await page.request.get(site.base + '/api/work-releases/' + legacy.id + '/capabilities')
  assert.equal(cross.status(), 403)
  await expectRevokedDownload(page, async () => {
    assert.equal((await site.request('DELETE', 'work-releases/' + granted.id)).statusCode, 200)
  })
  await shot(page, '06-revoked')
  await page.close()

  const expired = await site.data('POST', path + '/releases', { ...site.body, audience: { ...site.body.audience, inspectionExport: true } })
  const expiredPage = await openReader(open, site, expired)
  await expiredPage.locator('.inspection-download').waitFor()
  await expectRevokedDownload(expiredPage, async () => {
    const db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
    db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.id)
    db.close()
  })
  await shot(expiredPage, '07-expired')
  await expiredPage.close()

  const legacyScene = await site.data('POST', 'publish', { scene: site.a.sceneId, revision: site.savedA.revision, days: 1 })
  const session = await fetch(site.base + '/api/releases/' + legacyScene.id + '/session', {
    method: 'POST', headers: { ...site.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: legacyScene.token }),
  })
  assert.equal(session.status, 200)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const manifest = await fetch(site.base + '/api/releases/' + legacyScene.id + '/manifest', { headers: { ...site.headers, cookie } })
  assert.equal(manifest.status, 200)
})
