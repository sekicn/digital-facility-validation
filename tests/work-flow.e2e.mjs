import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { browserTest } from './browser.mjs'

const headers = { 'X-Studio': '1' }
async function shot(page, name) {
  if (!process.env.WORK_FLOW_EVIDENCE) return
  mkdirSync(process.env.WORK_FLOW_EVIDENCE, { recursive: true })
  await page.screenshot({ path: join(process.env.WORK_FLOW_EVIDENCE, name + '.png') })
}

async function setup(t, { aimAtSecondRack = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'work-flow-'))
  const owner = randomUUID()
  const upstream = await startTest()
  const app = await createApp({ OWNER_KEY:owner, STORAGE:dir, TEST_ENDPOINT:upstream.url+'/devices', POLL_MS:'2000' })
  const streams = new Set()
  const opened = []
  app.addHook('onRequest', async (req, res) => {
    if (!/^\/api\/(manage\/previews\/[^/]+\/telemetry|work-releases\/[^/]+\/stream)$/.test(req.url)) return
    const raw = res.raw
    const writeHead = raw.writeHead.bind(raw)
    raw.writeHead = (status, ...args) => {
      if (status === 200) {
        opened.push(req.url)
        streams.add(raw)
        raw.once('close', () => streams.delete(raw))
      }
      return writeHead(status, ...args)
    }
  })
  const base = await app.listen({ host:'127.0.0.1',port:0 })
  t.after(async () => {
    for (const stream of streams) stream.destroy()
    await app.close()
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
    rmSync(dir,{recursive:true,force:true})
  })
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(18000)
  await page.setViewportSize({ width:1600,height:960 })
  const api = page.request
  const manage = base+'/api/manage/'
  const post = (path,data) => api.post(manage+path,{headers,data})
  assert.equal((await api.post(base+'/api/login',{headers,data:{key:owner}})).status(),200)
  const scene = await (await post('templates/room-space',{})).json()
  const workspace = await (await api.get(manage+'workspace?scene='+scene.sceneId)).json()
  const racks = scene.nodes.slice(4,6)
  if (aimAtSecondRack) {
    // A known world-space target gives an independent oracle for the centre ray.
    const [x, y, z] = racks[1].position
    scene.defaultCamera = { eye:[x + 2, y + 5, z + 12], target:[x, y + 1.25, z] }
  }
  scene.bindings = racks.map((rack,i) => {
    rack.bindingId = randomUUID()
    return {
      id:rack.bindingId, deviceInstanceId:randomUUID(), externalDeviceId:i?'B':'A', sourceVersion:workspace.source,
      itemsPath:'/items', deviceIdPath:'/id', sourceTimestampPath:'/time', fieldPath:'/metrics/temperature',
      title:rack.name, label:'温度', unit:'°C', valueType:'number', precision:1, maxAgeSeconds:300, threshold:25,
      fields:[{ label:'回风温度',fieldPath:'/metrics/missing',unit:'°C',valueType:'number',precision:1 }],
    }
  })
  const response = await api.put(manage+'draft',{headers:{...headers,'If-Match':'"0"'},data:scene})
  assert.equal(response.status(),200)
  const legacy = await (await post('publish',{scene:scene.sceneId,revision:(await response.json()).revision,days:1})).json()
  assert.ok(legacy.id)
  await page.addInitScript(({scene,id}) => {
    localStorage.setItem('studio:last',scene)
    localStorage.setItem('studio:selected:'+scene,id)
  },{scene:scene.sceneId,id:racks[0].id})
  await page.goto(base)
  async function countStreams(expected) {
    const until = Date.now()+5000
    while (streams.size !== expected && Date.now()<until) await delay(50)
    assert.equal(streams.size,expected)
  }
  return {dir, upstream, base, page, newPage, scene, racks, api, manage, legacy, post, opened, countStreams}
}

test('G2/A05 Chrome: pick through a resized viewport, occlude with a card, undo and reload', async t => {
  const { page, racks, manage } = await setup(t, { aimAtSecondRack:true })
  const button = name => page.getByRole('button', { name, exact:true })
  const host = page.locator('.work-host')
  const canvas = host.locator('[data-widget=room] canvas')
  const metric = host.locator('[data-widget=metrics]')
  const selected = () => host.getAttribute('data-selected')
  const layout = () => host.locator('[data-widget]').evaluateAll(widgets => widgets.map(el => ({
    id:el.dataset.widget, x:el.offsetLeft, y:el.offsetTop, width:el.offsetWidth, height:el.offsetHeight,
    z:Number(el.style.zIndex),
  })))
  async function openEditor() {
    await button('作品编排').click()
    await host.locator('.load-complete').waitFor({ state:'attached' })
    await metric.filter({ hasText:'24.1' }).waitFor()
  }
  await openEditor()
  await host.locator('[data-widget=room] .work-caption').click()
  for (const [name, value] of [['宽度',960], ['高度',544], ['X',960], ['Y',536]]) {
    const input = page.locator('.work-numbers').getByRole('spinbutton', { name, exact:true })
    await input.fill(String(value))
    await input.press('Tab')
  }
  const saved = page.waitForResponse(r => r.url() === manage+'works' && r.request().method() === 'POST')
  await button('保存').click()
  const response = await saved
  assert.equal(response.status(), 200)
  const work = await response.json()
  const room = work.document.page.widgets.find(w => w.id === 'room')
  assert.deepEqual(room.frame, { anchor:'topLeft', x:960, y:536, width:960, height:544, z:0 })
  const before = await layout()
  const box = await canvas.boundingBox()
  const board = await host.locator('.work-board').boundingBox()
  assert.ok(Math.abs(box.width - board.width / 2) < 1)
  assert.ok(Math.abs(box.height - board.height * 544 / 1080) < 1)
  assert.ok(Math.abs(box.x + box.width - board.x - board.width) < 1)
  assert.ok(Math.abs(box.y + box.height - board.y - board.height) < 1)

  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const hits = await canvas.evaluateHandle(el => {
    const events = []
    for (const type of ['pointerdown','pointerup']) el.addEventListener(type, () => events.push(type))
    return events
  })
  assert.equal(await selected(), racks[0].id)
  await page.mouse.click(x, y)
  assert.equal(await selected(), racks[1].id)
  assert.deepEqual(await hits.jsonValue(), ['pointerdown','pointerup'])
  await shot(page, 'A05-pick')

  // Put the first device row directly over the previously verified second rack.
  const row = await metric.getByRole('button').filter({ hasText:racks[0].name }).boundingBox()
  const grip = await metric.locator('.work-caption').boundingBox()
  const startX = grip.x + grip.width / 2
  const startY = grip.y + grip.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + x - row.x - row.width / 2, startY + y - row.y - row.height / 2, { steps:6 })
  await page.mouse.up()
  const moved = (await layout()).find(widget => widget.id === 'metrics')
  assert.ok(moved.x >= 960 && moved.y >= 536)
  assert.equal(await selected(), racks[1].id)
  await page.mouse.click(x, y)
  assert.equal(await selected(), racks[0].id)
  assert.deepEqual(await hits.jsonValue(), ['pointerdown','pointerup'])
  await shot(page, 'A05-card')

  await button('撤销').click()
  assert.deepEqual(await layout(), before)
  await page.locator('.save-state').filter({ hasText:'已保存' }).waitFor()
  await page.mouse.click(x, y)
  assert.equal(await selected(), racks[1].id)
  assert.deepEqual(await hits.jsonValue(), ['pointerdown','pointerup','pointerdown','pointerup'])
  await shot(page, 'A05-undo')
  await page.reload()
  await openEditor()
  assert.deepEqual(await layout(), before)
  assert.deepEqual(await (await page.request.get(manage+'works/'+work.id)).json(), work)
  await shot(page, 'A05-reload')
  t.diagnostic(`A05 (${x}, ${y}): ${racks[1].name} → ${racks[0].name} → ${racks[1].name}. Card moved to ${moved.x},${moved.y}. Saved layout restored.`)
  await page.context().close()
})

test('G2/T07c Chrome: author, publish two audiences, restore and recover drafts', {timeout:240000}, async t => {
  const {dir, upstream, base, page, newPage, scene, racks, api, manage, legacy, post, opened, countStreams} = await setup(t)
  const button = name => page.getByRole('button',{name,exact:true})
  const metric = page.locator('[data-widget=metrics]')
  const title = page.getByLabel('标题',{exact:true})
  const names = racks.map((rack,i)=>rack.name+' · '+(i?'B':'A'))
  const choose = async (label,value) => {
    await page.getByRole('combobox',{name:label,exact:true}).click()
    await page.getByRole('option',{name:value,exact:true}).click()
  }
  async function rename(name) {
    await title.fill(name)
    await title.press('Tab')
    await metric.filter({hasText:name}).waitFor()
  }
  async function save() {
    const response = page.waitForResponse(r => r.url().startsWith(manage+'works') && ['PUT','POST'].includes(r.request().method()))
    await button('保存').click()
    const result = await response
    assert.equal(result.status(),200)
    await page.locator('.save-state').filter({hasText:'已保存'}).waitFor()
    return result.json()
  }
  await button('作品门户').click()
  await button('在当前场景新建作品').click()
  await page.locator('.work-host .load-complete').waitFor({state:'attached'})
  await metric.filter({hasText:'25.1'}).waitFor()
  await rename('A 区机柜温度')
  await choose('单击联动配方','选择并打开详情')
  const first = await save()
  const path = 'works/'+first.id
  const read = async () => (await api.get(manage+path)).json()
  const put = (id,document) => api.put(manage+'works/'+id,{headers,data:{revision:document.revision,document}})
  const publish = async number => {
    await button('发布').click()
    const dialog = page.getByRole('dialog').filter({hasText:'发布作品'})
    for (const name of names.slice(0,number)) await dialog.getByRole('checkbox',{name,exact:true}).check()
    if (number === 2) await dialog.getByRole('checkbox',{name:racks[0].name+' · 回风温度',exact:true}).check()
    const pending = page.waitForResponse(r=>r.url()===manage+path+'/releases' && r.request().method()==='POST')
    await button('确认发布').click()
    const release = await (await pending).json()
    assert.equal(release.number,number,release.error)
    await dialog.getByText('R'+number+' 已发布',{exact:false}).waitFor()
    await shot(page,'publish-R'+number)
    const url = await dialog.getByRole('link').getAttribute('href')
    await button('关闭').click()
    const reader = await newPage()
    reader.setDefaultTimeout(20000)
    await reader.setViewportSize({width:1920,height:1080})
    await reader.goto(url)
    await reader.locator('.work-host .load-complete').waitFor({state:'attached'})
    const card = reader.locator('[data-widget=metrics]')
    await card.filter({hasText:'24.1'}).waitFor()
    assert.equal(await card.locator('button').count(),number)
    assert.equal(new URL(reader.url()).hash,'')
    assert.equal(await reader.locator('.work-header').count(),0)
    const prefix = base+'/api/work-releases/'+release.id+'/'
    const manifest = async () => (await reader.request.get(prefix+'manifest')).json()
    assert.deepEqual(await manifest(),release.document)
    await shot(reader,'reader-R'+number)
    return {reader,card,release,prefix,manifest}
  }
  const one = await publish(1)
  assert.doesNotMatch(await one.reader.locator('body').innerText(),/回风温度|25\.1/)
  await countStreams(2)
  const invalid = [
    [doc => doc.page.widgets.pop(), /目标组件不存在/],
    [doc => {
      delete doc.page.widgets[1].input
      doc.page.widgets[1].deviceRefs = ['missing']
    }, /未获授权/],
    [doc => doc.page.script = 'unknown', /未知字段/],
  ]
  const db = new DatabaseSync(join(dir,'workspace.sqlite'))
  const write = db.prepare('UPDATE works SET document=? WHERE id=?')
  try {
    for (const [alter,reason] of invalid) {
      const doc = structuredClone(first.document)
      alter(doc)
      await page.getByLabel('作品 JSON').setInputFiles({name:'config.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))})
      await page.getByRole('alert').filter({hasText:reason}).waitFor()
      assert.equal((await put(first.id,doc)).status(),400)
      // Exercise publish-time validation independently of the save gate.
      write.run(JSON.stringify(doc),first.id)
      const device = scene.bindings[0].deviceInstanceId
      const response = await post(path+'/releases',{revision:0,audience:{
        scenes:{[scene.sceneId]:'space'},devices:{[device]:'a'},fields:{[device]:['value']},
      }})
      assert.equal(response.status(),400)
      assert.match((await response.json()).error,reason)
      write.run(JSON.stringify(first.document),first.id)
      assert.deepEqual(await one.manifest(),one.release.document)
    }
    assert.equal(db.prepare('SELECT count(*) n FROM work_releases').get().n,1)
  } finally { db.close() }
  await button('详情弹窗').click()
  await button('移除组件').click()
  await page.getByRole('alert').filter({hasText:/组件 room .*目标组件不存在/}).waitFor()
  assert.equal(await page.locator('.work-heading code').innerText(),'room')
  t.diagnostic('A07 invalid imports, deletion, save and publish rejected. R1 still available.')
  await button('中间 3D + 底栏').click()
  await button('应用模板').click()
  await page.locator('.work-ruler').filter({hasText:/底栏/}).waitFor()
  await metric.locator('.work-caption').click()
  await rename('双区机柜温度')
  await choose('数据范围','指定集合')
  for (const name of names) await page.locator('.work-properties').getByRole('checkbox',{name,exact:true}).check()
  await button('应用集合').click()
  const before = await save()
  const list = page.locator('[data-widget=list]')
  const frame = await list.boundingBox()
  await button('挂起异常监测').click()
  await button('确认挂起').click()
  await list.waitFor({state:'detached'})
  assert.match(await metric.innerText(),/24\.1/)
  await button('启用异常监测').click()
  await button('确认启用').click()
  await list.waitFor()
  assert.deepEqual(await list.boundingBox(),frame)
  const second = await save()
  assert.deepEqual(second.document.page.widgets,before.document.page.widgets)
  assert.deepEqual(second.document.page.rules,before.document.page.rules)
  await shot(page,'editor')
  t.diagnostic('A06 attention suspended and restored, all frames, IDs, bindings and rules equal.')
  for (let i=0;i<5;i++) {
    await button('预览').click()
    await page.locator('.trying').waitFor()
    await countStreams(2)
    if (!i) {
      await metric.locator('button').nth(1).click()
      await page.locator('.work-popup').filter({hasText:'25.1'}).waitFor()
      await shot(page,'preview')
    }
    await button('退出预览').click()
    await page.locator('.work-properties').waitFor()
  }
  assert.equal(opened.filter(path=>path.includes('/previews/')).length,1)
  const two = await publish(2)
  assert.match(await two.reader.locator('body').innerText(),/回风温度/)
  assert.match(await two.card.innerText(),/25\.1/)
  await countStreams(3)
  await button('发布记录').click()
  await button('恢复 R1').waitFor()
  await shot(page,'history')
  await button('恢复 R1').click()
  await button('生成新草稿').click()
  await metric.filter({hasText:'A 区机柜温度'}).waitFor()
  const restored = await read()
  assert.deepEqual(restored.document,{...first.document,revision:second.document.revision+1})
  assert.equal((await (await api.get(manage+path+'/releases')).json()).length,2)
  assert.equal((await post(path+'/releases/'+one.release.id+'/restore',{revision:0})).status(),409)
  assert.deepEqual(await read(),restored)
  const update = await fetch(upstream.url+'/__test__/devices/A',{method:'PUT',body:JSON.stringify({temperature:27.6})})
  assert.equal(update.status,200)
  for (const view of [one,two]) {
    await view.card.filter({hasText:'27.6'}).waitFor()
    assert.deepEqual(await view.manifest(),view.release.document)
  }
  t.diagnostic('B05 restore r0 as r'+restored.document.revision+', both frozen manifests receive 24.1 → 27.6.')
  const [session] = await one.reader.context().cookies(one.prefix+'manifest')
  const resources = await (await one.reader.request.get(one.prefix+'scene')).json()
  assert.equal(resources.scenes[0].nodes.length,1)
  const telemetry = await (await one.reader.request.get(one.prefix+'telemetry')).json()
  assert.deepEqual(Object.keys(telemetry),['device-1'])
  assert.deepEqual(telemetry['device-1'].fields,[])
  const projected = JSON.stringify([one.release.document,resources,telemetry])
  for (const secret of [one.release.token,upstream.url,scene.sceneId,...scene.bindings.map(b=>b.deviceInstanceId),'回风温度','externalDeviceId','sourceVersion'])
    assert.equal(projected.includes(secret),false)
  const deny = async (url,method='GET') => {
    const r = await fetch(url,{method,headers:{...headers,cookie:session.name+'='+session.value},signal:AbortSignal.timeout(4000)})
    assert.equal(r.status,403,url)
    await r.body.cancel()
  }
  for (const endpoint of ['manifest','scene','models/asset-1','telemetry','stream']) await deny(two.prefix+endpoint)
  await deny(one.prefix+'models/asset-99')
  await deny(one.prefix+'offline','POST')
  await deny(two.prefix+'offline','POST')
  for (const endpoint of ['manifest','models/'+racks[0].assetVersionId,'telemetry']) await deny(base+'/api/releases/'+legacy.id+'/'+endpoint)
  for (const endpoint of ['workspace','assets/'+racks[0].assetVersionId,path,path+'/releases','projects/'+scene.sceneId]) await deny(manage+endpoint)
  await deny(manage+'releases/'+legacy.id+'/offline','POST')
  t.diagnostic('B04 17 denied paths with R1 identity. R1 contains only 1 device, 1 field, 1 model.')
  await one.reader.context().close()
  await two.reader.context().close()
  await countStreams(1)
  await button('场景').click()
  await countStreams(0)
  assert.equal(opened.length,3)
  t.diagnostic('B06 five preview cycles + two independent readers. Active streams 1 → 2 → 3 → 1 → 0.')
  await button('作品门户').click()
  await page.getByRole('dialog',{name:'作品门户'}).getByRole('button').filter({hasText:first.id.slice(0,8)}).click()
  await metric.filter({hasText:'27.6'}).waitFor()
  const copied = page.waitForResponse(r=>r.url()===manage+path+'/copies')
  await button('复制作品').click()
  const copy = await (await copied).json()
  assert.notEqual(copy.id,first.id)
  assert.deepEqual(copy.document,first.document)
  assert.deepEqual(await (await api.get(manage+'works/'+copy.id+'/releases')).json(),[])
  assert.equal((await post('works/'+copy.id+'/releases/'+one.release.id+'/restore',{revision:0})).status(),404)
  const edits = ['server-one','server-two'].map(name=>{
    const doc = structuredClone(copy.document)
    doc.page.widgets[1].title = name
    doc.page.widgets[1].frame.x += name==='server-one' ? 8 : 16
    return doc
  })
  const results = await Promise.all(edits.map(doc=>put(copy.id,doc)))
  assert.deepEqual(results.map(r=>r.status()).sort(),[200,409])
  const winner = edits.find((_,i)=>results[i].status()===200)
  const copyRead = async () => (await (await api.get(manage+'works/'+copy.id)).json()).document
  assert.deepEqual(await copyRead(),{...winner,revision:1})
  await rename('本地待保存')
  await button('保存').click()
  await page.getByText(/版本冲突 · 本地/).waitFor()
  await button('比较服务器版本').click()
  const comparison = page.getByRole('dialog',{name:'比较草稿'})
  assert.match(await comparison.innerText(),/本地待保存/)
  assert.ok((await comparison.innerText()).includes(winner.page.widgets[1].title))
  await button('返回').click()
  await button('另存为新作品').click()
  await page.locator('.save-state').filter({hasText:'已保存 · r0'}).waitFor()
  assert.deepEqual(await copyRead(),{...winner,revision:1})
  assert.deepEqual(await read(),restored)
  t.diagnostic('B03 copied r0 without history, cross-work restore refused. Original unchanged.')
  await rename('离线待重试')
  await page.context().setOffline(true)
  await button('保存').click()
  await page.getByText(/离线草稿 · 本地/).waitFor()
  await page.context().setOffline(false)
  await page.reload()
  await button('作品编排').click()
  await page.getByText(/已恢复本地草稿/).waitFor()
  await button('重试保存').click()
  await page.locator('.save-state').filter({hasText:'已保存 · r1'}).waitFor()
  await metric.filter({hasText:'离线待重试'}).waitFor()
  await page.context().close()
  await countStreams(0)
  t.diagnostic('B02 concurrent saves 200/409, whole winner, compare and save-as. Offline reload and retry r1.')
})
