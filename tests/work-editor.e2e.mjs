import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { browserTest } from './browser.mjs'

test('G2/T07b Chrome: compose, validate, persist and try a real scene', {timeout:120000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'work-compose-'))
  const owner = randomUUID()
  const upstream = await startTest()
  const app = await createApp({OWNER_KEY:owner, STORAGE:dir, TEST_ENDPOINT:upstream.url+'/devices', POLL_MS:'2000'})
  const base = await app.listen({host:'127.0.0.1',port:0})
  t.after(async () => {
    await app.close()
    upstream.server.closeAllConnections()
    await new Promise(resolve=>upstream.server.close(resolve))
    rmSync(dir,{recursive:true,force:true})
  })
  const newPage = await browserTest(t)
  const page = await newPage()
  page.on('pageerror', error => console.error(error.message))
  page.setDefaultTimeout(12000)
  const api = page.request
  const headers = {'X-Studio':'1'}
  assert.equal((await api.post(base+'/api/login',{headers,data:{key:owner}})).status(),200)
  const manage = base+'/api/manage/'
  const doc = await (await api.post(manage+'templates/room-space',{headers,data:{}})).json()
  const workspace = await (await api.get(manage+'workspace?scene='+doc.sceneId,{headers})).json()
  const rack = doc.nodes[4]
  rack.bindingId = randomUUID()
  doc.bindings = [{
    id:rack.bindingId, deviceInstanceId:randomUUID(), externalDeviceId:'A', sourceVersion:workspace.source,
    itemsPath:'/items', deviceIdPath:'/id', sourceTimestampPath:'/time', fieldPath:'/metrics/temperature',
    title:rack.name, label:'温度', unit:'°C', valueType:'number', precision:1, maxAgeSeconds:300, threshold:35,
    fields:[{label:'回风温度',fieldPath:'/metrics/missing',unit:'°C',valueType:'number',precision:1}],
  }]
  assert.equal((await api.put(manage+'draft',{headers:{...headers,'If-Match':'"0"'},data:doc})).status(),200)
  await page.addInitScript(({scene,id})=>{
    localStorage.setItem('studio:last',scene)
    localStorage.setItem('studio:selected:'+scene,id)
  },{scene:doc.sceneId,id:rack.id})
  const button = name=>page.getByRole('button',{name,exact:true})
  const choose = async (name,label)=>{
    await page.getByRole('combobox',{name,exact:true}).click()
    await page.getByRole('option',{name:label,exact:true}).click()
  }
  const shot = async name=>{
    if (!process.env.WORK_EDITOR_EVIDENCE) return
    mkdirSync(process.env.WORK_EDITOR_EVIDENCE,{recursive:true})
    await page.screenshot({path:join(process.env.WORK_EDITOR_EVIDENCE,name+'.png')})
  }
  const apply = async name=>{
    await button(name).click()
    await button('应用模板').click()
    await page.locator('.work-ruler').filter({hasText:name+' · v1'}).waitFor()
  }
  const enter = async ()=>{
    await button('作品编排').click()
    await page.locator('.work-host .load-complete').waitFor({state:'attached'})
    await page.locator('[data-widget=metrics]').filter({hasText:'24.1'}).waitFor()
  }
  await page.setViewportSize({width:1440,height:900})
  await page.goto(base)
  await enter()
  const host = page.locator('.work-host')
  const board = page.locator('.work-board')
  const metric = page.locator('[data-widget=metrics]')
  const detail = page.locator('[data-widget=side]')
  assert.match(await detail.innerText(),/无数据/)
  assert.match(await detail.innerText(),/—/)
  await button('左右双栏').click()
  await page.getByRole('dialog').filter({hasText:'布局差异'}).waitFor()
  await shot('01-diff')
  await button('取消').click()
  assert.equal(await metric.evaluate(el=>el.offsetLeft),32)
  await apply('中间 3D + 底栏')
  assert.equal(await metric.evaluate(el=>el.offsetTop),800)
  await button('撤销').click()
  assert.equal(await metric.evaluate(el=>el.offsetTop),32)
  await button('重做').click()
  const title = page.getByLabel('标题',{exact:true})
  await title.fill('机列温度')
  await title.press('Tab')
  await choose('数据范围','固定设备')
  await choose('选择设备',rack.name+' · A')
  await choose('图表','同单位条形图')
  await choose('数据范围','指定集合')
  await button('应用集合').click()
  await page.getByRole('alert').filter({hasText:'至少需要一台设备'}).waitFor()
  assert.match(await metric.innerText(),/24.1/)
  await page.locator('.work-properties').getByRole('checkbox',{name:rack.name+' · A',exact:true}).check()
  await button('应用集合').click()
  await button('挂起设备详情').click()
  await page.getByText(/生效动作/).waitFor()
  await button('确认挂起').click()
  await detail.waitFor({state:'detached'})
  assert.equal(await detail.count(),0)
  await button('启用设备详情').click()
  await button('确认启用').click()
  await detail.waitFor()
  assert.match(await detail.innerText(),/无数据/)
  const response = page.waitForResponse(r=>r.url()===manage+'works' && r.request().method()==='POST')
  await button('保存').click()
  const saved = await (await response).json()
  assert.ok(saved.id,saved.error)
  await page.locator('.work-header .save-state').filter({hasText:'已保存'}).waitFor()
  assert.equal(saved.document.page.template.id,'bottom')
  assert.deepEqual(saved.document.page.widgets[1].deviceRefs,[doc.bindings[0].deviceInstanceId])
  const invalid = structuredClone(saved.document)
  invalid.page.widgets[1].deviceRefs = []
  assert.equal((await api.put(manage+'works/'+saved.id,{headers,data:{revision:0,document:invalid}})).status(),400)
  invalid.page.widgets[1].deviceRefs = [randomUUID()]
  assert.equal((await api.put(manage+'works/'+saved.id,{headers,data:{revision:0,document:invalid}})).status(),400)
  await page.reload()
  await enter()
  assert.match(await metric.innerText(),/机列温度/)
  assert.equal(await metric.evaluate(el=>el.offsetTop),800)
  await shot('02-editor')
  const size = await board.boundingBox()
  await page.setViewportSize({width:1920,height:1080})
  await page.waitForFunction(width=>document.querySelector('.work-board').getBoundingClientRect().width>width+100,size.width)
  const enlarged = await board.boundingBox()
  assert.ok(Math.abs(enlarged.width/enlarged.height-16/9)<0.001)
  await apply('单侧详情')
  await apply('全屏浮层')
  const handle = metric.locator('.work-caption')
  const start = await handle.boundingBox()
  await page.mouse.move(start.x+18,start.y+10)
  await page.mouse.down()
  await page.mouse.move(start.x+82,start.y+38,{steps:4})
  await page.mouse.up()
  assert.ok(await metric.evaluate(el=>el.offsetLeft>32 && el.offsetLeft%8===0))
  await button('撤销').click()
  const box = await metric.boundingBox()
  assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x+15,y+10).closest('[data-widget]')?.dataset.widget,box),'metrics')
  await handle.click()
  assert.equal(await host.getAttribute('data-selected'),rack.id)
  await button('试一下').click()
  await page.locator('.trying').waitFor()
  await page.waitForFunction(width=>document.querySelector('.work-board').getBoundingClientRect().width>width,enlarged.width)
  await shot('03-preview')
  const tag = page.locator('.model-tag').filter({hasText:rack.name})
  await tag.dblclick()
  const popup = page.locator('.work-popup')
  await popup.waitFor()
  assert.match(await popup.innerText(),/24.1/)
  await shot('04-detail')
  await button('关闭详情').click()
  await button('退出预览').click()
  assert.equal(await host.getAttribute('data-selected'),rack.id)
  assert.equal(await board.locator('canvas').count(),1)
  await page.context().close()
})
