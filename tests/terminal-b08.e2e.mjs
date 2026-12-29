import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { newWork } from '../apps/studio/work-layout.ts'
import { loopFixture } from './terminal-loop-fixture.mjs'

const mobile = { width: 390, height: 844 }
const desktop = { width: 1920, height: 1080 }
const directory = process.env.TERMINAL_B08_EVIDENCE || 'evidence/terminal-b08'

async function shot(page, name) {
  mkdirSync(directory, { recursive: true })
  await page.screenshot({ path: join(directory, name + '.png') })
}

// Observe real browser timers without advancing the clock. The fixture uses
// distinctive 7/8/9 s dwells and playback uses a 10 s idle timeout.
function observePlayback() {
  const schedule = window.setTimeout
  const cancel = window.clearTimeout
  const pending = new Map()
  window.playbackTimers = () => [...pending.values()]
  window.peakTimers = 0
  window.setTimeout = (callback, ms, ...args) => {
    if (![7000, 8000, 9000, 10000].includes(ms)) return schedule(callback, ms, ...args)
    const id = schedule(() => {
      pending.delete(id)
      callback(...args)
    }, ms)
    pending.set(id, ms)
    window.peakTimers = Math.max(window.peakTimers, pending.size)
    return id
  }
  window.clearTimeout = id => {
    pending.delete(id)
    cancel(id)
  }
}

async function checkStage(t, page, station) {
  await page.locator('.terminal-playback[data-playback=playing][data-station="' + station + '"]').waitFor()
  await page.locator('.model-tag').filter({ hasText: '机柜 B' }).waitFor()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const geometry = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.work-widget:not(.space), .terminal-playback')]
    const tags = [...document.querySelectorAll('.model-tag')]
    const controls = [...document.querySelectorAll('.work-readings button, .work-caption, .work-readings, .model-tag > *')]
    const rect = element => element.getBoundingClientRect()
    const outside = [...cards, ...tags, ...controls].filter(el => {
      const box = rect(el)
      return box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight ||
        !box.width || !box.height ||
        // The label's leader intentionally extends beyond its border.
        (!tags.includes(el) && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1))
    })
    const covered = tags.filter(tag => [...tags, ...cards].some(other => {
      if (other === tag) return false
      const a = rect(tag)
      const b = rect(other)
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    }))
    return {
      station: document.querySelector('.terminal-playback').dataset.station,
      cards: cards.length, tags: tags.map(tag => tag.innerText),
      outside: outside.map(el => ({
        element: el.className || el.tagName, box: rect(el).toJSON(),
        scroll: [el.scrollWidth, el.scrollHeight], client: [el.clientWidth, el.clientHeight],
      })),
      covered: covered.map(tag => tag.innerText),
      bRight: rect(tags.find(tag => tag.innerText.includes('机柜 B'))).right,
      sideLeft: rect(document.querySelector('[data-widget=side]')).left,
    }
  })
  assert.equal(geometry.station, String(station))
  assert.equal(geometry.cards, 4)
  assert.equal(geometry.tags.length, 2)
  assert.deepEqual(geometry.outside, [])
  assert.deepEqual(geometry.covered, [])
  if (station === 2) {
    assert.ok(geometry.bRight < geometry.sideLeft)
    t.diagnostic(page.viewportSize().width + 'px station 2: B right=' + geometry.bRight + ', details left=' + geometry.sideLeft)
  }
}

test('B08 terminal responsive layout, double WebGL recovery, degraded revocation and offline deadline',
  { timeout: 180000 }, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || 'google-chrome', args: ['--enable-unsafe-swiftshader'],
  })
  const errors = []
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  const { base, manage, upstream, issue, scene, bookmarks, publishLoop, streams } = await loopFixture(t)
  const document = newWork(scene.sceneId)
  const metric = document.page.widgets.find(w => w.id === 'metrics')
  delete metric.input
  metric.deviceRef = scene.bindings[0].deviceInstanceId
  document.page.terminalLoop = {
    enabled: true, stations: bookmarks.slice(0, 3).map(({ id }, i) => ({ bookmarkId: id, dwellSeconds: 7 + i })),
  }
  const work = await manage('POST', 'works', { document })
  const release = await publishLoop(work.id, 0)
  const page = await browser.newPage({ viewport: mobile, hasTouch: true })
  page.setDefaultTimeout(20000)
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(observePlayback)
  let connections = 0
  page.on('request', request => {
    if (request.url().endsWith('/stream')) connections++
  })
  t.diagnostic('Chrome ' + browser.version() + ', evidence=' + directory)
  const devices = page.locator('.terminal-devices article')
  const a = devices.filter({ hasText: '机柜 A' })
  const b = devices.filter({ hasText: '机柜 B' })
  const button = name => page.getByRole('button', { name, exact: true })
  const canvas = page.locator('.render canvas')
  const timers = () => page.evaluate(() => window.playbackTimers())
  async function pair(until) {
    const registration = await issue(until, release.id)
    await page.goto(base + '/?terminal=' + registration.id)
    await page.getByLabel('一次性配对码').fill(registration.code)
    await button('配对并打开作品').click()
    await page.locator('.terminal-heading').filter({ hasText: '通道已连接' }).waitFor()
    await b.locator('strong').filter({ hasText: '25.1' }).waitFor()
    assert.equal(await devices.count(), 2)
    assert.equal(streams.size, 1)
    return registration
  }
  async function checkMobile() {
    assert.equal(await page.evaluate(() => [document.documentElement, document.body,
      ...document.querySelectorAll('.terminal-stack, .work-board, .terminal-devices, .terminal-devices button')]
      .every(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)), true)
    assert.equal(await page.locator('input:visible, a:visible, [contenteditable=true]:visible').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /编辑|凭证|配对码|私有字段|私有讲解/)
  }
  const first = await pair(Date.now() + 150000)
  const [stream] = streams
  assert.equal(await canvas.count(), 0)
  await a.locator('button').tap()
  await a.locator('dd').waitFor()
  await checkMobile()
  await shot(page, '01-mobile-390')
  await a.locator('button').press('Space')
  assert.equal(await a.locator('button').getAttribute('aria-expanded'), 'false')
  await b.locator('button').press('Enter')
  await b.locator('dd').waitFor()
  await b.locator('button').click()
  assert.equal(await b.locator('button').getAttribute('aria-expanded'), 'false')
  await button('开启 3D').tap()
  await page.locator('.terminal-playback[data-playback=playing]').waitFor()
  await canvas.waitFor()
  await checkMobile()
  await shot(page, '02-mobile-390-3d')
  await button('收起 3D').tap()
  assert.equal(await canvas.count(), 0)
  assert.deepEqual(await timers(), [])

  await page.setViewportSize(desktop)
  await checkStage(t, page, 1)
  await shot(page, '03-desktop-1920')
  await checkStage(t, page, 2)
  await shot(page, '04-station2-1920')
  await page.setViewportSize({ width: 3840, height: 2160 })
  await page.locator('.work-host[data-scale="2"]').waitFor()
  await checkStage(t, page, 2)
  await shot(page, '05-station2-3840-layout-only')
  await page.setViewportSize(desktop)
  await page.locator('.work-host[data-scale="1"]').waitFor()
  await canvas.evaluate(el => { window.originalCanvas = el })
  async function singleDisplay() {
    assert.equal(await page.locator('canvas').count(), 1)
    assert.ok(await canvas.evaluate(el => el === window.originalCanvas))
    assert.equal(streams.size, 1)
    assert.ok(streams.has(stream))
    assert.equal(connections, 1)
    assert.equal(await page.evaluate(() => window.peakTimers), 1)
  }
  async function lose() {
    await canvas.evaluate(el => el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
    await button('恢复 3D 显示').waitFor()
    assert.equal(await canvas.isVisible(), false)
    assert.equal(await page.locator('.terminal-playback').count(), 0)
    assert.deepEqual(await timers(), [])
    assert.equal(await devices.count(), 2)
    await singleDisplay()
  }
  for (const cycle of [1, 2]) {
    if (cycle === 2) {
      await page.locator('[data-widget=metrics] button').click()
      assert.deepEqual(await timers(), [10000])
    }
    await lose()
    const temperature = cycle === 1 ? 27.6 : 23.8
    const update = await fetch(upstream.url + '/__test__/devices/A', {
      method: 'PUT', body: JSON.stringify({ temperature }),
    })
    assert.equal(update.status, 200)
    await a.locator('strong').filter({ hasText: String(temperature) }).waitFor()
    assert.equal(await a.getAttribute('data-quality'), 'live')
    if (cycle === 1) await a.locator('button').click()
    await a.locator('dd').waitFor()
    assert.deepEqual(await timers(), [])
    await shot(page, (cycle === 1 ? '06' : '08') + '-lost-' + cycle)
    await button('恢复 3D 显示').click()
    await checkStage(t, page, 1)
    await canvas.waitFor()
    assert.deepEqual(await timers(), [7000])
    await singleDisplay()
    await shot(page, (cycle === 1 ? '07' : '09') + '-restored-' + cycle)
    await checkStage(t, page, 2)
    assert.deepEqual(await timers(), [8000])
    await singleDisplay()
    t.diagnostic('cycle ' + cycle + ': live=' + temperature + ', timers=0→1, station=1→2, same canvas and SSE')
  }
  async function cleared() {
    assert.equal(await page.locator('canvas,.work-host,[data-quality],.terminal-playback,.render-problem').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /机柜|°C|进风温度/)
    assert.deepEqual(await timers(), [])
  }
  await lose()
  const started = Date.now()
  await manage('DELETE', 'terminals/' + first.id)
  await page.getByText('终端已撤销', { exact: true }).waitFor({ timeout: 2000 })
  t.diagnostic('Degraded revoke to clear ' + (Date.now() - started) + ' ms')
  await cleared()
  assert.equal(streams.size, 0)
  assert.ok(stream.writableEnded)
  await shot(page, '10-degraded-revoked')

  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type.includes('webgl') ? null : get.call(this, type, ...args)
    }
  })
  const second = await pair(Date.now() + 14000)
  await page.locator('.render-problem').filter({ hasText: '三维初始化失败' }).waitFor()
  await b.locator('button').press('Enter')
  await b.locator('dd').waitFor()
  assert.equal(await canvas.count(), 0)
  assert.deepEqual(await timers(), [])
  await shot(page, '11-init-failed')
  await page.context().setOffline(true)
  await page.getByText('连接中断，正在重连').waitFor()
  await cleared()
  await shot(page, '12-degraded-offline')
  assert.ok(Date.now() < second.authorizedUntil)
  await page.getByText('终端授权已到期', { exact: true }).waitFor()
  const offset = Date.now() - second.authorizedUntil
  assert.ok(offset >= -150 && offset < 1000, 'offline cutoff offset ' + offset)
  assert.equal(await page.evaluate(() => navigator.onLine), false)
  await cleared()
  assert.equal(streams.size, 0)
  await shot(page, '13-degraded-expired')
  await page.context().setOffline(false)
  await page.reload()
  await page.getByText('终端授权已到期', { exact: true }).waitFor()
  await cleared()
  assert.equal(connections, 2)
  t.diagnostic('Degraded offline cutoff offset ' + offset + ' ms, SSE=0')
})
