import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { browserTest } from './browser.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'

const evidence = process.env.WORK_MULTISCENE_EVIDENCE
async function shot(page, name) {
  if (!evidence) return
  await mkdir(evidence,{recursive:true})
  await page.screenshot({path:join(evidence,name+'.png')})
}
const button = (page,name) => page.getByRole('button',{name,exact:true})
async function choose(page,name,option) {
  await page.getByRole('combobox',{name,exact:true}).click()
  await page.getByRole('option',{name:option,exact:true}).click()
}
async function ready(page) {
  await page.locator('.work-host .load-complete').waitFor({state:'attached'})
}
async function paint(page) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
}
const short = id=>id.slice(0,8)

async function author(page,site) {
  const {a,b,c,work,data,base,headers,owner,key} = site
  const shared = structuredClone(work)
  delete shared.multiScene
  for (const page of shared.additionalPages) page.widgets[0].sceneRef = a.sceneId
  const original = await data('POST','works',{document:shared})
  const path = 'works/'+original.id
  const session = await page.request.post(base+'/api/login',{headers,data:{key:owner}})
  assert.equal(session.status(),200)
  await page.addInitScript(id=>localStorage.setItem('studio:last',id),a.sceneId)
  await page.goto(base)
  await button(page,'作品编排').click()
  await ready(page)
  await button(page,'启用多场景导航').click()
  for (const [tab,floor] of [['内部预案',c],['二层',b]]) {
    await button(page.locator('.work-pages'),tab).click()
    const manifest = page.waitForResponse(r=>r.url().includes('/previews/') && r.url().endsWith('/manifest'))
    await choose(page,'页面场景',floor.name+' · '+short(floor.sceneId))
    await manifest
    await ready(page)
  }
  for (const floor of [a,b]) {
    await choose(page,'定位设备','列头柜 · '+short(key(floor)))
    await choose(page,'首选位置',floor.name+' · 列头柜 · '+short(floor.nodes[0].id))
    await choose(page,'定位书签','正面')
  }
  const save = page.waitForResponse(r=>r.url().endsWith('/'+path) && r.request().method()==='PUT')
  await button(page,'保存').click()
  const saved = await (await save).json()
  assert.deepEqual(saved.document.multiScene.locations,work.multiScene.locations.slice(0,2))
  await page.locator('.save-state').filter({hasText:'已保存'}).waitFor()
  await shot(page,'01-editor')
  await button(page,'发布').click()
  const dialog = page.getByRole('dialog').filter({hasText:'发布作品'})
  await dialog.getByRole('checkbox',{name:'二层'}).check()
  const options = dialog.locator('.multi-list input')
  assert.equal(await options.count(),3)
  for (const option of await options.all()) await option.check()
  await shot(page,'02-release-scope')
  const response = page.waitForResponse(r=>r.url().endsWith(path+'/releases') && r.request().method()==='POST')
  await button(dialog,'确认发布').click()
  const r1 = await (await response).json()
  assert.equal(r1.number,1,r1.error)
  await page.close()
  return {r1,path,saved}
}

test('G4-1 Chrome: explicit floor mapping, two audiences, A08, rollback, mobile and revoke', async t=>{
  const open = await browserTest(t)
  const streams = new Set()
  let starts = 0
  const site = await floorFixture(t,app=>app.addHook('onRequest',async(req,res)=>{
    if (!req.url.startsWith('/api/work-releases/') || !req.url.endsWith('/stream')) return
    streams.add(res.raw)
    starts++
    res.raw.once('close',()=>streams.delete(res.raw))
  }))
  const {base,data,a,b,c,key,releaseBody,snapshot} = site
  const editor = await open()
  await editor.setViewportSize({width:1920,height:1080})
  const {r1,path,saved} = await author(editor,site)
  const url = release=>base+'/?work='+release.id+'#'+release.token
  const frozen = await snapshot(r1)
  const [manifest,projection] = frozen
  assert.equal(projection.scenes.length,2)
  assert.equal(projection.assets.length,2)
  assert.doesNotMatch(JSON.stringify(frozen),/内部|private/)
  for (const id of [c.sceneId,key(c),c.nodes[0].assetVersionId]) assert.ok(!JSON.stringify(frozen).includes(id))
  const [locA,locB] = manifest.multiScene.locations
  assert.notEqual(locA.deviceRef,locB.deviceRef)
  const rackB = projection.scenes[1].nodes[0]
  assert.equal(rackB.id,locB.nodeRef)
  assert.equal(rackB.position[0],2)
  b.nodes[0].position[0]=3
  await data('PUT','draft',b,{'If-Match':'"0"'})
  saved.document.additionalPages[0].name='二层新版'
  const update = await data('PUT',path,{revision:1,document:saved.document})
  const r2 = await data('POST',path+'/releases',releaseBody(true,update.document.revision))
  const newer = await snapshot(r2)
  assert.equal(newer[0].additionalPages[0].name,'二层新版')
  assert.equal(newer[1].scenes[1].nodes[0].position[0],3)
  assert.deepEqual(await snapshot(r1),frozen)
  const restricted = await data('POST',path+'/releases',releaseBody(false,update.document.revision))
  const limited = await open()
  await limited.goto(url(restricted))
  await ready(limited)
  await limited.locator('.floor-list').filter({hasText:'27.6'}).waitFor()
  const prefix = base+'/api/work-releases/'+restricted.id+'/'
  for (const resource of ['scene?scene=floor-b','scene?scene='+c.sceneId,'manifest?page=second',
    'models/'+rackB.assetRef,'models/'+c.nodes[0].assetVersionId])
    assert.ok([403,404].includes((await limited.request.get(prefix+resource)).status()),resource)
  for (const resource of ['manifest','scene','telemetry']) {
    const res = await limited.request.get(prefix+resource)
    assert.equal(res.status(),200)
    assert.doesNotMatch(await res.text(),/二层|内部|rack-b|floor-b|66\.9/)
  }
  assert.doesNotMatch(await limited.locator('body').innerText(),/二层|内部|66\.9/)
  await shot(limited,'03-limited')
  await limited.close()
  t.diagnostic('Two audiences, limited scene/model/telemetry denied. R2 changed name and X=3. R1 kept X=2.')

  const page = await open()
  await page.setViewportSize({width:1920,height:1080})
  // Hold a real, fully received response after parsing, even if fetch is later aborted.
  await page.addInitScript(()=>{
    const fetch = window.fetch.bind(window)
    window.fetch = async (url,options)=>{
      const response = await fetch(url,options)
      if (window.delayFloor && String(url).endsWith('/scene?scene='+window.delayFloor)) {
        window.delayFloor = ''
        const parse = response.json.bind(response)
        response.json = async ()=>{
          const body = await parse()
          await new Promise(resolve=>{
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
  await page.goto(url(r1))
  await ready(page)
  const host = page.locator('.work-host')
  const list = page.locator('.floor-list')
  const nav = page.locator('.work-pages')
  const progress = page.locator('.floor-status[role=status]')
  const device = id=>list.locator('[data-device="'+id+'"]')
  const tab = name=>button(nav,name)
  const filter = page.getByLabel('筛选设备')
  await device(locA.deviceRef).filter({hasText:'27.6'}).waitFor()
  await device(locB.deviceRef).filter({hasText:'66.9'}).waitFor()
  assert.equal(await list.getByText('列头柜',{exact:true}).count(),2)
  const canvas = await page.locator('canvas').elementHandle()
  const stream = [...streams][0]
  const initial = starts
  async function check(id,selected) {
    await progress.waitFor({state:'hidden'})
    await ready(page)
    await paint(page)
    assert.equal(await host.getAttribute('data-page'),id)
    if (selected!==undefined) assert.equal(await host.getAttribute('data-selected'),selected)
    assert.equal(await page.locator('canvas').count(),1)
    assert.ok(await canvas.evaluate(el=>el.isConnected))
    assert.equal(streams.size,1)
    assert.ok(streams.has(stream))
    assert.equal(starts,initial)
  }
  async function delayed(location) {
    await page.evaluate(id=>{
      window.delayFloor=id
      window.releaseFloor=undefined
      window.lateDelivered=false
    },location.sceneRef)
    await device(location.deviceRef).click()
    await page.waitForFunction(()=>!!window.releaseFloor)
    await progress.waitFor()
  }
  async function deliver() {
    assert.ok(await page.evaluate(()=>window.pendingFloor.aborted))
    await page.evaluate(()=>window.releaseFloor())
    await page.waitForFunction(()=>window.lateDelivered)
    await paint(page)
  }
  const tag = page.locator('.model-tag')
  const pose = () => tag.evaluate(el=>[parseFloat(el.style.left),parseFloat(el.style.top)])
  await list.getByText('风道温度',{exact:true}).click()
  const detail = page.locator('.floor-detail')
  assert.match(await detail.innerText(),/位置未配置/)
  assert.match(await detail.innerText(),/32\.4/)
  await check('overview','')
  await shot(page,'04-no-model')
  await device(locA.deviceRef).click()
  await check('overview',locA.nodeRef)
  await filter.fill('列头柜')
  await tag.waitFor()
  const before = await pose()
  const region = await page.locator('canvas').boundingBox()
  await page.mouse.move(region.x+region.width*.5,region.y+region.height*.65)
  await page.mouse.wheel(0,380)
  await page.waitForFunction(prev=>Math.abs(parseFloat(document.querySelector('.model-tag').style.top)-prev)>2,before[1])
  await paint(page)
  const original = await pose()
  await shot(page,'05-floor-a')
  await delayed(locB)
  await shot(page,'06-cancellable')
  await button(progress,'取消').click()
  await deliver()
  await check('overview',locA.nodeRef)
  assert.deepEqual(await pose(),original)
  // Exercise the GLB failure path after the target scene JSON has succeeded.
  await page.route('**/models/'+rackB.assetRef,route=>route.fulfill({status:503,body:'unavailable'}),{times:1})
  await device(locB.deviceRef).click()
  await page.locator('.floor-status[role=alert]').waitFor()
  await check('overview',locA.nodeRef)
  assert.deepEqual(await pose(),original)
  await shot(page,'07-model-failed')
  await button(page,'重试').click()
  await check('second',locB.nodeRef)
  assert.match(await detail.innerText(),/66\.9/)
  await shot(page,'08-retry-floor-b')
  await page.route('**/scene?scene='+locA.sceneRef,route=>route.fulfill({status:503,body:'unavailable'}),{times:1})
  await tab('返回').click()
  await page.locator('.floor-status[role=alert]').waitFor()
  await check('second',locB.nodeRef)
  await button(page,'重试').click()
  await check('overview',locA.nodeRef)
  assert.equal(await filter.inputValue(),'列头柜')
  assert.deepEqual(await pose(),original)
  await shot(page,'09-return')
  await device(locB.deviceRef).click()
  await check('second',locB.nodeRef)
  await delayed(locA)
  await device(locB.deviceRef).click()
  await check('second',locB.nodeRef)
  const latest = await pose()
  await deliver()
  await check('second',locB.nodeRef)
  assert.deepEqual(await pose(),latest)
  await shot(page,'10-late-a')
  t.diagnostic('A08 actual late response ignored, B selection and camera projection stable. Back restored '+original.join(',')+'.')
  for (let i=0;i<8;i++) {
    await tab(i%2 ? '二层':'一层').click()
    await check(i%2 ? 'second':'overview','')
  }
  await page.setViewportSize({width:390,height:844})
  await device(locA.deviceRef).click()
  await check('overview',locA.nodeRef)
  await filter.fill('device')
  const scroll = await list.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop})
  assert.ok(scroll>0)
  await shot(page,'11-mobile-a')
  await tab('二层').click()
  await check('second','')
  await tab('返回').click()
  await check('overview',locA.nodeRef)
  assert.equal(await list.evaluate(el=>el.scrollTop),scroll)
  assert.equal(await filter.inputValue(),'device')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=390))
  await shot(page,'12-mobile-return')
  await delayed(locB)
  await shot(page,'13-revoke-loading')
  const start = Date.now()
  await data('DELETE','work-releases/'+r1.id)
  await page.getByText(/访问已失效/).waitFor({timeout:3000})
  const elapsed = Date.now()-start
  await deliver()
  assert.equal(await page.locator('canvas,.work-host,.floor-reader,.work-pages').count(),0)
  assert.doesNotMatch(await page.locator('body').innerText(),/列头柜|27\.6|66\.9|一层|二层/)
  assert.equal(streams.size,0)
  await shot(page,'14-revoked')
  t.diagnostic('Eight switches plus mobile return, scroll='+scroll+', one original Canvas and SSE, revoke to clear '+elapsed+' ms. Streams=0.')
  await page.close()
})
