import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startTest } from '../apps/test-api/index.mjs'

const evidence = process.env.G4_2A_EVIDENCE || 'evidence/g4-2a'
async function shot(page, name) {
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, name + '.png') })
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function ready(page) {
  await page.locator('.work-host .load-complete').waitFor({ state: 'attached' })
}

test('G4-2a authorized current attention, missing fields, stream recovery and location return', { timeout: 120000 }, async t => {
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
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].threshold = 40
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].threshold = 35
  await data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await data('PUT', 'draft', b, { 'If-Match': '"0"' })
  t.diagnostic('G4-2a binding A ' + JSON.stringify(a.bindings.map(item => ({
    externalDeviceId: item.externalDeviceId, fieldPath: item.fieldPath, sourceVersion: item.sourceVersion,
  }))))
  t.diagnostic('G4-2a binding B ' + JSON.stringify(b.bindings.map(item => ({
    externalDeviceId: item.externalDeviceId, fieldPath: item.fieldPath, sourceVersion: item.sourceVersion,
  }))))
  t.diagnostic('G4-2a upstream ' + await (await fetch(upstream.url + '/devices', { headers: { authorization: 'Bearer ' + secret } })).text())
  const created = await data('POST', 'works', { document: work })
  const path = 'works/' + created.id
  const body = releaseBody()
  body.audience.fields[key(a)] = ['value', 'field-0']
  const r1 = await data('POST', path + '/releases', body)
  assert.equal(r1.id.startsWith('release-'), false)
  const url = base + '/?work=' + r1.id + '#' + r1.token
  async function putDevice(id, patch) {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + secret }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  await putDevice('B', { temperature: 66.9 })
  await putDevice('C', { tankLevel: 32.4 })
  const probe = await data('POST', 'test', a.bindings[0])
  assert.equal(probe.value, 24.1)
  assert.equal(probe.fields[0].value, 128)
  const probeB = await data('POST', 'test', b.bindings[0])
  assert.equal(probeB.value, 66.9)
  assert.equal(probeB.status, 'critical')
  const page = await (await browserTest(t))()
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1440, height: 900 })
  page.on('response', response => {
    const path = new URL(response.url()).pathname
    if (path.endsWith('/scene') || path.endsWith('/manifest') || path.endsWith('/telemetry')) {
      void response.text().then(text => {
        t.diagnostic('G4-2a response ' + response.status() + ' ' + text.slice(0, 5000))
      }).catch(() => {})
    }
  })
  await page.goto(url)
  try {
  await ready(page)
  const list = page.locator('.floor-list')
  const nav = page.locator('.work-pages')
  const device = id => list.locator('[data-device="' + id + '"]')
  const [published] = await snapshot(r1)
  const [locA, locB] = published.multiScene.locations
  const toggle = page.locator('.attention-toggle')
  const pose = () => page.locator('.model-tag[aria-pressed=true]').evaluate(element => [parseFloat(element.style.left), parseFloat(element.style.top)])
  await device(locA.deviceRef).filter({ hasText: '24.1' }).waitFor()
  await device(locB.deviceRef).filter({ hasText: '66.9' }).waitFor()
  await toggle.click()
  assert.equal(await toggle.locator('small').innerText(), '1')
  assert.equal(await list.locator('[data-device]').count(), 1)
  assert.match(await list.innerText(), /66\.9/)
  await page.locator('.floor-issue[data-status=critical]').filter({ hasText: '66.9 °C · 越限' }).waitFor()
  await shot(page, 'attention-filtered')

  await putDevice('A', { mode: 'missing-flow' })
  await page.locator('.floor-issue[data-quality=no_data]').first().waitFor()
  assert.equal(await toggle.locator('small').innerText(), '2')
  assert.equal(await list.locator('[data-device]').count(), 2)
  await shot(page, 'missing-field')
  await page.locator('.floor-list').filter({ hasText: '风道温度' }).count().then(count => assert.equal(count, 0))
  await device(locA.deviceRef).click()
  await page.locator('.floor-detail[data-detail="' + locA.deviceRef + '"]').waitFor()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  app.server.closeAllConnections()
  await page.locator('.floor-detail .quality[data-quality=offline]').waitFor()
  assert.equal(await page.locator('.floor-detail .reading').innerText(), '—')
  const disconnectedPose = await pose()
  await shot(page, 'offline')

  await putDevice('A', { mode: 'ok', temperature: 39.5 })
  await page.locator('.floor-detail .quality[data-quality=live]').waitFor()
  await device(locA.deviceRef).filter({ hasText: '39.5' }).waitFor()
  assert.deepEqual(await pose(), disconnectedPose)
  await toggle.click()
  await list.getByText('风道温度', { exact: true }).click()
  const detail = page.locator('.floor-detail')
  assert.match(await detail.innerText(), /位置未配置/)
  assert.match(await detail.innerText(), /32\.4/)
  await shot(page, 'no-model')

  await toggle.click()
  await device(locA.deviceRef).click()
  await page.locator('.model-tag[aria-pressed=true]').waitFor()
  await page.getByLabel('筛选设备').fill('列头柜')
  const originalPose = await pose()
  const scroll = await list.evaluate(element => {
    element.style.maxHeight = '120px'
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  assert.ok(scroll > 0)
  await device(locB.deviceRef).click()
  await page.locator('.work-host[data-page="second"]').waitFor()
  assert.equal(await page.locator('.work-host').getAttribute('data-selected'), locB.nodeRef)
  await shot(page, 'floor-b')
  await button(nav, '返回').click()
  await page.locator('.work-host[data-page="overview"]').waitFor()
  assert.equal(await page.getByLabel('筛选设备').inputValue(), '列头柜')
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(await page.locator('body').innerText(), /内部备用设备/)
  assert.equal(await list.evaluate(element => element.scrollTop), scroll)
  assert.deepEqual(await pose(), originalPose)
  await shot(page, 'return-attention')
  await page.close()
  t.diagnostic('Current attention count 1 → 2, missing supplemental field, offline clear/recovery, no-model detail, cross-floor return restored attention/filter/scroll/camera.')
  } catch (error) {
    console.log('G4-2a failure body', await page.locator('body').innerText())
    await shot(page, 'failure')
    throw error
  }
})
