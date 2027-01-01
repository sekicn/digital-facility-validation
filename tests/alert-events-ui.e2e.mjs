import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startAlertEventSource } from './alert-event-source.mjs'

const evidence = process.env.G4_3B_EVIDENCE || 'evidence/g4-3b'
async function shot(page, name) {
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, name + '.png') })
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function ready(page) {
  await page.locator('.work-host .load-complete').waitFor({ state: 'attached' })
}
async function paint(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}
async function choose(page, name, option) {
  await page.getByRole('combobox', { name, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
const short = id => id.slice(0, 8)
const eventFixture = entries => entries.map(([key, deviceId], index) => ({
  key, deviceId,
  occurredAt: new Date(Date.UTC(2026, 11, 31, 23, 40 + index)).toISOString(),
  changedAt: new Date(Date.UTC(2026, 11, 31, 23, 50 + index)).toISOString(),
  severity: deviceId === 'B' || key === 'a-1' ? 'critical' : 'warning', state: 'active',
}))
const scrollEvents = eventFixture([
  ['a-01', 'A'], ['a-02', 'A'], ['c-01', 'C'], ['a-03', 'A'],
  ['a-04', 'A'], ['b-0', 'B'], ['a-05', 'A'], ['b-1', 'B'],
  ['a-06', 'A'], ['c-02', 'C'], ['a-07', 'A'], ['b-2', 'B'],
])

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
  const permission = dialog.getByRole('checkbox', { name: '允许查看上游活动告警', exact: true })
  assert.equal(await permission.isChecked(), false)
  await permission.check()
  await shot(page, '01-owner-grant')
  const response = page.waitForResponse(r => r.url().endsWith(path + '/releases') && r.request().method() === 'POST')
  await button(dialog, '确认发布').click()
  const r1 = await (await response).json()
  const request = (await response).request().postDataJSON()
  assert.equal(request.audience.alertEvents, true)
  assert.equal(request.audience.inspectionExport, false)
  assert.equal(r1.number, 1, r1.error)
  await button(dialog, '关闭').click()
  await button(page, '发布').click()
  assert.equal(await dialog.getByRole('checkbox', { name: '允许查看上游活动告警', exact: true }).isChecked(), false)
  await shot(page, '02-new-default-off')
  await button(dialog, '取消').click()
  await page.close()
  return { r1, path }
}

async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startAlertEventSource()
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
  const body = site.releaseBody()
  body.audience.fields[site.key(a)] = ['value', 'field-0']
  return { ...site, dir, body, savedA, secret, upstream }
}
async function openReader(open, site, release) {
  const page = await open()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => { window.__scrollHistory = [] })
  if (process.env.G4_3B_DEBUG) {
    await page.addInitScript(() => {
      const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      Object.defineProperty(Element.prototype, 'scrollTop', {
        ...descriptor,
        set(value) {
          if (this.classList.contains('floor-list')) console.log('G4-3b-scroll-assign', value, this.scrollHeight)
          if (this.classList.contains('alert-list')) console.log('G4-3b-alert-scroll-assign', value, this.scrollHeight)
          return descriptor.set.call(this, value)
        },
      })
    })
    page.on('console', message => {
      if (message.text().includes('scroll-')) console.log(message.text())
    })
  }
  await page.goto(site.base + '/?work=' + release.id + '#' + release.token)
  await ready(page)
  return page
}

test('G4-3b authorized upstream alert events remain separate, interactive and truthful in real Chrome', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const editor = await open()
  await editor.setViewportSize({ width: 1440, height: 900 })
  const { r1 } = await author(editor, site)
  const [published, publicView] = await site.snapshot(r1)
  const [locA, locB] = published.multiScene.locations
  const ductId = Object.keys(publicView.cards).find(id => id !== locA.deviceRef && id !== locB.deviceRef)
  const page = await openReader(open, site, r1)
  const host = page.locator('.work-host')
  const section = page.locator('.alert-events')
  const alertList = section.locator('.alert-list')
  const directory = page.locator('.floor-list')
  try {
    await section.waitFor()
    assert.match(await section.locator('.alert-heading').innerText(), /4 事件 · 3 设备/)
    assert.equal(await alertList.locator('button').count(), 4)
    assert.equal(await alertList.locator('[data-device="' + locA.deviceRef + '"]').count(), 2)
    assert.match(await alertList.locator('[data-event-key="b-1"]').innerText(), /二层/)
    assert.match(await alertList.locator('[data-event-key="c-1"]').innerText(), /位置未配置/)
    assert.match(await section.innerText(), /source-1/)
    assert.match(await section.innerText(), /发生/)
    assert.match(await section.innerText(), /变更/)
    assert.match(await section.innerText(), /最近同步/)
    assert.match(await page.locator('.attention-toggle').innerText(), /2/)
    assert.equal(await page.locator('.inspection-download').count(), 0)
    await shot(page, '02-alert-events')
    const alertVisual = await section.evaluate(element => {
      const heading = element.querySelector('h2')
      const range = document.createRange()
      range.selectNode(heading.firstChild)
      const titleLines = range.getClientRects().length
      const cards = [...element.querySelectorAll('.alert-list button')].map(button => ({
        key: button.dataset.eventKey, clientHeight: button.clientHeight, scrollHeight: button.scrollHeight,
        overflow: button.scrollHeight - button.clientHeight,
      }))
      return { titleLines, cards }
    })
    t.diagnostic('G4-4b alert visual baseline ' + JSON.stringify(alertVisual))
    assert.equal(alertVisual.titleLines, 1)
    assert.ok(alertVisual.cards.every(card => card.overflow <= 1))

    await page.getByLabel('筛选设备').fill('列头柜')
    await directory.locator('[data-device="' + locA.deviceRef + '"]').click()
    await page.locator('.model-tag[aria-pressed=true]').waitFor()
    const pose = () => page.locator('.model-tag[aria-pressed=true]').evaluate(element => [parseFloat(element.style.left), parseFloat(element.style.top)])
    const originalPose = await pose()
    await site.upstream.patch({ events: scrollEvents })
    await section.locator('.alert-refresh').click()
    await section.locator('.alert-heading').filter({ hasText: '12 事件 · 3 设备' }).waitFor()
    assert.equal(await alertList.locator('button').count(), 10)
    const alertScroll = await alertList.evaluate(element => {
      element.style.maxHeight = '140px'
      const target = element.querySelector('[data-event-key="b-1"]')
      const container = element.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      const targetTop = element.scrollTop + rect.top - container.top
      element.scrollTop = Math.max(1, targetTop - (element.clientHeight - rect.height) / 2)
      return element.scrollTop
    })
    const directoryScroll = await directory.evaluate(element => {
      element.style.maxHeight = '120px'
      element.scrollTop = element.scrollHeight
      return element.scrollTop
    })
    assert.ok(alertScroll > 0 && directoryScroll > 0)
    const target = alertList.locator('[data-event-key="b-1"]')
    const targetBounds = await target.boundingBox()
    const listBounds = await alertList.boundingBox()
    assert.ok(targetBounds && listBounds)
    assert.ok(targetBounds.y >= listBounds.y && targetBounds.y + targetBounds.height <= listBounds.y + listBounds.height)
    await page.evaluate(() => {
      window.__alertPointer = []
      for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
        const target = event.target instanceof Element && event.target.closest('[data-event-key="b-1"]')
        if (target) window.__alertPointer.push({ type, scrollTop: document.querySelector('.alert-list')?.scrollTop })
      }, { capture: true, once: true })
    })
    await page.mouse.click(targetBounds.x + targetBounds.width / 2, targetBounds.y + targetBounds.height / 2)
    await page.locator('.work-host[data-page="second"]').waitFor()
    assert.equal(await host.getAttribute('data-selected'), locB.nodeRef)
    const pointer = await page.evaluate(() => window.__alertPointer)
    assert.deepEqual(pointer.map(entry => entry.type), ['pointerdown', 'click'])
    assert.deepEqual(pointer.map(entry => entry.scrollTop), [alertScroll, alertScroll])
    await shot(page, '03-cross-floor')
    await button(page.locator('.work-pages'), '返回').click()
    await page.locator('.work-host[data-page="overview"]').waitFor()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    await paint(page)
    const returnedAlertScroll = await alertList.evaluate(element => element.scrollTop)
    t.diagnostic('G4-3b visible coordinate ' + JSON.stringify({ alertScroll, targetBounds, listBounds, pointer, returnedAlertScroll }))
    assert.equal(await page.getByLabel('筛选设备').inputValue(), '列头柜')
    assert.equal(returnedAlertScroll, alertScroll)
    assert.equal(await directory.evaluate(element => element.scrollTop), directoryScroll)
    assert.deepEqual(await pose(), originalPose)
    await shot(page, '03-return-restored')

    const lastSync = await section.locator('.alert-sources small').innerText()
    await site.upstream.patch({ mode: 'limited' })
    await section.locator('.alert-refresh').click()
    await section.locator('[data-quality="stale"]').waitFor()
    assert.equal(await alertList.locator('button').count(), 10)
    assert.equal(await section.locator('.alert-sources small').innerText(), lastSync)
    assert.match(await section.innerText(), /当前同步过期/)
    assert.deepEqual(await pose(), originalPose)
    await shot(page, '04-stale')

    await site.upstream.patch({ mode: 'ok', events: [
      { key: 'a-1', deviceId: 'A', occurredAt: '2026-12-31T23:50:00.000Z', changedAt: '2026-12-31T23:55:00.000Z', severity: 'critical', state: 'active' },
      { key: 'a-2', deviceId: 'A', occurredAt: '2026-12-31T23:51:00.000Z', changedAt: '2026-12-31T23:56:00.000Z', severity: 'warning', state: 'cleared' },
    ] })
    await section.locator('.alert-refresh').click()
    await section.locator('.alert-heading').filter({ hasText: '1 事件 · 1 设备' }).waitFor()
    assert.equal(await alertList.locator('[data-event-key="a-2"]').count(), 0)
    assert.deepEqual(await pose(), originalPose)

    await site.upstream.patch({ events: [] })
    await section.locator('.alert-refresh').click()
    await section.locator('.alert-status').filter({ hasText: '当前无活动事件' }).waitFor()
    assert.equal(await alertList.locator('button').count(), 0)
    await shot(page, '05-empty')
    await site.upstream.patch({ includeEvents: false })
    await section.locator('.alert-refresh').click()
    await section.locator('.alert-status').filter({ hasText: '上游未提供活动事件' }).waitFor()
    await shot(page, '06-unavailable')

    let releaseRoute
    const started = new Promise(resolve => { releaseRoute = resolve })
    let releaseHeld
    const held = new Promise(resolve => { releaseHeld = resolve })
    await page.route('**/alert-events', async route => {
      releaseRoute()
      await held
      await route.continue()
    }, { times: 1 })
    await section.locator('.alert-refresh').click()
    await started
    await button(page.locator('.work-pages'), '二层').click()
    releaseHeld()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    assert.equal(await alertList.locator('[data-event-key="a-3"]').count(), 0)
    await page.close()
    t.diagnostic('Owner alertEvents grant, public source/times/location, same-device events, stale cache, true empty/unavailable, cross-floor return and late abort passed.')
  } catch (error) {
    await shot(page, 'failure')
    throw error
  }
})

test('G4-3b denied releases, copies, revoke and expiry keep activity events hidden and old Scene valid', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const work = await site.data('POST', 'works', { document: site.work })
  const path = 'works/' + work.id
  const legacy = await site.data('POST', path + '/releases', site.body)
  const copied = await site.data('POST', path + '/copies', { revision: 0 })
  const copiedRelease = await site.data('POST', 'works/' + copied.id + '/releases', site.body)
  for (const release of [legacy, copiedRelease]) {
    const page = await openReader(open, site, release)
    await page.locator('.floor-list').waitFor()
    assert.equal(await page.locator('.alert-events').count(), 0)
    await page.close()
  }
  const granted = await site.data('POST', path + '/releases', { ...site.body, audience: { ...site.body.audience, alertEvents: true } })
  const page = await openReader(open, site, granted)
  await page.locator('.alert-events').waitFor()
  assert.equal((await site.request('DELETE', 'work-releases/' + granted.id)).statusCode, 200)
  await page.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
  await shot(page, '07-revoked')
  await page.close()

  const expired = await site.data('POST', path + '/releases', { ...site.body, audience: { ...site.body.audience, alertEvents: true } })
  const expiredPage = await openReader(open, site, expired)
  await expiredPage.locator('.alert-events').waitFor()
  const db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.id)
  db.close()
  await expiredPage.locator('.alert-refresh').click()
  await expiredPage.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
  await shot(expiredPage, '08-expired')
  await expiredPage.close()

  const legacyScene = await site.data('POST', 'publish', { scene: site.b.sceneId, revision: 1, days: 1 })
  const session = await fetch(site.base + '/api/releases/' + legacyScene.id + '/session', {
    method: 'POST', headers: { ...site.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: legacyScene.token }),
  })
  assert.equal(session.status, 200)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const manifest = await fetch(site.base + '/api/releases/' + legacyScene.id + '/manifest', { headers: { ...site.headers, cookie } })
  assert.equal(manifest.status, 200)
})
