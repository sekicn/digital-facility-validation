import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { browserTest } from './browser.mjs'
import { terminalPage, assertRestart, dumpTerminalPages } from './terminal-browser.mjs'
import { loopFixture } from './terminal-loop-fixture.mjs'

async function shot(page, name) {
  const directory = process.env.TERMINAL_EVIDENCE
  if (directory) mkdirSync(directory, { recursive: true })
  return page.screenshot({ path: directory && join(directory, 'loop-' + name + '.png') })
}

async function configure(t, { base, key, scene }) {
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(20000)
  await page.setViewportSize({ width: 1600, height: 960 })
  const login = await page.request.post(base + '/api/login', { headers: { 'X-Studio': '1' }, data: { key } })
  assert.equal(login.status(), 200)
  await page.addInitScript(id => localStorage.setItem('studio:last', id), scene.sceneId)
  await page.goto(base)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  async function choose(name, value) {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }
  await click('作品编排')
  await page.locator('.work-host .load-complete').waitFor({ state: 'attached' })
  await choose('数据范围', '固定设备')
  await choose('选择设备', '机柜 A · 本机测试源 · A')
  await click('终端轮播')
  const toggle = page.getByRole('switch', { name: '开启循环播放' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await toggle.click()
  await click('添加第三站')
  await choose('停留时间 2', '2 秒')
  await shot(page, '00-settings')
  await click('应用配置')
  const saved = page.waitForResponse(r => r.url().includes('/manage/works/') && r.request().method() === 'PUT')
  await click('保存')
  const work = await (await saved).json()
  assert.deepEqual(work.document.page.terminalLoop.stations.map(s => s.dwellSeconds), [3, 2, 3])
  await click('发布')
  const dialog = page.getByRole('dialog').filter({ hasText: '发布作品' })
  for (const id of ['A', 'B']) {
    await dialog.getByRole('checkbox', { name: '机柜 ' + id + ' · 本机测试源 · ' + id, exact: true }).check()
  }
  const published = page.waitForResponse(r => r.url().endsWith('/releases') && r.request().method() === 'POST')
  await click('确认发布')
  const release = await (await published).json()
  assert.equal(release.document.terminalLoop.length, 3)
  await page.context().close()
  return { work, release }
}

test('G3-2 terminal loops immutable cameras, yields to interaction, recovers and clears with B07', { timeout: 200000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'g32-chrome-'))
  const errors = []
  let context, page
  t.after(async () => {
    if (context && (!t.passed || errors.length)) await dumpTerminalPages(t, context)
    await context?.close()
    rmSync(profile, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  const fixture = await loopFixture(t)
  const { base, bookmarks, issue, manage, streams, saveBookmarks, publishLoop } = fixture
  const { work, release } = await configure(t, fixture)
  await saveBookmarks([bookmarks[0], bookmarks[2]])
  const partial = await publishLoop(work.id, work.document.revision)
  await saveBookmarks([])
  const missing = await publishLoop(work.id, work.document.revision)

  async function launch(reducedMotion, restartUrl) {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROME_BIN || 'google-chrome',
      headless: true, viewport: { width: 1920, height: 1080 }, reducedMotion,
      args: ['--enable-unsafe-swiftshader'],
    })
    page = await terminalPage(t, context, restartUrl)
    page.setDefaultTimeout(20000)
    page.on('pageerror', e => errors.push(e.message))
    function observeTransitions() {
      window.transitions = 0
      new MutationObserver(() => {
        if (document.querySelector('.terminal-playback[data-playback=moving]')) window.transitions++
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-playback'] })
    }
    await page.addInitScript(observeTransitions)
    // Init scripts only run on future navigations, not an already restored document.
    if (restartUrl && page.url() === restartUrl) await page.evaluate(observeTransitions)
    t.diagnostic('Chrome ' + context.browser().version() + ' reducedMotion=' + reducedMotion)
  }
  async function pair(version, until = Date.now() + 150000) {
    const registration = await issue(until, version.id)
    await page.goto(base + '/?terminal=' + registration.id)
    await page.getByLabel('一次性配对码').fill(registration.code)
    await page.getByRole('button', { name: '配对并打开作品' }).click()
    return registration
  }
  async function station(number, name) {
    const label = page.locator('.terminal-playback[data-playback=playing][data-station="' + number + '"]')
    await label.filter({ hasText: bookmarks[number - 1].name }).waitFor()
    const card = page.locator('[data-widget=metrics]')
    await card.locator('[data-quality=live]').filter({ hasText: '24.1' }).waitFor()
    assert.equal(await card.locator('button').count(), 1)
    assert.match(await card.innerText(), /机柜 A/)
    assert.equal(streams.size, 1)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (name) return shot(page, name)
  }
  async function cleared(text, name) {
    await page.getByText(text, { exact: true }).waitFor()
    assert.equal(await page.locator('.terminal-playback, .work-host, canvas, [data-quality]').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /24\.1|25\.1|机柜|双柜全景/)
    await shot(page, name)
  }
  // Compare the rendered centre of the viewport, excluding badges and metric cards.
  async function pixels(png) {
    return sharp(png).extract({ left: 480, top: 150, width: 940, height: 800 }).resize(94, 80).raw().toBuffer()
  }
  function difference(a, b) {
    return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length
  }
  await launch('no-preference')
  const registration = await pair(release)
  const first = await pixels(await station(1, '01-overview'))
  const stream = [...streams][0]
  const started = Date.now()
  stream.once('close', () => t.diagnostic('Initial client SSE closed at +' + (Date.now() - started) + ' ms'))
  const second = await pixels(await station(2, '02-front'))
  const third = await pixels(await station(3, '03-side'))
  const repeat = await pixels(await station(1, '04-wrapped'))
  const differences = [difference(first, second), difference(second, third), difference(first, third)]
  t.diagnostic('Viewport differences ' + differences.join(', ') + ', wrap ' + difference(first, repeat))
  assert.ok(Math.min(...differences) > 1)
  assert.ok(difference(first, repeat) < Math.min(...differences) / 2)
  assert.ok(await page.evaluate(() => window.transitions) >= 3)
  await page.mouse.move(950, 540)
  await page.mouse.down()
  await page.mouse.move(1130, 680, { steps: 5 })
  const paused = page.locator('.terminal-playback[data-playback=paused]')
  await paused.waitFor()
  await page.mouse.up()
  await page.mouse.wheel(0, 160)
  await page.mouse.move(120, 170)
  await page.locator('[data-widget=metrics] button').click()
  const lastInput = Date.now()
  await delay(4000)
  assert.ok(await paused.isVisible())
  await shot(page, '05-paused')
  await station(1, '06-resumed')
  assert.ok(Date.now() - lastInput >= 9900)
  await station(2)
  assert.ok(streams.has(stream))
  t.diagnostic('Drag, zoom and selection paused playback. Idle recovery retained the original SSE.')
  await context.setOffline(true)
  await cleared('连接中断，正在重连', '07-disconnected')
  await delay(6500)
  await context.setOffline(false)
  await station(1)
  await station(2, '08-reconnected')
  await page.reload()
  await station(1)
  await station(2, '09-reloaded')
  await context.close()
  const restartUrl = base + '/?terminal=' + registration.id
  await launch('reduce', restartUrl)
  if (page.url() !== restartUrl) await page.goto(restartUrl)
  await station(1)
  await station(2, '10-restarted')
  assertRestart(t, context, restartUrl, streams)
  assert.equal(await page.evaluate(() => window.transitions), 0)
  const active = [...streams][0]
  await manage('DELETE', 'terminals/' + registration.id)
  await cleared('终端已撤销', '11-revoked')
  assert.equal(active.writableEnded, true)
  assert.equal(streams.size, 0)
  t.diagnostic('Reconnect, reload and Chrome restart each reached station 2 with one SSE. Revocation closed it.')

  const limited = await pair(partial)
  await station(1)
  await page.getByText('第 2 站失效，已跳过').waitFor()
  await station(3, '12-skipped')
  await manage('DELETE', 'terminals/' + limited.id)
  await page.getByText('终端已撤销').waitFor()
  const fallback = await pair(missing)
  await page.locator('.terminal-playback[data-playback=fallback]').filter({ hasText: '默认全景' }).waitFor()
  assert.equal(streams.size, 1)
  await shot(page, '13-panorama')
  await manage('DELETE', 'terminals/' + fallback.id)
  await page.getByText('终端已撤销').waitFor()

  const final = await pair(release, Date.now() + 14000)
  await station(1)
  await context.setOffline(true)
  await cleared('连接中断，正在重连', '14-before-cutoff')
  assert.ok(Date.now() < final.authorizedUntil)
  await cleared('终端授权已到期', '15-expired')
  assert.equal(await page.evaluate(() => navigator.onLine), false)
  await context.setOffline(false)
  await page.reload()
  await page.getByText('终端授权已到期').waitFor()
  assert.equal(streams.size, 0)
  t.diagnostic('Missing station skipped, all missing fell back to panorama, offline cutoff blocked restart.')
})
