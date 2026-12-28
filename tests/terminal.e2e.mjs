import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { terminalFixture } from './terminal-fixture.mjs'
import { browserTest } from './browser.mjs'
import { terminalPage, assertRestart, dumpTerminalPages } from './terminal-browser.mjs'

test('B07 owner manages a terminal from the selected release in publication history', async t => {
  const {base,key,scene,release,manage} = await terminalFixture(t)
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(16000)
  await page.setViewportSize({width:1600,height:960})
  const login = await page.request.post(base+'/api/login',{headers:{'X-Studio':'1'},data:{key}})
  assert.equal(login.status(),200)
  await page.addInitScript(id => localStorage.setItem('studio:last',id),scene.sceneId)
  await page.goto(base)
  const click = name => page.getByRole('button',{name,exact:true}).click()
  await click('作品编排')
  await click('发布记录')
  await click('受管终端')
  await page.getByLabel('终端名称').fill('大厅验收屏')
  await click('生成配对码')
  const address = await page.getByLabel('终端地址').inputValue()
  const id = new URL(address).searchParams.get('terminal')
  const code = await page.getByLabel(/一次性配对码/).inputValue()
  const [registered] = await manage('GET','terminals')
  assert.equal(registered.id,id)
  assert.equal(registered.release,release.id)
  const response = await page.request.post(base+'/api/terminals/'+id+'/pair',{headers:{'X-Studio':'1'},data:{code}})
  assert.equal(response.status(),200)
  await click('刷新状态')
  await page.getByText('已配对',{exact:false}).waitFor()
  const cutoff = page.getByLabel('本地授权截止时间')
  const extended = await cutoff.evaluate(el => new Date(el.valueAsNumber+3600000).toISOString().slice(0,19))
  await cutoff.fill(extended)
  await click('续至上方时间')
  await click('确认')
  const manager = page.getByRole('dialog',{name:'受管终端',exact:true})
  await manager.getByRole('button',{name:'撤销',exact:true}).click()
  assert.ok((await manage('GET','terminals'))[0].authorizedUntil > registered.authorizedUntil)
  await click('确认')
  await manager.getByText(/已撤销/).waitFor()
  assert.equal((await manage('GET','terminals'))[0].revoked,1)
})

test('B07 persistent Chrome profile: pair, renew, recover, restart, revoke, expire offline', {timeout:120000}, async t => {
  const profile = mkdtempSync(join(tmpdir(),'b07-chrome-'))
  const evidence = process.env.TERMINAL_EVIDENCE
  const errors = []
  let context, page
  t.after(async () => {
    if (context && (!t.passed || errors.length)) await dumpTerminalPages(t, context)
    await context?.close()
    rmSync(profile,{force:true,recursive:true})
    assert.deepEqual(errors,[])
  })
  const {base,upstream,issue,manage,streams} = await terminalFixture(t)
  async function launch(restartUrl) {
    context = await chromium.launchPersistentContext(profile,{
      executablePath:process.env.CHROME_BIN || 'google-chrome',
      headless:true, viewport:{width:1920,height:1080}, reducedMotion:'reduce',
      args:['--enable-unsafe-swiftshader'],
    })
    page = await terminalPage(t, context, restartUrl)
    page.setDefaultTimeout(16000)
    page.on('pageerror', e => errors.push(e.message))
    t.diagnostic('Chrome '+context.browser().version())
  }
  async function shot(name) {
    const form = page.locator('.terminal-gate form')
    if (await form.isVisible()) {
      const gate = await form.boundingBox()
      assert.ok(Math.abs(gate.x+gate.width/2-960)<2)
    }
    if (!evidence) return
    mkdirSync(evidence,{recursive:true})
    await page.screenshot({path:join(evidence,name+'.png')})
  }
  async function live(value) {
    await page.locator('.work-host .load-complete').waitFor({state:'attached'})
    await page.locator('[data-widget=metrics] [data-quality=live]').filter({hasText:value}).waitFor()
    assert.equal(await page.locator('[data-widget=metrics] button').count(),1)
    assert.doesNotMatch(await page.locator('body').innerText(),/私有字段|私有机柜/)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(streams.size,1)
  }
  async function cleared() {
    assert.equal(await page.locator('.work-host,canvas,[data-quality],.work-popup').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/24\.1|27\.6|进风温度|机柜|°C/)
    assert.deepEqual(await page.evaluate(async () => [
      localStorage.length, sessionStorage.length, (await caches.keys()).length, (await indexedDB.databases()).length,
    ]),[0,0,0,0])
  }
  async function pair(registration, first = false) {
    await page.goto(base+'/?terminal='+registration.id)
    const field = page.getByLabel('一次性配对码')
    await field.waitFor()
    if (first) await shot('01-pair')
    await field.fill(registration.code)
    const response = page.waitForResponse(res => res.url().endsWith('/session') && res.ok())
    await page.getByRole('button',{name:'配对并打开作品'}).click()
    return (await response).json()
  }
  await launch()
  const registration = await issue()
  const lease = await pair(registration,true)
  await live('24.1')
  await shot('02-paired')
  const path = 'terminals/'+registration.id
  assert.equal(await page.evaluate(() => document.cookie),'')
  assert.equal((await page.request.get(base+'/api/manage/workspace')).status(),403)
  const initialStream = [...streams][0]
  const renewed = await (await page.waitForResponse(r => r.url().endsWith('/session') && r.ok())).json()
  assert.ok(renewed.sessionUntil > lease.sessionUntil)
  await delay(Math.max(0,lease.sessionUntil-Date.now()+350))
  await live('24.1')
  assert.ok(streams.has(initialStream))
  await shot('03-renewed')
  t.diagnostic('B07 renewed '+(renewed.sessionUntil-lease.sessionUntil)+' ms, original stream survived first lease')
  const extension = registration.authorizedUntil+60000
  const extended = page.waitForResponse(r => r.url().endsWith('/session') && r.ok())
  await manage('PUT',path+'/authorization',{authorizedUntil:extension})
  assert.equal((await (await extended).json()).authorizedUntil,extension)
  await live('24.1')
  await context.setOffline(true)
  await page.getByText('连接中断，正在重连').waitFor()
  await cleared()
  await shot('04-disconnected')
  const update = await fetch(upstream.url+'/__test__/devices/A',{method:'PUT',body:JSON.stringify({temperature:27.6})})
  assert.equal(update.status,200)
  await delay(6500)
  await context.setOffline(false)
  await live('27.6')
  await shot('05-reconnected')
  await page.reload()
  await live('27.6')
  await shot('06-reloaded')
  await context.close()
  const restartUrl = base+'/?terminal='+registration.id
  await launch(restartUrl)
  if (page.url() !== restartUrl) await page.goto(restartUrl)
  await live('27.6')
  assertRestart(t, context, restartUrl, streams)
  await shot('07-restarted')
  const active = [...streams][0]
  const started = Date.now()
  await manage('DELETE',path)
  await page.getByText('终端已撤销',{exact:true}).waitFor({timeout:2000})
  assert.ok(active.writableEnded)
  assert.equal(streams.size,0)
  t.diagnostic('B07 revoke to clear '+(Date.now()-started)+' ms, SSE ended')
  await cleared()
  await shot('08-revoked')
  await page.reload()
  await page.getByText('终端已撤销',{exact:true}).waitFor()
  await cleared()

  const second = await issue(Date.now()+12000)
  await pair(second)
  await live('27.6')
  await context.setOffline(true)
  await page.getByText('连接中断，正在重连').waitFor()
  await cleared()
  await shot('09-before-cutoff')
  assert.ok(Date.now()<second.authorizedUntil)
  await page.getByText('终端授权已到期',{exact:true}).waitFor()
  const offset = Date.now()-second.authorizedUntil
  assert.ok(offset>=-150 && offset<1000,'cutoff offset '+offset+' ms')
  assert.equal(await page.evaluate(()=>navigator.onLine),false)
  await cleared()
  await shot('10-expired')
  t.diagnostic('B07 offline cutoff offset '+offset+' ms')
  await context.setOffline(false)
  await page.reload()
  await page.getByText('终端授权已到期',{exact:true}).waitFor()
  await cleared()
  assert.equal(streams.size,0)
})
