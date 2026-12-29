import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserTest } from './browser.mjs'
import { assertNoSiteBytes, siteFixture } from './site-template-fixture.mjs'

const evidence = process.env.SITE_TEMPLATE_EVIDENCE
async function shot(page, name) {
  if (!evidence) return
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, name + '.png') })
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const loaded = page => page.locator('.work-host .load-complete').waitFor({ state: 'attached' })

async function editor(page, site) {
  const login = await page.request.post(site.base + '/api/login', { headers: site.headers, data: { key: site.owner } })
  assert.equal(login.status(), 200)
  await page.addInitScript(id => localStorage.setItem('studio:last', id), site.scene.sceneId)
  await page.goto(site.base)
  await button(page, '作品门户').click()
  const portal = page.getByRole('dialog', { name: '作品门户' })
  if (site.work) await portal.getByRole('button', { name: /SENTINEL-private-page/ }).click()
  else await button(portal, '在当前场景新建作品').click()
  await loaded(page)
}

async function verifyReadings(page) {
  await loaded(page)
  const metric = page.locator('[data-widget=widget-2] button').filter({ hasText: '27.6' })
  await metric.click()
  const detail = page.locator('[data-widget=widget-4]')
  await detail.filter({ hasText: '32.4' }).waitFor()
  assert.match(await detail.innerText(), /乙站回风/)
  assert.doesNotMatch(await page.locator('.work-host').innerText(), /SENTINEL|41\.321|51\.876|989\.111|未映射字段|66\.9/)
}

test('G3-4 Chrome: download, reject unsafe packages, bind in a clean site, save, preview and serve R1', async t => {
  const newPage = await browserTest(t)
  const source = await siteFixture(t, true)
  const target = await siteFixture(t)
  const original = await source.snapshot(source.release)
  async function desktop() {
    const page = await newPage()
    page.setDefaultTimeout(20000)
    await page.setViewportSize({ width: 1920, height: 1080 })
    return page
  }
  const from = await desktop()
  await editor(from, source)
  await from.locator('[data-widget=SENTINEL-private-widget]').filter({ hasText: '41.321' }).waitFor()
  const download = from.waitForEvent('download')
  await button(from, '导出脱敏作品包').click()
  const file = await download
  const bytes = await readFile(await file.path())
  assertNoSiteBytes(bytes, source.canaries)
  const template = JSON.parse(bytes)
  assert.deepEqual(template.slots, [{ id: 'slot-1', metrics: 2 }])
  t.diagnostic('Download ' + bytes.length + ' bytes, ' + source.canaries.length + ' source markers, 0 matches')
  await shot(from, '01-source-export')
  await from.close()

  const page = await desktop()
  await editor(page, target)
  const upload = async buffer => {
    const pending = page.waitForEvent('filechooser')
    await button(page, '导入跨站作品包').click()
    await (await pending).setFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer })
  }
  const canvas = await page.locator('.work-host canvas').elementHandle()
  const rejected = [
    [{ ...template, checksum: '0'.repeat(64) }, /校验值/],
    [{ ...template, layout: undefined }, /字段不完整/],
    [{ ...template, slots: [{ id: source.device, metrics: 2 }] }, /槽位无效/],
    [{ ...template, path: '../data' }, /非法字段/],
    [{ padding: 'x'.repeat(65536) }, /64 KiB/],
  ]
  for (const [candidate, message] of rejected) {
    await upload(Buffer.from(JSON.stringify(candidate)))
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    assert.ok(await canvas.evaluate(element => element.isConnected))
    assert.equal(await page.locator('[data-widget=metrics]').count(), 1)
  }
  await shot(page, '02-rejected')
  await upload(bytes)
  const dialog = page.getByRole('dialog', { name: '导入跨站作品包' })
  const confirm = button(dialog, '确认导入为新作品')
  await dialog.getByText('1 个设备槽位待绑定').waitFor()
  assert.ok(await confirm.isDisabled())
  await shot(page, '03-pending')
  await dialog.getByLabel('目标设备 1').selectOption(target.device)
  await dialog.getByLabel(/主指标/).selectOption('value')
  assert.ok(await confirm.isDisabled())
  await dialog.getByLabel(/附加指标 1/).selectOption('field-1')
  assert.ok(await confirm.isEnabled())
  assert.deepEqual(await target.data('GET', 'works'), [])
  await shot(page, '04-mapped')
  const imported = page.waitForResponse(r => r.url().endsWith('/work-templates/import'))
  await confirm.click()
  const work = await (await imported).json()
  assert.ok(work.id && work.id !== source.work.id, work.error)
  assertNoSiteBytes(Buffer.from(JSON.stringify(work)), source.canaries)
  assert.deepEqual(work.document.siteTemplate.bindings, [{ deviceRef: target.device, fields: target.fields }])
  const title = page.getByLabel('标题', { exact: true })
  await title.fill('乙站进风监测')
  await title.press('Tab')
  await button(page, '保存').click()
  await page.locator('.save-state').filter({ hasText: '已保存 · r1' }).waitFor()
  const path = 'works/' + work.id
  assert.equal((await target.data('GET', path)).document.page.widgets[1].title, '乙站进风监测')
  await shot(page, '05-saved')
  await button(page, '预览').click()
  await verifyReadings(page)
  await shot(page, '06-preview')
  await button(page, '退出预览').click()
  await button(page, '发布').click()
  const releaseDialog = page.getByRole('dialog').filter({ hasText: '发布作品' })
  await releaseDialog.getByRole('checkbox', { name: /乙站机柜/ }).check()
  assert.doesNotMatch(await releaseDialog.innerText(), /备用机柜|未映射字段/)
  const published = page.waitForResponse(r => r.url().endsWith(path + '/releases') && r.request().method() === 'POST')
  await button(page, '确认发布').click()
  const release = await (await published).json()
  assert.equal(release.number, 1, release.error)
  await releaseDialog.getByText(/R1 已发布/).waitFor()
  await shot(page, '07-published-R1')
  const url = await releaseDialog.getByRole('link').getAttribute('href')
  await page.close()

  const reader = await desktop()
  await reader.goto(url)
  await verifyReadings(reader)
  assert.equal(await reader.locator('.work-header').count(), 0)
  assert.equal(new URL(reader.url()).hash, '')
  await shot(reader, '08-readonly-R1')
  await reader.close()
  const registration = await target.data('POST', 'terminals', {
    label: '乙站大屏', release: release.id, authorizedUntil: Date.now() + 120000,
  })
  const terminal = await desktop()
  await terminal.goto(target.base + '/?terminal=' + registration.id)
  await terminal.getByLabel('一次性配对码').fill(registration.code)
  await button(terminal, '配对并打开作品').click()
  await loaded(terminal)
  await terminal.locator('[data-widget=widget-2]').filter({ hasText: '27.6' }).waitFor()
  for (const station of [1, 2]) {
    await terminal.locator('.terminal-playback[data-playback=playing][data-station="' + station + '"]').waitFor()
    await shot(terminal, String(8 + station).padStart(2, '0') + '-terminal-' + station)
  }
  await terminal.close()
  assert.deepEqual(await source.snapshot(source.release), original)
  assert.deepEqual(await source.data('GET', 'works/' + source.work.id), source.work)
  t.diagnostic('Target preview and reader: 27.6 / 32.4 °C. R1 terminal: stations 1 → 2. Source work and R1 unchanged.')
})
