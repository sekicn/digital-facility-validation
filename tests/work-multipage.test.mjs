import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { unzipSync } from 'fflate'
import { parseProjectDocument, checkProjectResources, compileProject, projectPages } from '../packages/project-contract/index.ts'
import { newWork, copyPage } from '../apps/studio/work-layout.ts'
import { siteFixture } from './site-template-fixture.mjs'

function multi(scene = 'room') {
  const work = newWork(scene)
  work.page.name = '汇报页'
  work.additionalPages = [copyPage(work.page, 'duty', '值班页'), copyPage(work.page, 'hidden', '内部预案')]
  return work
}

test('G3-5 single page wire compatibility and page-local widget and action remapping', () => {
  const doc = newWork('room')
  const bytes = JSON.stringify(doc)
  // Bytes from the G3-4 compiler at 013ca31429, including property order.
  const compiled = JSON.stringify(compileProject(doc, { scenes: { room:'view' }, devices:{} }))
  assert.equal(createHash('sha256').update(compiled).digest('hex'), '8891f30920d5911f22c2d5643f275cfcd407a60cd63df10faa68457a879cdeeb')
  assert.equal(JSON.stringify(parseProjectDocument(doc)), bytes)
  const work = multi()
  const copy = work.additionalPages[0]
  assert.ok(copy.widgets.every(widget => !work.page.widgets.some(item => item.id === widget.id)))
  assert.equal(copy.rules[1].on, copy.widgets[0].id + '.doubleTap')
  assert.equal(copy.rules[1].do[0].target, copy.widgets[4].id)
  assert.equal(copy.rules[0].do[0].target, 'session')
  copy.widgets[0].frame.x = 1
  assert.equal(work.page.widgets[0].frame.x, 0)
  const four = multi()
  four.additionalPages.push({ ...four.page, id:'four' })
  assert.equal(projectPages(parseProjectDocument(four)).length, 4)
})

test('G3-5 refuses invalid page count, scene, cross-page rules and devices even in suspended modules', () => {
  for (const mutate of [
    doc => { doc.additionalPages = [] },
    doc => doc.additionalPages.push({ ...doc.page, id:'p4' }, { ...doc.page, id:'p5' }),
    doc => { doc.currentPage = 'hidden' },
    (_, page) => { page.id = 'overview' },
    (_, page) => { page.name = ' ' },
    (_, page) => { page.initialBookmarkId = 'camera' },
    (_, page) => { page.widgets[0].sceneRef = 'other' },
    (_, page) => { delete page.widgets[0].sceneRef },
    (_, page) => page.widgets.push({ ...page.widgets[0], id:'other' }),
    (_, page) => { page.widgets[1].id = page.widgets[0].id },
    (_, page) => { page.rules[0].on = 'room.tap' },
    (_, page) => { page.rules[1].do[0].target = 'pop' },
    (_, page) => { page.widgets.shift(); page.rules = [] },
  ]) {
    const work = multi()
    mutate(work, work.additionalPages[1])
    assert.throws(() => parseProjectDocument(work), undefined, String(mutate))
  }
  const work = multi()
  const duty = work.additionalPages[0]
  duty.suspended = ['metrics']
  delete duty.widgets[1].input
  duty.widgets[1].deviceRefs = ['denied']
  assert.throws(() => checkProjectResources(work, { scenes:{room:'view'}, devices:{} }), /未获授权/)
})

test('G3-5 one scene, explicit publishing scope, private draft, entry-only offline and terminal projections', async t => {
  const site = await siteFixture(t, true, { env:{ WORK_MULTIPAGE:'0' } })
  const { data, request, scene, audience, headers, base } = site
  const work = multi(scene.sceneId)
  const [duty, hidden] = work.additionalPages
  duty.initialBookmarkId = randomUUID()
  assert.equal((await request('POST', 'works', { document:work })).statusCode, 400)
  duty.initialBookmarkId = scene.cameraBookmarks[0].id
  duty.terminalLoop = site.work.document.page.terminalLoop
  delete hidden.widgets[1].input
  hidden.widgets[1].deviceRefs = ['denied']
  assert.equal((await request('POST', 'works', { document:work })).statusCode, 400)
  hidden.widgets[1].deviceRefs = [site.device]
  hidden.widgets[1].title = 'SENTINEL-hidden-widget'
  const saved = await data('POST', 'works', { document:work })
  const path = 'works/' + saved.id
  assert.deepEqual((await data('GET', path)).document, work)
  const workspace = await data('GET', 'workspace?scene=' + scene.sceneId)
  assert.equal(workspace.multipage, false)
  assert.deepEqual(workspace.sharedPages, ['汇报页', '值班页', '内部预案'])
  const preview = await data('POST', path + '/previews', { revision:0 })
  assert.equal(preview.document.additionalPages.length, 2)
  const rejected = await request('GET', path + '/site-template')
  assert.equal(rejected.statusCode, 400)
  assert.match(rejected.body, /多页面/)
  const body = { revision:0, audience:{ ...audience, offline:true }, entryPageId:'duty' }
  for (const pageIds of [undefined, [], ['overview'], ['duty','bad'], ['duty','duty']])
    assert.equal((await request('POST', path + '/releases', { ...body, pageIds })).statusCode, 400)
  const release = await data('POST', path + '/releases', { ...body, pageIds:['overview', 'duty'] })
  assert.equal(release.number, 1)
  assert.equal((await data('GET', path + '/releases'))[0].entry, '值班页')
  const onlyDuty = await data('POST', path + '/releases', { ...body, pageIds:['duty'] })
  assert.equal(onlyDuty.document.page.id, 'duty')
  assert.equal(onlyDuty.document.additionalPages, undefined)
  assert.doesNotMatch(JSON.stringify(onlyDuty.document), /汇报页|内部预案|SENTINEL-hidden-widget/)
  const [manifest, view] = await site.snapshot(release)
  assert.doesNotMatch(JSON.stringify(manifest), /hidden|内部预案|SENTINEL-hidden-widget/)
  assert.ok(!JSON.stringify(manifest).includes(duty.initialBookmarkId))
  assert.equal(view.scenes.length, 1)
  assert.equal(manifest.page.id, 'duty')
  assert.deepEqual(manifest.page.initialCamera.eye, scene.cameraBookmarks[0].eye)
  assert.equal(manifest.terminalLoop.length, 2)
  assert.equal(manifest.additionalPages[0].id, 'overview')
  const api = async (url, method, payload, cookie) => {
    const res = await fetch(base + '/api/' + url, {
      method, headers: { ...headers, 'content-type':'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(payload),
    })
    assert.equal(res.status, 200, url)
    return res
  }
  const cookie = response => response.headers.get('set-cookie').split(';')[0]
  const prefix = 'work-releases/' + release.id
  const session = await api(prefix + '/session', 'POST', {token:release.token})
  const offline = await api(prefix + '/offline', 'POST', {}, cookie(session))
  const archive = unzipSync(new Uint8Array(await offline.arrayBuffer()))
  const entry = JSON.parse(Buffer.from(archive['release/manifest.json']).toString())
  assert.match(entry.notice, /仅包含发布入口页/)
  assert.equal(entry.project.page.id, 'duty')
  assert.equal(entry.project.additionalPages, undefined)
  const terminal = await data('POST','terminals',{ label:'入口验证', release:release.id, authorizedUntil:Date.now()+60000 })
  const terminalPath = 'terminals/' + terminal.id
  const registration = await api(terminalPath + '/pair','POST',{code:terminal.code})
  const lease = await api(terminalPath + '/session','POST',{},cookie(registration))
  assert.deepEqual(await (await api(terminalPath + '/manifest','GET',undefined,cookie(lease))).json(), entry.project)
  assert.deepEqual((await data('POST',path + '/releases/' + release.id + '/restore',{revision:0})).document,{...work,revision:1})
})
