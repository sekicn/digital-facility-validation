import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startTest } from '../apps/test-api/index.mjs'

const evidence = process.env.G4_2B_EVIDENCE || 'evidence/g4-2b'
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

test('G4-2b authorized ordered inspection without automatic camera moves', { timeout: 120000 }, async t => {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startTest()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  let app
  const site = await floorFixture(t, instance => { app = instance }, { env: { TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret } })
  const { base, data, a, b, work, releaseBody, snapshot } = site
  const key = floor => floor.bindings[0].deviceInstanceId
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 30
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].threshold = 30
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].threshold = 35
  await data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await data('PUT', 'draft', b, { 'If-Match': '"0"' })
  const created = await data('POST', 'works', { document: work })
  const path = 'works/' + created.id
  const body = releaseBody()
  body.audience.fields[key(a)] = ['value', 'field-0']
  const r1 = await data('POST', path + '/releases', body)
  const url = base + '/?work=' + r1.id + '#' + r1.token
  async function putDevice(id, patch) {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + secret }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  await putDevice('B', { temperature: 66.9 })
  await putDevice('C', { tankLevel: 32.4 })
  await putDevice('A', { mode: 'missing-flow' })
  const probeA = await data('POST', 'test', a.bindings[0])
  const probeB = await data('POST', 'test', b.bindings[0])
  const probeC = await data('POST', 'test', a.bindings[1])
  assert.equal(probeA.status, 'normal')
  assert.equal(probeA.fields[0].quality, 'no_data')
  assert.equal(probeB.status, 'critical')
  assert.equal(probeC.status, 'critical')
  const [published, publicView] = await snapshot(r1)
  assert.deepEqual(Object.keys(publicView.cards), ['rack-a', 'duct', 'rack-b'])
  const [locA, locB] = published.multiScene.locations
  const page = await (await browserTest(t))()
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (url, options) => {
      const response = await fetch(url, options)
      if (window.delayFloor && String(url).endsWith('/scene?scene=' + window.delayFloor)) {
        window.delayFloor = ''
        const parse = response.json.bind(response)
        response.json = async () => {
          const body = await parse()
          await new Promise(resolve => {
            window.releaseFloor = resolve
            window.pendingFloor = options.signal
          })
          window.lateDelivered = true
          return body
        }
      }
      return response
    }
  })
  await page.goto(url)
  try {
    await ready(page)
    const host = page.locator('.work-host')
    const list = page.locator('.floor-list')
    const nav = page.locator('.work-pages')
    const device = id => list.locator('[data-device="' + id + '"]')
    const panel = page.locator('.inspection-panel')
    const next = () => button(panel, '下一项')
    const previous = () => button(panel, '上一项')
    const pose = () => page.locator('.model-tag[aria-pressed=true]').evaluate(element => [parseFloat(element.style.left), parseFloat(element.style.top)])
    async function at(id, pageId) {
      await page.locator('.inspection-panel[data-inspection="' + id + '"]').waitFor()
      await page.locator('.work-host[data-page="' + pageId + '"]').waitFor()
    }
    async function delayFloor(sceneRef) {
      await page.evaluate(id => {
        window.delayFloor = id
        window.releaseFloor = undefined
        window.lateDelivered = false
      }, sceneRef)
    }
    async function deliverLate() {
      assert.ok(await page.evaluate(() => window.pendingFloor.aborted))
      await page.evaluate(() => window.releaseFloor())
      await page.waitForFunction(() => window.lateDelivered)
      await paint(page)
    }
    await device(locA.deviceRef).filter({ hasText: '24.1' }).waitFor()
    await device(locB.deviceRef).filter({ hasText: '66.9' }).waitFor()
    await device('duct').filter({ hasText: '32.4' }).waitFor()
    assert.equal(await page.locator('.attention-toggle small').innerText(), '3')
    await device(locA.deviceRef).click()
    await page.locator('.model-tag[aria-pressed=true]').waitFor()
    await page.getByLabel('筛选设备').fill('列头柜')
    await page.locator('.attention-toggle').click()
    const originalPose = await pose()
    const originalBackDisabled = await button(nav, '返回').isDisabled()
    const scroll = await list.evaluate(element => {
      element.style.maxHeight = '120px'
      element.scrollTop = element.scrollHeight
      return element.scrollTop
    })
    assert.ok(scroll > 0)
    await shot(page, '01-before-inspection')

    await button(page, '开始巡检').click()
    await at('duct', 'overview')
    assert.match(await panel.innerText(), /1 \/ 3/)
    assert.match(await panel.innerText(), /位置未配置 · 风道温度/)
    assert.match(await panel.innerText(), /32\.4 °C · 越限/)
    assert.match(await page.locator('.floor-detail').innerText(), /位置未配置/)
    assert.equal(await previous().isDisabled(), true)
    assert.equal(await next().isEnabled(), true)
    await shot(page, '02-first-no-model')

    await delayFloor(locB.sceneRef)
    await next().click()
    await page.waitForFunction(() => !!window.releaseFloor)
    await page.locator('.floor-status[role=status]').waitFor()
    await shot(page, '03-cancellable')
    await button(page.locator('.floor-status'), '取消').click()
    await deliverLate()
    assert.equal(await host.getAttribute('data-page'), 'overview')
    assert.equal(await host.getAttribute('data-selected'), '')
    assert.equal(await panel.getAttribute('data-inspection'), 'duct')
    assert.match(await panel.innerText(), /1 \/ 3/)
    await shot(page, '03-cancelled')

    await next().click()
    await at(locB.deviceRef, 'second')
    assert.match(await panel.innerText(), /2 \/ 3/)
    assert.match(await panel.innerText(), /二层 · 列头柜/)
    assert.match(await panel.innerText(), /66\.9 °C · 越限/)
    assert.match(await page.locator('.work-caption').filter({ hasText: '当前楼层异常' }).innerText(), /当前楼层异常/)
    await shot(page, '04-floor-b')
    await next().click()
    await at(locA.deviceRef, 'overview')
    assert.match(await panel.innerText(), /3 \/ 3/)
    assert.match(await panel.innerText(), /无数据/)
    assert.equal(await next().isDisabled(), true)
    await shot(page, '04-no-data')
    await previous().click()
    await at(locB.deviceRef, 'second')
    await previous().click()
    await at('duct', 'second')
    assert.equal(await previous().isDisabled(), true)
    await next().click()
    await at(locB.deviceRef, 'second')

    const stablePose = await pose()

    await putDevice('A', { temperature: 99.9 })
    await device(locA.deviceRef).filter({ hasText: '99.9' }).waitFor()
    assert.match(await panel.innerText(), /3 \/ 3/)
    assert.equal(await panel.getAttribute('data-inspection'), locB.deviceRef)
    assert.equal(await host.getAttribute('data-page'), 'second')
    assert.deepEqual(await pose(), stablePose)
    await shot(page, '05-reordered')

    await putDevice('B', { temperature: 20 })
    await device(locB.deviceRef).filter({ hasText: '20.0' }).waitFor()
    await panel.locator('.inspection-notice').waitFor()
    assert.match(await panel.innerText(), /未自动切换/)
    assert.equal(await host.getAttribute('data-page'), 'second')
    assert.deepEqual(await pose(), stablePose)
    await shot(page, '06-recovered')
    await button(panel, '继续巡检').click()
    await at('duct', 'second')
    assert.match(await panel.innerText(), /2 \/ 2/)
    assert.match(await page.locator('.floor-detail').innerText(), /位置未配置/)
    await previous().click()
    await at(locA.deviceRef, 'overview')
    const beforeEmpty = await pose()

    await putDevice('A', { temperature: 20 })
    await putDevice('C', { tankLevel: 20 })
    await panel.locator('.inspection-empty').filter({ hasText: '当前无异常' }).waitFor()
    assert.equal(await page.locator('.attention-toggle small').innerText(), '0')
    assert.equal(await previous().isDisabled(), true)
    assert.equal(await button(panel, '继续巡检').isDisabled(), true)
    assert.equal(await host.getAttribute('data-page'), 'overview')
    assert.deepEqual(await pose(), beforeEmpty)
    await shot(page, '07-empty')

    await putDevice('A', { temperature: 39.5 })
    await putDevice('B', { temperature: 66.9 })
    await putDevice('C', { tankLevel: 32.4 })
    await page.locator('.attention-toggle small').filter({ hasText: '3' }).waitFor()
    await panel.locator('.inspection-notice').waitFor()
    assert.equal(await host.getAttribute('data-page'), 'overview')
    assert.deepEqual(await pose(), beforeEmpty)
    await button(panel, '退出巡检').click()
    await page.locator('.inspection-start').waitFor()
    await page.locator('.work-host[data-page="overview"]').waitFor()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    assert.equal(await page.getByLabel('筛选设备').inputValue(), '列头柜')
    assert.equal(await page.locator('.attention-toggle').getAttribute('aria-pressed'), 'true')
    assert.equal(await list.evaluate(element => element.scrollTop), scroll)
    assert.deepEqual(await pose(), originalPose)
    assert.equal(await button(nav, '返回').isDisabled(), originalBackDisabled)
    assert.doesNotMatch(await page.locator('body').innerText(), /内部备用设备/)
    await shot(page, '08-exit-restored')

    await button(page, '开始巡检').click()
    await at(locA.deviceRef, 'overview')
    await next().click()
    await at('duct', 'overview')
    await next().click()
    await at(locB.deviceRef, 'second')
    await page.keyboard.press('Escape')
    await page.locator('.inspection-start').waitFor()
    await page.locator('.floor-status').waitFor({ state: 'hidden' })
    assert.equal(await host.getAttribute('data-page'), 'overview')
    assert.equal(await host.getAttribute('data-selected'), locA.nodeRef)
    assert.equal(await page.getByLabel('筛选设备').inputValue(), '列头柜')
    assert.equal(await list.evaluate(element => element.scrollTop), scroll)
    assert.deepEqual(await pose(), originalPose)
    await shot(page, '09-escape-restored')
    await page.close()
    t.diagnostic('Ordered critical/quality queue, clamped controls, real cross-floor GLB, no-model details, cancel/late guard, stable reorder/recovery/empty camera, explicit continue, exit and Esc restoration passed.')
  } catch (error) {
    console.log('G4-2b failure body', await page.locator('body').innerText())
    await shot(page, 'failure')
    throw error
  }
})
