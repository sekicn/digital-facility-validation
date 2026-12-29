import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { browserTest } from './browser.mjs'
import { siteFixture } from './site-template-fixture.mjs'

const evidence = process.env.WORK_MULTIPAGE_EVIDENCE
async function shot(page, name) {
  if (!evidence) return
  await mkdir(evidence, { recursive:true })
  await page.screenshot({ path:join(evidence, name + '.png') })
}
const button = (page, name) => page.getByRole('button', { name, exact:true })
const loaded = async page => {
  await page.locator('.work-host .load-complete').waitFor({state:'attached'})
  await page.locator('.work-host').filter({hasText:'27.6'}).waitFor()
}
async function switchTo(page, name) {
  const tab = button(page.locator('.work-pages'), name)
  await tab.click()
  assert.equal(await tab.getAttribute('aria-pressed'), 'true')
}
async function fill(input, value) {
  await input.fill(value)
  await input.press('Tab')
}
async function choose(page, label, value) {
  await page.getByRole('combobox', { name:label, exact:true }).click()
  await page.getByRole('option', { name:value, exact:true }).click()
}

test('G3-5 Chrome: shared scene, page history, selective releases, mobile and revocation', async t => {
  const newPage = await browserTest(t)
  const streams = new Set()
  let opened = 0
  let settings
  const site = await siteFixture(t, false, { configure(app, env) {
    settings = env
    app.addHook('onRequest', async (req, res) => {
      if (!req.url.startsWith('/api/work-releases/') || !req.url.endsWith('/stream')) return
      streams.add(res.raw)
      opened++
      res.raw.once('close', () => streams.delete(res.raw))
    })
  } })
  const { base, scene, data, headers } = site
  const rack = scene.nodes[4]
  scene.cameraBookmarks = [{id:randomUUID(),name:'值班视角',eye:[3.8,8.5,13.7],target:[0,1.25,0]}]
  await data('PUT','draft',scene,{'If-Match':'"' + scene.revision + '"'})
  const page = await newPage()
  await page.setViewportSize({ width:1920, height:1080 })
  const login = await page.request.post(base + '/api/login', { headers, data:{key:site.owner} })
  assert.equal(login.status(), 200)
  await page.addInitScript(({id,node}) => {
    localStorage.setItem('studio:last',id)
    localStorage.setItem('studio:selected:' + id,node)
  },{id:scene.sceneId,node:rack.id})
  await page.goto(base)
  const click = name => button(page,name).click()
  const rename = name => fill(page.getByLabel('页面名称'), name)
  async function compose() {
    const response = page.waitForResponse(r => r.url().includes('/previews/') && r.url().endsWith('/manifest'))
    await click('作品编排')
    await loaded(page)
    return (await response).json()
  }
  async function save() {
    const response = page.waitForResponse(r => r.url().includes('/manage/works') && ['POST','PUT'].includes(r.request().method()))
    await click('保存')
    const work = await (await response).json()
    assert.ok(work.id, work.error)
    await page.locator('.save-state').filter({hasText:'已保存'}).waitFor()
    return work
  }
  async function move(x) {
    await click('场景')
    const warning = page.getByRole('dialog',{name:'编辑共享场景？'})
    assert.match(await warning.innerText(), /汇报页.*值班页/)
    if (x === 0) await shot(page,'02-shared-warning')
    await click('返回场景')
    const input = page.getByLabel('位置 · mX',{exact:true})
    assert.equal(await page.getByLabel('实例名称',{exact:true}).inputValue(),rack.name)
    await fill(input,String(x))
    await click('保存')
    await page.getByText(/已保存 · r/).waitFor()
    const view = await compose()
    assert.equal(view.nodes.find(n => n.id === rack.id).position[0],x)
  }
  await compose()
  await rename('汇报页')
  await choose(page,'单击联动配方','选择并打开详情')
  await click('新建页')
  await rename('值班页')
  await choose(page,'初始镜头','值班视角')
  await click('左右双栏')
  await click('应用模板')
  await click('复制页')
  await rename('内部预案')
  await click('删除页面')
  await button(page.getByRole('dialog'),'删除页面').click()
  await click('撤销')
  await button(page,'内部预案').waitFor()
  await click('重做')
  assert.equal(await button(page,'内部预案').count(),0)
  await click('撤销')
  await switchTo(page,'汇报页')
  await click('撤销')
  assert.equal(await page.getByLabel('页面名称').inputValue(),'内部预案')
  await click('重做')
  const original = await save()
  const [duty,hidden] = original.document.additionalPages
  assert.equal(duty.template.id,'columns')
  assert.equal(original.document.page.template.id,'overlay')
  assert.ok(hidden.widgets.every(w => !duty.widgets.some(item => item.id === w.id)))
  assert.equal(original.document.currentPage,undefined)
  await shot(page,'01-saved')
  await page.reload()
  await compose()
  await switchTo(page,'内部预案')
  await rename('内部预案·未发布')
  page.once('dialog',dialog => dialog.accept())
  await page.reload()
  await compose()
  await page.getByText(/已恢复本地草稿/).waitFor()
  await button(page,'内部预案·未发布').waitFor()
  const recovered = await save()
  const copied = page.waitForResponse(r => r.url().endsWith('/copies'))
  await click('复制作品')
  const copy = await (await copied).json()
  assert.notEqual(copy.id,original.id)
  assert.deepEqual(copy.document,{...recovered.document, revision:0})
  const path = 'works/' + copy.id
  await move(0)
  const canvas = await page.locator('.work-host canvas').elementHandle()
  for (const [name,shotName] of [['汇报页','03-draft-report'],['值班页','04-draft-duty']]) {
    await switchTo(page,name)
    assert.ok(await canvas.evaluate(el => el.isConnected))
    await page.locator('.model-tag').filter({hasText:rack.name}).waitFor()
    await shot(page,shotName)
  }
  await click('预览')
  await switchTo(page,'汇报页')
  await page.locator('[data-widget=metrics] button').first().click()
  await page.locator('.work-popup').waitFor()
  await switchTo(page,'值班页')
  assert.equal(await page.locator('.work-popup').count(),0)
  assert.equal(await page.locator('.work-host').getAttribute('data-selected'),'')
  await shot(page,'05-preview-duty')
  await click('退出预览')
  await click('导出脱敏作品包')
  await page.getByRole('alert').filter({hasText:'多页面'}).waitFor()

  async function publish(number) {
    await click('发布')
    const dialog = page.getByRole('dialog').filter({hasText:'发布作品'})
    await dialog.getByRole('checkbox',{name:'值班页'}).check()
    if (number === 1) await choose(page,'发布入口','值班页')
    await dialog.getByRole('checkbox',{name:/乙站机柜 · 乙站机柜/}).check()
    if (number === 1) await shot(page,'06-release-scope')
    const response = page.waitForResponse(r => r.url().endsWith(path+'/releases') && r.request().method()==='POST')
    await click('确认发布')
    const release = await (await response).json()
    assert.equal(release.number, number, release.error)
    const url = await dialog.getByRole('link').getAttribute('href')
    await button(dialog,'关闭').click()
    return { ...release,url }
  }
  const one = await publish(1)
  const frozen = await site.snapshot(one)
  assert.equal(frozen[0].page.name,'值班页')
  assert.equal(frozen[1].scenes.length,1)
  assert.equal(frozen[1].scenes[0].nodes[0].position[0],0)
  assert.equal(frozen[1].scenes[0].nodes.length,1)
  assert.ok(!JSON.stringify(frozen).includes(hidden.id))
  assert.doesNotMatch(JSON.stringify(frozen),/内部预案|乙站备用机柜|乙站回风/)
  await move(0.5)
  await switchTo(page,'汇报页')
  await rename('汇报页 R2')
  const secondDraft = await save()
  const two = await publish(2)
  const updated = await site.snapshot(two)
  assert.equal(updated[0].page.name,'汇报页 R2')
  assert.equal(updated[1].scenes[0].nodes[0].position[0],0.5)
  assert.deepEqual(await site.snapshot(one),frozen)
  await click('发布记录')
  await page.getByText('受管终端和离线包仅展示入口页「值班页」').waitFor()
  await click('恢复 R1')
  const restored = page.waitForResponse(r => r.url().endsWith('/restore'))
  await click('生成新草稿')
  const result = await (await restored).json()
  assert.deepEqual(result.document,{...copy.document, revision:secondDraft.document.revision+1})
  assert.deepEqual(await data('GET',path),result)
  await button(page,'汇报页').waitFor()
  await shot(page,'07-restored-R1')
  settings.WORK_MULTIPAGE = '0'
  await page.reload()
  await compose()
  assert.equal(await button(page,'新建页').count(),0)
  assert.equal(await button(page,'复制页').count(),0)
  await switchTo(page,'值班页')
  assert.equal(await page.locator('.work-pages button').count(),3)
  await shot(page,'07b-creation-disabled')
  await page.close()
  t.diagnostic('Rack X ' + rack.position[0] + ' → 0 (R1) → 0.5 (R2), R1 manifest and scene unchanged, restored r' + result.document.revision)

  const reader = await newPage()
  await reader.setViewportSize({width:1920,height:1080})
  await reader.goto(two.url)
  await loaded(reader)
  await shot(reader,'08-R2')
  await reader.goto(one.url)
  await loaded(reader)
  assert.equal(await reader.locator('.work-pages button').count(),2)
  assert.equal(await reader.locator('.work-host').getAttribute('data-page'),duty.id)
  const url = base+'/api/work-releases/'+one.id+'/manifest?page='+hidden.id
  assert.equal((await reader.request.get(url)).status(),404)
  assert.doesNotMatch(await reader.locator('body').innerText(),/内部预案|汇报页 R2|乙站备用机柜/)
  await shot(reader,'09-R1-duty')
  const live = await reader.locator('.work-host canvas').elementHandle()
  const stream = [...streams][0]
  const openCount = opened
  async function check() {
    assert.equal(await reader.locator('canvas').count(),1)
    assert.ok(await live.evaluate(el => el.isConnected))
    assert.equal(streams.size,1)
    assert.ok(streams.has(stream))
    assert.equal(opened,openCount)
  }
  for (let i=0;i<12;i++) {
    await switchTo(reader,i%2 ? '值班页' : '汇报页')
    if (!i) {
      await reader.locator('[data-widget=metrics] button').click()
      await reader.locator('.work-popup').waitFor()
      await shot(reader,'10-R1-report')
    }
    if (i===1) {
      assert.equal(await reader.locator('.work-popup').count(),0)
      assert.equal(await reader.locator('.work-host').getAttribute('data-selected'),'')
    }
    await check()
  }
  await reader.setViewportSize({width:390,height:844})
  await reader.locator('.terminal-devices button').click()
  await shot(reader,'11-mobile-duty')
  await switchTo(reader,'汇报页')
  assert.equal(await reader.locator('.terminal-devices button').getAttribute('aria-expanded'),'false')
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth<=390))
  await check()
  await shot(reader,'12-mobile-report')
  const start = Date.now()
  await data('DELETE','work-releases/'+one.id)
  await reader.getByText(/访问已失效/).waitFor({timeout:3000})
  const elapsed = Date.now()-start
  assert.equal(await reader.locator('canvas,.work-pages,.work-host').count(),0)
  assert.doesNotMatch(await reader.locator('body').innerText(),/27\.6|乙站机柜|值班页|汇报页/)
  assert.equal(streams.size,0)
  await shot(reader,'13-revoked')
  t.diagnostic('12 desktop switches + 390px switch: same canvas, same SSE, revoke → clear ' + elapsed + ' ms, streams=0')
  await reader.close()
})
