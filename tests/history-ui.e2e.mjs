import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startHistorySource, defaultHistorySamples } from './history-source.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

const evidence = process.env.G4_4B_EVIDENCE || 'evidence/g4-4b'
async function shot(page, name) {
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, name + '.png') })
}
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
async function choose(scope, name, option) {
  await scope.getByRole('combobox', { name, exact: true }).click()
  await scope.getByRole('option', { name: option, exact: true }).click()
}
async function ready(page) {
  try {
    await page.locator('.work-host .load-complete').waitFor({ state: 'attached' })
  } catch (error) {
    console.log('G4-GATE ready failure ' + (await page.locator('body').innerText()).slice(0, 800))
    await shot(page, 'reader-load-failure')
    throw error
  }
}
async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startHistorySource()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  const liveEndpoint = upstream.url + '/live/devices'
  const historyEndpoint = upstream.url + '/history'
  const rules = [liveEndpoint, historyEndpoint].map(endpoint => ({ endpoint, mode: 'collection', protocol: 'rest', addresses: ['127.0.0.1'] }))
  let dir
  const site = await floorFixture(t, (_app, settings) => { dir = settings.STORAGE }, {
    env: {
      TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret, POLL_MS: '2000',
      REST_ALLOWLIST: JSON.stringify(rules), SOURCE_MASTER_KEY: randomBytes(32).toString('base64'),
    },
  })
  return { ...site, dir, secret, upstream, liveEndpoint, historyEndpoint }
}
const short = id => id.slice(0, 8)

async function author(page, site, permissions = {}) {
  const access = { history: true, alertEvents: false, inspectionExport: false, ...permissions }
  const { a, b, c, base, headers, owner, key, upstream, liveEndpoint, historyEndpoint } = site
  const login = await page.request.post(base + '/api/login', { headers, data: { key: owner } })
  assert.equal(login.status(), 200)
  await page.addInitScript(id => localStorage.setItem('studio:last', id), a.sceneId)
  await page.goto(base)
  await page.getByRole('button', { name: '数据绑定', exact: true }).first().click()
  await button(page, '管理数据源').click()
  const sourceDialog = page.getByRole('dialog').filter({ hasText: '数据源' })
  await sourceDialog.getByLabel('名称', { exact: true }).fill('历史合成源')
  await sourceDialog.getByLabel('已批准资源', { exact: true }).fill(liveEndpoint)
  await sourceDialog.getByRole('checkbox', { name: '需要上游凭据' }).check()
  await sourceDialog.getByLabel('历史 REST 端点（可选）', { exact: true }).fill(upstream.url + '/unapproved-history')
  await button(sourceDialog, '登记来源').click()
  await sourceDialog.getByRole('alert').filter({ hasText: '历史数据源目标未在部署白名单登记' }).waitFor()
  await sourceDialog.getByLabel('历史 REST 端点（可选）', { exact: true }).fill(historyEndpoint)
  const createdResponse = page.waitForResponse(r => r.url().endsWith('/api/manage/sources') && r.request().method() === 'POST')
  const workspaceResponse = page.waitForResponse(r => r.url().includes('/api/manage/workspace') && r.status() === 200)
  await button(sourceDialog, '登记来源').click()
  const created = await createdResponse
  assert.equal(created.status(), 200)
  const sourceId = created.request().postDataJSON() && (await created.json()).id
  assert.equal(created.request().postDataJSON().historyEndpoint, historyEndpoint)
  await workspaceResponse
  await sourceDialog.getByLabel('上游凭据', { exact: true }).fill(site.secret)
  const secretResponse = page.waitForResponse(r => r.url().endsWith('/api/manage/sources/' + sourceId + '/secret'))
  await button(sourceDialog, '更新凭据').click()
  assert.equal((await secretResponse).status(), 204)
  assert.equal((await sourceDialog.innerText()).includes(liveEndpoint), false)
  assert.equal((await sourceDialog.innerText()).includes(historyEndpoint), false)
  assert.equal((await sourceDialog.innerText()).includes(site.secret), false)
  await shot(page, '01-owner-history-source')
  await button(sourceDialog, '关闭').click()

  for (const binding of [...a.bindings, ...b.bindings]) binding.sourceVersion = sourceId
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 35
  a.bindings[0].rules = []
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].valueType = 'string'
  a.bindings[1].threshold = 30
  a.bindings[1].rules = []
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].threshold = 35
  b.bindings[0].rules = []
  const savedA = await site.data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await site.data('PUT', 'draft', b, { 'If-Match': '"0"' })
  const shared = structuredClone(site.work)
  delete shared.multiScene
  for (const page of shared.additionalPages) page.widgets[0].sceneRef = a.sceneId
  const original = await site.data('POST', 'works', { document: shared })
  const path = 'works/' + original.id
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
  const permission = dialog.getByRole('checkbox', { name: '允许查看历史测点趋势', exact: true })
  assert.equal(await permission.isChecked(), false)
  assert.equal(await dialog.getByRole('checkbox', { name: '允许查看上游活动告警', exact: true }).isChecked(), false)
  assert.equal(await dialog.getByRole('checkbox', { name: '允许导出当前异常巡检CSV', exact: true }).isChecked(), false)
  if (access.history) await permission.check()
  if (access.alertEvents) await dialog.getByRole('checkbox', { name: '允许查看上游活动告警', exact: true }).check()
  if (access.inspectionExport) await dialog.getByRole('checkbox', { name: '允许导出当前异常巡检CSV', exact: true }).check()
  await shot(page, '02-owner-history-grant')
  const response = page.waitForResponse(r => r.url().endsWith(path + '/releases') && r.request().method() === 'POST')
  await button(dialog, '确认发布').click()
  const r1 = await (await response).json()
  const request = (await response).request().postDataJSON()
  assert.equal(request.audience.history, access.history)
  assert.equal(request.audience.alertEvents, access.alertEvents)
  assert.equal(request.audience.inspectionExport, access.inspectionExport)
  assert.equal(r1.number, 1, r1.error)
  await button(dialog, '关闭').click()
  await button(page, '发布').click()
  assert.equal(await dialog.getByRole('checkbox', { name: '允许查看历史测点趋势', exact: true }).isChecked(), false)
  assert.equal(await dialog.getByRole('checkbox', { name: '允许查看上游活动告警', exact: true }).isChecked(), false)
  assert.equal(await dialog.getByRole('checkbox', { name: '允许导出当前异常巡检CSV', exact: true }).isChecked(), false)
  await shot(page, '03-history-default-off')
  await button(dialog, '取消').click()
  const body = site.releaseBody(true, 1)
  body.audience.fields[key(a)] = ['value', 'field-0']
  return { r1, path, body, savedA, sourceId }
}

async function openReader(page, site, release, device = 'rack-a', options = {}) {
  page.on('response', response => {
    if (response.status() >= 400) console.log('G4-GATE HTTP ' + response.status() + ' ' + response.url())
  })
  await page.setViewportSize(options.viewport ?? { width: 1440, height: 900 })
  await page.addInitScript(now => { Date.now = () => now }, Date.parse('2027-01-01T04:00:00.000Z'))
  await page.goto(site.base + '/?work=' + release.id + '#' + release.token)
  await ready(page)
  try {
    await page.locator('.floor-list [data-device="' + device + '"]').click()
  } catch (error) {
    console.log('G4-GATE openReader click failure ' + JSON.stringify(await page.evaluate(() => {
      const box = selector => {
        const rect = document.querySelector(selector)?.getBoundingClientRect()
        return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      }
      const target = box('.floor-list [data-device]')
      const directory = box('.floor-directory')
      const point = target ? [target.x + target.width / 2, target.y + target.height / 2] : []
      const hit = point.length ? document.elementFromPoint(...point) : null
      return {
        viewport: [innerWidth, innerHeight], target, directory, point,
        hit: hit ? { tag: hit.tagName, className: hit.className, text: hit.textContent?.slice(0, 80) } : null,
        scroll: document.querySelector('.floor-directory') && {
          height: document.querySelector('.floor-directory').clientHeight,
          content: document.querySelector('.floor-directory').scrollHeight,
        },
      }
    })))
    await shot(page, 'reader-' + (options.viewport?.width ?? 1440) + '-failure')
    throw error
  }
  if (options.trend === false) return { dialog: null, firstRequest: null }
  await button(page, '历史趋势').waitFor()
  const request = page.waitForRequest(r => r.url().includes('/history?'))
  await button(page, '历史趋势').click()
  const firstRequest = await request
  const dialog = page.getByRole('dialog', { name: '历史测点趋势' })
  await dialog.locator('.history-chart').waitFor()
  return { dialog, firstRequest }
}
const pose = page => page.locator('.model-tag[aria-pressed=true]').evaluate(element => [parseFloat(element.style.left), parseFloat(element.style.top)])

test('G4-4b Owner configures history access and read-only trend interactions preserve real data and camera', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const editor = await open()
  await editor.setViewportSize({ width: 1440, height: 900 })
  const { r1 } = await author(editor, site)
  const [published] = await site.snapshot(r1)
  const [locA, locB] = published.multiScene.locations
  await editor.close()
  const page = await open()
  const historyUrls = []
  page.on('request', request => {
    if (request.url().includes('/history?')) historyUrls.push(new URL(request.url()))
  })
  try {
    const originalPose = await (async () => {
      const { dialog, firstRequest } = await openReader(page, site, r1, locA.deviceRef)
      const url = new URL(firstRequest.url())
      assert.equal(url.searchParams.get('device'), locA.deviceRef)
      assert.equal(url.searchParams.get('metric'), 'metric-1')
      assert.equal(url.searchParams.get('from'), '2027-01-01T00:00:00.000Z')
      assert.equal(url.searchParams.get('to'), '2027-01-01T04:00:00.000Z')
      assert.equal(url.searchParams.get('timeZone'), 'Asia/Shanghai')
      assert.equal(url.searchParams.get('intervalSeconds'), '3600')
      assert.equal(url.searchParams.get('aggregation'), 'avg')
      assert.equal(await dialog.locator('tbody tr').count(), 4)
      assert.match(await dialog.locator('tbody').innerText(), /15\.0 °C/)
      assert.match(await dialog.locator('tbody').innerText(), /20\.0 °C/)
      assert.match(await dialog.locator('tbody').innerText(), /40\.0 °C/)
      assert.match(await dialog.locator('tbody').innerText(), /—/)
      assert.equal(await dialog.locator('.history-chart polyline').count(), 1)
      assert.equal(await dialog.locator('.history-chart circle').count(), 3)
      assert.match(await dialog.locator('figcaption').innerText(), /4 个真实样本/)
      assert.match(await dialog.locator('figcaption').innerText(), /75%/)
      assert.match(await dialog.locator('figcaption').innerText(), /末次同步/)
      await shot(page, '04-history-live')
      return pose(page)
    })()
    const dialog = page.getByRole('dialog', { name: '历史测点趋势' })

    await site.upstream.patch({ delayMs: 1000 })
    const olderRequest = page.waitForRequest(r => r.url().includes('/history?'))
    await choose(dialog, '时间窗口', '最近 24 小时')
    await olderRequest
    await choose(dialog, '测点', '未映射字段')
    await site.upstream.patch({ delayMs: 0, samples: [] })
    await dialog.locator('.history-empty').waitFor()
    assert.equal(await dialog.locator('.history-chart').count(), 0)
    await page.waitForTimeout(1100)
    assert.equal((await dialog.innerText()).includes('40.0'), false)
    await shot(page, '05-history-empty-late-cleared')

    await site.upstream.patch({ samples: defaultHistorySamples() })
    await choose(dialog, '测点', '乙站进风')
    await dialog.locator('.history-chart').waitFor()
    await choose(dialog, '聚合方式', '最大值')
    await choose(dialog, '时区', 'UTC')
    await choose(dialog, '时间窗口', '最近 7 天')
    await dialog.locator('tbody tr').filter({ hasText: '20.0 °C' }).first().waitFor()
    assert.equal(historyUrls.at(-1).searchParams.get('aggregation'), 'max')
    assert.equal(historyUrls.at(-1).searchParams.get('timeZone'), 'UTC')
    assert.equal(historyUrls.at(-1).searchParams.get('from'), '2026-12-25T04:00:00.000Z')
    await choose(dialog, '设备', '列头柜 · ' + locB.deviceRef)
    await dialog.locator('.history-empty').waitFor()
    assert.deepEqual(await pose(page), originalPose)
    await site.upstream.patch({ delayMs: 1000 })
    await button(dialog, '刷新').click()
    await button(dialog, '关闭').click()
    assert.equal(await dialog.count(), 0)
    await page.waitForTimeout(1100)
    assert.deepEqual(await pose(page), originalPose)
    await button(page.locator('.work-pages'), '二层').click()
    await page.locator('.work-host[data-page="second"]').waitFor()
    assert.equal(await page.getByRole('dialog', { name: '历史测点趋势' }).count(), 0)
    t.diagnostic('G4-4b live points [15,20,null,40], metric/device/window changes, late abort, max/UTC and camera preservation passed.')
  } catch (error) {
    await shot(page, 'history-main-failure')
    throw error
  } finally { await page.close() }
})

test('G4-4b history states and denied, revoked, expired, legacy, copied and terminal releases stay safe', { timeout: 120000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const editor = await open()
  await editor.setViewportSize({ width: 1440, height: 900 })
  const { r1, path, body } = await author(editor, site)
  const [published] = await site.snapshot(r1)
  const [locA] = published.multiScene.locations
  await editor.close()
  const page = await open()
  try {
    const { dialog } = await openReader(page, site, r1, locA.deviceRef)
    for (const mode of ['limited', 'offline']) {
      await site.upstream.patch({ mode })
      await button(dialog, '刷新').click()
      await dialog.locator('.history-stale').waitFor()
      assert.equal(await dialog.locator('.history-chart').count(), 0)
      assert.match(await dialog.locator('figcaption').innerText(), /末次同步/)
    }
    await shot(page, '06-history-stale')
    await site.upstream.patch({ mode: 'ok', samples: [] })
    await button(dialog, '刷新').click()
    await dialog.locator('.history-empty').waitFor()
    await site.upstream.patch({ samples: defaultHistorySamples() })
    await button(dialog, '刷新').click()
    await dialog.locator('.history-chart').waitFor()
    await site.upstream.patch({ includeSamples: false })
    await button(dialog, '刷新').click()
    await dialog.locator('.history-unavailable').waitFor()
    assert.equal(await dialog.locator('.history-chart').count(), 0)
    await site.upstream.patch({ includeSamples: true, mode: 'invalid' })
    await button(dialog, '刷新').click()
    await dialog.locator('.history-error').waitFor()
    await site.upstream.patch({ mode: 'ok', delayMs: 1000 })
    await button(dialog, '刷新').click()
    assert.equal((await site.request('DELETE', 'work-releases/' + r1.id)).statusCode, 200)
    await page.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
    assert.equal(await page.getByRole('dialog', { name: '历史测点趋势' }).count(), 0)
    await shot(page, '07-history-revoked')

    const expired = await site.data('POST', path + '/releases', { ...body, audience: { ...body.audience, history: true } })
    const [expiredPublic] = await site.snapshot(expired)
    const expiredPage = await open()
    const expiredTrend = await openReader(expiredPage, site, expired, expiredPublic.multiScene.locations[0].deviceRef)
    const db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
    db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.id)
    db.close()
    await button(expiredTrend.dialog, '刷新').click()
    await expiredPage.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
    await shot(expiredPage, '08-history-expired')
    await expiredPage.close()

    const denied = await site.data('POST', path + '/releases', body)
    const copied = await site.data('POST', path + '/copies', { revision: 1 })
    const copiedRelease = await site.data('POST', 'works/' + copied.id + '/releases', { ...body, revision: 0 })
    for (const release of [denied, copiedRelease]) {
      const [deniedPublic] = await site.snapshot(release)
      const deniedPage = await open()
      await deniedPage.goto(site.base + '/?work=' + release.id + '#' + release.token)
      await ready(deniedPage)
      await deniedPage.locator('.floor-list [data-device="' + deniedPublic.multiScene.locations[0].deviceRef + '"]').click()
      await deniedPage.locator('.floor-detail').waitFor()
      assert.equal(await button(deniedPage, '历史趋势').count(), 0)
      await deniedPage.close()
    }
    assert.equal((await site.request('POST', 'terminals', { release: denied.id, label: '历史终端', authorizedUntil: Date.now() + 60000 })).statusCode, 400)
    const singleWork = await site.data('POST', 'works', { document: newWork(site.a.sceneId) })
    const single = await site.request('POST', 'works/' + singleWork.id + '/releases', {
      revision: 0,
      audience: {
        scenes: { [site.a.sceneId]: 'floor-a' }, devices: { [site.key(site.a)]: 'rack-a' },
        fields: { [site.key(site.a)]: ['value', 'field-0'] }, history: true,
      },
    })
    assert.equal(single.statusCode, 400)
    const legacy = await site.data('POST', 'publish', { scene: site.b.sceneId, revision: 1, days: 1 })
    const session = await fetch(site.base + '/api/releases/' + legacy.id + '/session', {
      method: 'POST', headers: { ...site.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: legacy.token }),
    })
    assert.equal(session.status, 200)
    t.diagnostic('G4-4b stale/offline/empty/recovery/unavailable/error, revoke/expiry, old/copy/single/terminal denials passed.')
  } catch (error) {
    await shot(page, 'history-denials-failure')
    throw error
  } finally { await page.close() }
})

test('G4-GATE combined alert, history and CSV permissions work at 390px and 1080p with independent denials', { timeout: 180000 }, async t => {
  const open = await browserTest(t)
  const site = await fixture(t)
  const editor = await open()
  await editor.setViewportSize({ width: 1440, height: 900 })
  const { r1, path, body, sourceId } = await author(editor, site, { alertEvents: true, inspectionExport: true })
  const [locA, locB] = r1.document.multiScene.locations
  await editor.close()
  const observations = []
  async function combined(viewport, label) {
    const page = await open()
    const { dialog, firstRequest } = await openReader(page, site, r1, locA.deviceRef, { viewport })
    try {
    const url = new URL(firstRequest.url())
    assert.equal(url.searchParams.get('device'), locA.deviceRef)
    assert.equal(url.searchParams.get('from'), '2027-01-01T00:00:00.000Z')
    assert.equal(url.searchParams.get('to'), '2027-01-01T04:00:00.000Z')
    assert.equal(await dialog.locator('tbody tr').count(), 4)
    assert.deepEqual(await dialog.locator('tbody tr td:nth-child(3)').allTextContents(), ['15.0 °C', '20.0 °C', '—', '40.0 °C'])
    await shot(page, label + '-history')
    const layout = await page.evaluate(() => {
      const host = document.querySelector('.work-host').getBoundingClientRect()
      const frame = document.querySelector('.history-dialog').getBoundingClientRect()
      return {
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
        host: { left: host.left, right: host.right },
        dialog: { left: frame.left, right: frame.right },
      }
    })
    assert.ok(layout.documentWidth <= viewport.width, JSON.stringify(layout))
    assert.ok(layout.host.left >= 0 && layout.host.right <= viewport.width, JSON.stringify(layout))
    assert.ok(layout.dialog.left >= 0 && layout.dialog.right <= viewport.width, JSON.stringify(layout))
    const table = await dialog.locator('.history-table-scroll').evaluate(element => {
      const result = {
        tabIndex: element.tabIndex, role: element.getAttribute('role'),
        theadPosition: getComputedStyle(element.querySelector('thead')).position,
        clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      }
      if (element.scrollWidth > element.clientWidth) {
        element.scrollLeft = element.scrollWidth
        result.scrolled = element.scrollLeft > 0
      } else result.scrolled = true
      return result
    })
    assert.equal(table.scrolled, true)
    if (viewport.width < 500) {
      const scrolled = await dialog.evaluate(element => {
        const before = element.scrollTop
        element.scrollTop = element.scrollHeight
        return { before, after: element.scrollTop }
      })
      assert.ok(scrolled.after > scrolled.before, JSON.stringify(scrolled))
      await shot(page, label + '-scrolled')
    }
    observations.push({ label, ...layout, table })
    await button(dialog, '关闭').click()
    assert.equal(await dialog.count(), 0)

    const section = page.locator('.alert-events')
    await section.waitFor()
    assert.equal(await section.locator('.alert-list button').count(), 4)
    const visual = await section.evaluate(element => {
      const range = document.createRange()
      range.selectNode(element.querySelector('h2').firstChild)
      return {
        titleLines: range.getClientRects().length,
        cards: [...element.querySelectorAll('.alert-list button')].map(button => button.scrollHeight - button.clientHeight),
      }
    })
    assert.equal(visual.titleLines, 1)
    assert.ok(visual.cards.every(overflow => overflow <= 1))
    await page.getByLabel('筛选设备').fill('列头柜')
    const originalPose = await pose(page)
    const alertList = section.locator('.alert-list')
    const directoryScroll = await page.locator('.floor-list').evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop })
    const target = alertList.locator('[data-event-key="b-1"]')
    const maxAlertScroll = await alertList.evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop })
    assert.ok(maxAlertScroll > 0)
    await page.evaluate(() => {
      window.__gatePointer = []
      document.addEventListener('pointerdown', event => {
        if (event.target.closest('[data-event-key="b-1"]')) {
          window.__gatePointer.push(document.querySelector('.alert-list')?.scrollTop ?? 0)
        }
      }, { capture: true, once: true })
    })
    await target.click()
    const alertScroll = await page.evaluate(() => window.__gatePointer[0])
    assert.ok(Number.isFinite(alertScroll) && alertScroll >= 0)
    await page.locator('.work-host[data-page="second"]').waitFor()
    assert.equal(await page.locator('.work-host').getAttribute('data-selected'), locB.nodeRef)
    await shot(page, label + '-cross-floor')
    await button(page.locator('.work-pages'), '返回').click()
    await page.locator('.work-host[data-page="overview"]').waitFor()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    assert.deepEqual(await pose(page), originalPose)
    assert.equal(await alertList.evaluate(element => element.scrollTop), alertScroll)
    assert.equal(await page.locator('.floor-list').evaluate(element => element.scrollTop), directoryScroll)
    const downloaded = page.waitForEvent('download')
    await page.locator('.inspection-download').click()
    const csv = await downloaded
    await csv.saveAs(join(evidence, label + '-inspection.csv'))
    const bytes = readFileSync(await csv.path())
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    const text = bytes.toString('utf8')
    assert.match(text, /66\.9/)
    for (const forbidden of [locA.sceneId, locB.sceneId, sourceId, site.upstream.url, site.secret, r1.token, '/metrics/']) {
      assert.equal(text.includes(forbidden), false, '组合 CSV 含敏感内容 ' + forbidden)
    }
    await shot(page, label + '-combined')
    return page
    } catch (error) {
      await shot(page, label + '-failure')
      console.log('G4-GATE combined failure ' + label + ' ' + JSON.stringify(await page.evaluate(() => {
        const target = document.querySelector('[data-event-key="b-1"]')?.getBoundingClientRect()
        const point = target ? [target.x + target.width / 2, target.y + target.height / 2] : []
        const hit = point.length ? document.elementFromPoint(...point) : null
        return {
          page: document.querySelector('.work-host')?.getAttribute('data-page'),
          target: target && { x: target.x, y: target.y, width: target.width, height: target.height }, point,
          hit: hit && { tag: hit.tagName, className: hit.className, text: hit.textContent?.slice(0, 100) },
          directoryScroll: document.querySelector('.floor-directory')?.scrollTop,
          alertScroll: document.querySelector('.alert-list')?.scrollTop,
        }
      })))
      throw error
    }
  }
  const desktop = await combined({ width: 1920, height: 1080 }, '1080-combined')
  await desktop.close()
  const mobile = await combined({ width: 390, height: 844 }, '390-combined')

  const combos = [
    [{ history: true }, [true, false, false]],
    [{ alertEvents: true }, [false, true, false]],
    [{ inspectionExport: true }, [false, false, true]],
    [{}, [false, false, false]],
  ]
  for (const [access, expected] of combos) {
    const release = await site.data('POST', path + '/releases', { ...body, audience: { ...body.audience, ...access } })
    const releaseLocA = release.document.multiScene.locations[0].deviceRef
    const page = await open()
    const capabilities = Promise.all([
      page.waitForResponse(r => r.url().includes('/history/capability')),
      page.waitForResponse(r => r.url().includes('/alert-events/capability')),
      page.waitForResponse(r => r.url().includes('/capabilities')),
    ])
    await openReader(page, site, release, releaseLocA, { trend: false })
    await capabilities
    await page.locator('.floor-detail').waitFor()
    assert.deepEqual([
      await button(page, '历史趋势').count(),
      await page.locator('.alert-events').count(),
      await page.locator('.inspection-download').count(),
    ], expected.map(Number), JSON.stringify(access))
    await page.close()
  }

  let db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
  db.prepare('UPDATE sources SET history_endpoint=NULL WHERE id=?').run(sourceId)
  db.close()
  await openReader(mobile, site, r1, locA.deviceRef, { trend: false, viewport: { width: 390, height: 844 } })
  const noSourceCapability = await mobile.evaluate(async id => {
    const response = await fetch('/api/work-releases/' + id + '/history/capability')
    return { status: response.status, body: await response.json() }
  }, r1.id)
  t.diagnostic('G4-GATE no-source capability ' + JSON.stringify(noSourceCapability))
  await mobile.locator('.floor-detail').waitFor()
  await button(mobile, '历史趋势').click()
  await mobile.waitForFunction(() => !document.querySelector('.history-open'), undefined, { timeout: 5000 })
  assert.equal(await button(mobile, '历史趋势').count(), 0)
  assert.equal(await mobile.locator('.alert-events').count(), 1)
  assert.equal(await mobile.locator('.inspection-download').count(), 1)
  const unavailable = await mobile.evaluate(async ({ releaseId, device }) => {
    const query = new URLSearchParams({
      device, metric: 'metric-1', from: '2027-01-01T00:00:00.000Z', to: '2027-01-01T04:00:00.000Z',
      timeZone: 'Asia/Shanghai', intervalSeconds: '3600', aggregation: 'avg',
    })
    const response = await fetch('/api/work-releases/' + releaseId + '/history?' + query)
    return { status: response.status, body: await response.json() }
  }, { releaseId: r1.id, device: locA.deviceRef })
  assert.equal(unavailable.status, 200)
  assert.equal(unavailable.body.status, 'unavailable')
  assert.deepEqual(unavailable.body.points, [])
  assert.equal(unavailable.body.sampleCount, 0)
  await shot(mobile, '390-no-history-source')

  db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
  db.prepare('UPDATE sources SET history_endpoint=? WHERE id=?').run(site.historyEndpoint, sourceId)
  db.close()
  const { dialog: lateDialog } = await openReader(mobile, site, r1, locA.deviceRef, { viewport: { width: 390, height: 844 } })
  await site.upstream.patch({ delayMs: 1000 })
  await button(lateDialog, '刷新').click()
  assert.equal((await site.request('DELETE', 'work-releases/' + r1.id)).statusCode, 200)
  await mobile.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
  assert.equal(await lateDialog.count(), 0)
  await shot(mobile, '390-revoked')
  await mobile.close()

  const expired = await site.data('POST', path + '/releases', {
    ...body, audience: { ...body.audience, history: true, alertEvents: true, inspectionExport: true },
  })
  const expiredPage = await open()
  const { dialog: expiredDialog } = await openReader(expiredPage, site, expired, expired.document.multiScene.locations[0].deviceRef, { viewport: { width: 1920, height: 1080 } })
  db = new DatabaseSync(join(site.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.id)
  db.close()
  await button(expiredDialog, '刷新').click()
  await expiredPage.locator('.dcim-gate').filter({ hasText: '访问已失效' }).waitFor()
  await shot(expiredPage, '1080-expired')
  await expiredPage.close()

  for (const observation of observations) {
    assert.equal(observation.table.tabIndex, 0, observation.label + ' 表格应可键盘聚焦滚动')
    assert.equal(observation.table.role, 'region', observation.label + ' 表格应为命名滚动区域')
    assert.equal(observation.table.theadPosition, 'sticky', observation.label + ' 表头应保持可见')
  }
  t.diagnostic('G4-GATE combined mobile/1080p, permission matrix, no-source, revoke and expiry observations: ' + JSON.stringify(observations))
})
