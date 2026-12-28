import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { startInterview } from '../scripts/interview-demo.mjs'
import { browserTest } from './browser.mjs'

async function shot(page, name, fullPage = false) {
  const dir = process.env.INTERVIEW_EVIDENCE
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: join(dir, name + '.png'), fullPage })
}

async function waitForRoom(page) {
  await page.locator('footer[data-asset-state="ready"]').waitFor({ state: 'attached' })
  assert.match(await page.locator('footer').textContent(), /26 \/ 26/)
  await page.locator('.iv-meters [data-quality="live"]').nth(1).waitFor()
  assert.equal(await page.locator('.iv-meters button').count(), 2)
  assert.equal(await page.locator('.iv-source').innerText(), '本机测试数据')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width)
}

async function waitForFrame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const canvas = await page.locator('.render canvas').screenshot()
  const { channels } = await sharp(canvas).stats()
  assert.ok(channels[0].stdev > 8, 'Chrome must paint the room instead of a solid background')
}

test('interview room links the 3D rack, telemetry and alarm, reconnects and returns on mobile', async t => {
  const { base, close } = await startInterview()
  t.after(close)
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(20000)
  const streams = []
  page.on('response', r => {
    if (r.url().endsWith('/telemetry')) streams.push(r.status())
  })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto(base + '/interview?entry')
  const enter = page.getByRole('button', { name: '进入机房' })
  await enter.click()
  await waitForRoom(page)
  const cards = page.locator('.iv-meters button')
  const tags = page.locator('.model-tag')
  const alert = page.locator('.iv-alarms button')
  const selected = page.locator('.iv-selection h2')
  await tags.nth(1).waitFor()
  await waitForFrame(page)
  assert.equal(await selected.innerText(), '机柜 A1-03')
  assert.equal(await cards.first().getAttribute('data-status'), 'normal')
  assert.equal(await cards.last().getAttribute('data-status'), 'critical')
  assert.match(await alert.innerText(), /32\.\d °C ≥ 30\.0 °C/)
  await shot(page, '01-overview')
  const initial = await cards.locator('b').allTextContents()
  await page.waitForFunction(before => [...document.querySelectorAll('.iv-meters b')].every(
    (b, i) => b.textContent !== before[i] && b.closest('button').dataset.quality === 'live'), initial)

  // Click through the WebGL canvas on the front panel below the projected pin.
  const rack = tags.filter({ hasText: 'B1-03' })
  const pin = await rack.evaluate(button => ({ x: button.offsetLeft, y: button.offsetTop }))
  await page.locator('canvas').click({ position: { x: pin.x, y: pin.y + 46 } })
  await selected.filter({ hasText: 'B1-03' }).waitFor()
  assert.equal(await cards.last().getAttribute('aria-pressed'), 'true')
  await shot(page, '02-selection')
  await cards.first().click()
  await tags.filter({ hasText: 'A1-03' }).and(page.locator('[aria-pressed=true]')).waitFor()
  assert.equal(await selected.innerText(), '机柜 A1-03')
  await alert.click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /机柜 B1-03[\s\S]*越限[\s\S]*32\.\d °C ≥ 30\.0 °C/)
  await page.waitForFunction(x => {
    const label = document.querySelector('.model-tag[aria-pressed=true]')
    return label?.textContent.includes('B1-03') && Math.abs(label.offsetLeft - x) > 80
  }, pin.x)
  const labelBox = await rack.boundingBox()
  const canvasBox = await page.locator('.render canvas').boundingBox()
  assert.ok(labelBox.y >= canvasBox.y && labelBox.y + labelBox.height <= canvasBox.y + canvasBox.height)
  await shot(page, '03-alarm')
  await dialog.getByText('返回监测').click()
  const tools = page.getByRole('group', { name: '标准视角' })
  await tools.getByText('顶视').click()
  await page.waitForFunction(x => {
    const label = document.querySelector('.model-tag[aria-pressed=true]')
    return label && Math.abs(label.offsetLeft - x) > 10 && label.offsetLeft > label.parentElement.clientWidth / 2 + 40
  }, pin.x)
  await tools.getByText('全景', { exact: true }).click()
  await page.waitForFunction(x => document.querySelector('.model-tag[aria-pressed=true]')?.offsetLeft === x, pin.x)
  assert.match(await page.locator('.iv-tools [aria-live]').innerText(), /拖动旋转/)
  await page.getByText('断流演示').click()
  await page.getByText('连接中断，正在重试').waitFor()
  assert.equal(await page.locator('.iv-meters [data-quality="offline"]').count(), 2)
  assert.equal(await alert.count(), 2)
  assert.equal(await page.locator('[data-status=normal], [data-status=critical]').count(), 0)
  for (const value of await cards.locator('b').allInnerTexts()) assert.match(value, /^—/)
  await shot(page, '04-offline')
  await waitForRoom(page)
  assert.match(await alert.innerText(), /越限/)
  assert.ok(streams.includes(503))
  assert.equal(streams.filter(status => status === 200).length, 2)
  console.log('SSE', streams)
  await page.close()

  const phone = await newPage()
  phone.setDefaultTimeout(20000)
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(base)
  await waitForRoom(phone)
  await phone.locator('.iv-meters button').last().click()
  assert.equal(await phone.locator('.iv-selection h2').innerText(), '机柜 B1-03')
  assert.equal(await phone.getByText('断流演示').isVisible(), false)
  await waitForFrame(phone)
  await shot(phone, '05-mobile', true)
  await phone.locator('.iv-alarms button').click()
  await phone.getByRole('dialog').getByText('返回监测').click()
  await phone.getByRole('button', { name: '返回入口' }).click()
  await phone.getByRole('button', { name: '进入机房' }).waitFor()
  assert.equal(await phone.locator('input, .work-editor, .editor').count(), 0)
  assert.equal((await phone.request.get(base + '/api/manage/workspace')).status(), 403)
})
