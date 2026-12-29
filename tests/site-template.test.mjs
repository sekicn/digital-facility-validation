import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { assertNoSiteBytes, siteFixture } from './site-template-fixture.mjs'
import { parseSiteTemplate, siteTemplateContent } from '../packages/project-contract/site-template.ts'
import { newWork } from '../apps/studio/work-layout.ts'

test('G3-4: source export has zero private canary bytes and only standard slots', async t => {
  const source = await siteFixture(t, true)
  const response = await source.request('GET', 'works/' + source.work.id + '/site-template')
  assert.equal(response.statusCode, 200, response.body)
  const bytes = Buffer.from(response.rawPayload)
  assertNoSiteBytes(bytes, source.canaries)
  const file = parseSiteTemplate(response.json())
  assert.equal(file.kind, 'studio-site-template')
  assert.equal(file.version, 1)
  assert.equal(file.layout.page.widgets.find(item => item.type === 'metric@1').deviceRef, 'slot-1')
  assert.equal(file.layout.page.terminalLoop.stations.length, 2)
  assert.deepEqual(file.bookmarks.map(item => item.name), ['镜头 1', '镜头 2'])
  assert.equal(createHash('sha256').update(siteTemplateContent(file)).digest('hex'), file.checksum)
  assert.equal((await source.request('GET', 'works/' + source.work.id + '/releases')).statusCode, 200)
})

test('G3-4: reject tampering, missing fields, paths, oversize and unauthorized bindings atomically', async t => {
  const source = await siteFixture(t, true)
  const target = await siteFixture(t, false)
  const exported = await source.data('GET', 'works/' + source.work.id + '/site-template')
  const mapping = { 'slot-1': { deviceRef: target.device, fields: target.fields } }
  const input = { scene: target.scene.sceneId, template: exported, mapping, confirmed: true }
  const works = await target.data('GET', 'works')
  const reject = async (body, status, message) => {
    const response = await target.request('POST', 'work-templates/import', body)
    assert.equal(response.statusCode, status, response.body)
    assert.match(response.json().error, message)
    assert.deepEqual(await target.data('GET', 'works'), works)
  }
  const changed = edit => {
    const copy = structuredClone(input)
    edit(copy)
    return copy
  }
  await reject(changed(body => { body.template.layout.page.widgets[0].sceneRef = '../../SENTINEL-private-endpoint' }), 400, /非法|校验|引用/)
  await reject(changed(body => { delete body.template.slots }), 400, /字段|槽位/)
  await reject(changed(body => { body.template.bookmarks[0].eye[0] = 999 }), 400, /校验/)
  await reject(changed(body => { body.template.kind = 'offline-scene' }), 400, /类型/)
  await reject(changed(body => { body.mapping['slot-1'].deviceRef = source.device }), 400, /未获授权|目标场景|设备/)
  await reject(changed(body => { body.mapping['slot-1'].fields[1] = 'field-11' }), 400, /指标/)
  await reject(changed(body => { body.mapping['slot-1'].fields.pop() }), 400, /指标/)
  await reject(changed(body => { body.template.layout.page.widgets[0].title = 'SENTINEL-private-title' }), 400, /私有|布局/)
  await reject(changed(body => { body.template.slots[0].metrics = 14 }), 400, /指标/)
  await reject(changed(body => { body.template.checksum = '0'.repeat(64) }), 400, /校验/)
  const huge = changed(body => { body.template.bookmarks[0].name = 'X'.repeat(70000) })
  await reject(huge, 413, /64 KiB/)
  await reject(changed(body => { body.confirmed = false }), 400, /确认/)
})

test('G3-4: device sets and suspended references preserve slot order across independent scenes', async t => {
  const source = await siteFixture(t)
  const target = await siteFixture(t)
  const document = newWork(source.scene.sceneId)
  const sourceIds = source.scene.bindings.map(binding => binding.deviceInstanceId)
  const metric = document.page.widgets[1]
  delete metric.input
  metric.deviceRefs = [sourceIds[1], sourceIds[0]]
  document.page.suspended = ['metrics']
  const work = await source.data('POST', 'works', { document })
  const template = await source.data('GET', 'works/' + work.id + '/site-template')
  assertNoSiteBytes(Buffer.from(JSON.stringify(template)), sourceIds)
  assert.deepEqual(template.layout.page.widgets[1].deviceRefs, ['slot-2', 'slot-1'])
  assert.deepEqual(template.slots.map(slot => slot.metrics), [3, 1])
  const [first, second] = target.scene.bindings.map(binding => binding.deviceInstanceId)
  const input = {
    confirmed: true, scene: target.scene.sceneId, template,
    mapping: { 'slot-1': { deviceRef: first, fields: ['value', 'field-1', 'field-0'] } },
  }
  const submit = () => target.request('POST', 'work-templates/import', input)
  assert.equal((await submit()).statusCode, 400)
  input.mapping['slot-2'] = { deviceRef: first, fields: ['value'] }
  assert.equal((await submit()).statusCode, 400)
  assert.deepEqual(await target.data('GET', 'works'), [])
  input.mapping['slot-2'].deviceRef = second
  const result = await submit()
  assert.equal(result.statusCode, 200, result.body)
  const imported = result.json().document
  assert.deepEqual(imported.page.widgets[1].deviceRefs, [second, first])
  assert.deepEqual(imported.page.suspended, ['metrics'])
  assert.deepEqual(imported.siteTemplate.bindings, Object.values(input.mapping))
})

test('G3-4: import creates independent work, saves and publishes target readings with immutable R1', async t => {
  const source = await siteFixture(t, true)
  const target = await siteFixture(t, false)
  const original = await source.snapshot(source.release)
  const file = await source.data('GET', 'works/' + source.work.id + '/site-template')
  const template = await target.data('POST', 'work-templates/import', {
    scene: target.scene.sceneId, template: file,
    mapping: { 'slot-1': { deviceRef: target.device, fields: target.fields } },
    confirmed: true,
  })
  assert.notEqual(template.id, source.work.id)
  assert.equal(template.document.page.widgets.find(item => item.type === 'metric@1').deviceRef, target.device)
  assert.equal(template.document.siteTemplate.bookmarks.length, 2)
  const preview = await target.data('POST', 'works/' + template.id + '/previews', { revision: 0 })
  assert.deepEqual(preview.document.terminalLoop.map(station => station?.name), ['镜头 1', '镜头 2'])
  const updated = await target.data('PUT', 'works/' + template.id, { revision: 0, document: template.document })
  assert.equal(updated.document.revision, 1)
  const release = await target.data('POST', 'works/' + template.id + '/releases', {
    revision: 1, audience: target.audience,
  })
  assert.equal(release.number, 1)
  const published = await target.snapshot(release)
  assert.deepEqual(published[0], release.document)
  assertNoSiteBytes(Buffer.from(JSON.stringify(published)), source.canaries)
  assert.deepEqual(Object.values(published[1].cards).map(card => card.fields.map(field => field.label)), [['乙站回风']])
  assert.deepEqual(await target.data('GET', 'works/' + template.id + '/site-template'), file)
  assert.deepEqual(release.document.terminalLoop.map(station => station?.name), ['镜头 1', '镜头 2'])
  assertNoSiteBytes(Buffer.from(JSON.stringify(release.document)), source.canaries)
  assert.equal((await target.request('POST', 'works/' + template.id + '/releases', {
    revision: 1, audience: { ...target.audience, fields: { [target.device]: ['value'] } },
  })).statusCode, 400)
  const next = structuredClone(updated.document)
  next.page.widgets.find(item => item.type === 'metric@1').frame.x += 8
  const saved = await target.data('PUT', 'works/' + template.id, { revision: 1, document: next })
  assert.equal(saved.document.revision, 2)
  const history = await target.data('GET', 'works/' + template.id + '/releases')
  assert.equal(history.length, 1)
  assert.equal((await target.request('GET', 'works/' + source.work.id + '/site-template')).statusCode, 404)
  assert.deepEqual(await target.snapshot(release), published)
  assert.deepEqual(await source.snapshot(source.release), original)
  assert.deepEqual(await source.data('GET', 'works/' + source.work.id), source.work)
})
