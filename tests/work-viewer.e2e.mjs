import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { browserTest } from './browser.mjs'

process.env.CHROME_BIN ||= '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const evidenceDir = process.env.WORK_EVIDENCE_DIR || 'evidence/g2-t07a'
mkdirSync(evidenceDir, { recursive: true })
const shot = (page, name) => page.screenshot({ path: join(evidenceDir, name + '.png') })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const projectDoc = (sceneId, deviceId) => ({
  projectSchema: 1,
  modules: ['space', 'metrics', 'attention', 'details'],
  page: {
    id: 'r1',
    widgets: [
      { id: 'room', type: 'viewport@1', sceneRef: sceneId },
      { id: 'side', type: 'detail@1', input: 'selection.device' },
      { id: 'list', type: 'attention@1', input: 'scope.devices' },
      { id: 'pop', type: 'detailDialog@1', input: 'dialog.device' },
    ],
    rules: [
      { on: 'room.tap', do: [{ action: 'select', target: 'session', device: 'event.device' }] },
      { on: 'room.doubleTap', do: [{ action: 'open', target: 'pop', device: 'event.device' }] },
      { on: 'list.activate', do: [{ action: 'select', target: 'session', device: 'event.device' }, { action: 'focus', target: 'room', device: 'event.device' }] },
    ],
  },
})
function binding(node, externalId, deviceInstanceId, sourceVersion) {
  return {
    id: randomUUID(), deviceInstanceId, externalDeviceId: externalId, sourceVersion,
    itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature',
    title: node.name, label: '温度', unit: '°C', valueType: 'number', precision: 1, maxAgeSeconds: 300, threshold: 35,
    fields: [{ label: '瞬时流量', fieldPath: '/metrics/flowRate', unit: 'm³/h', valueType: 'number', precision: 1 }],
  }
}
async function canvasImage(page) {
  await page.mouse.move(1, 1)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  return page.locator('.render canvas').screenshot()
}

test('G2/T07a work release renders real models and linked readings in Chrome', { timeout: 120000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-viewer-'))
  const owner = randomUUID()
  const upstream = await startTest()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: upstream.url + '/devices', POLL_MS: '2000' })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(method, path, { cookie = '', body, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), 'X-Studio': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
  }
  const login = await request('POST', '/api/login', { body: { key: owner } })
  const cookie = login.cookie
  const template = (await request('POST', '/api/manage/templates/room', { cookie, body: {} })).body
  const workspace = (await request('GET', '/api/manage/workspace?scene=' + template.sceneId, { cookie })).body
  const deviceA = randomUUID()
  const deviceB = randomUUID()
  const bindingA = binding(template.nodes[0], 'A', deviceA, workspace.source)
  const bindingB = binding(template.nodes[1], 'B', deviceB, workspace.source)
  template.nodes[0].bindingId = bindingA.id
  template.nodes[1].bindingId = bindingB.id
  template.bindings = [bindingA, bindingB]
  const saved = await request('PUT', '/api/manage/draft', { cookie, headers: { 'If-Match': '"0"' }, body: template })
  assert.equal(saved.status, 200)
  const legacy = (await request('POST', '/api/manage/publish', {
    cookie,
    body: { scene: template.sceneId, revision: saved.body.revision, days: 1 },
  })).body
  const audience = {
    scenes: { [template.sceneId]: 'scene-public' },
    devices: { [deviceA]: 'device-a', [deviceB]: 'device-b' },
    fields: { [deviceA]: ['value', 'field-0'], [deviceB]: ['value'] },
  }
  const work = await request('POST', '/api/manage/works', {
    cookie,
    body: { document: projectDoc(template.sceneId, deviceA) },
  })
  assert.equal(work.status, 200)
  async function publish(revision) {
    return request('POST', `/api/manage/works/${work.body.id}/releases`, {
      cookie,
      body: { revision, days: 1, audience },
    })
  }
  const r1 = await publish(0)
  assert.equal(r1.status, 200, JSON.stringify(r1.body))
  const newPage = await browserTest(t)
  const page = await newPage()
  page.setDefaultTimeout(15000)
  const streams = new Set()
  page.on('request', request => { if (request.url().endsWith('/stream')) streams.add(request) })
  page.on('requestfinished', request => streams.delete(request))
  page.on('requestfailed', request => streams.delete(request))
  await page.goto(base + '/?work=' + r1.body.id + '#' + r1.body.token)
  await page.locator('.dcim-detail .reading').filter({ hasText: '24.1' }).waitFor()
  await page.locator('footer').filter({ hasText: '已载入 2 / 2' }).waitFor()
  assert.equal(await page.locator('.dcim-title strong').innerText(), 'r1')
  assert.equal(await page.locator('.dcim-object-list .node').count(), 2)
  assert.match(await page.locator('.dcim-release-meta').innerText(), /作品发布/)
  assert.doesNotMatch(await page.locator('.dcim-release-meta').innerText(), /预览草稿/)
  await shot(page, 'work-r1-live')

  const rackB = page.locator('.dcim-object-list .node').filter({ hasText: '机架 B' })
  await rackB.click()
  await page.locator('.dcim-detail .reading').filter({ hasText: '25.1' }).waitFor()
  await page.getByTitle('默认视角', { exact: true }).click()
  const before = await canvasImage(page)
  await rackB.dblclick()
  const after = await canvasImage(page)
  assert.ok(!before.equals(after), '双击必须实际聚焦')
  const dialog = page.getByRole('dialog', { name: '机架 B', exact: true })
  await dialog.waitFor()
  assert.match(await dialog.locator('.reading').innerText(), /25\.1/)
  await shot(page, 'work-dialog')
  await button(dialog, '关闭').click()
  await page.locator('.dcim-object-list .node').filter({ hasText: '机架 A' }).click()

  const changed = { ...work.body.document, revision: 0 }
  changed.page.id = 'r2'
  const savedWork = await request('PUT', '/api/manage/works/' + work.body.id, {
    cookie,
    body: { revision: 0, document: changed },
  })
  assert.equal(savedWork.status, 200)
  const r2 = await publish(1)
  assert.equal(r2.status, 200)
  const second = await newPage()
  second.setDefaultTimeout(15000)
  await second.goto(base + '/?work=' + r2.body.id + '#' + r2.body.token)
  await second.locator('.dcim-title strong').filter({ hasText: 'r2' }).waitFor()
  const updated = await fetch(upstream.url + '/__test__/devices/A', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ temperature: 26.7 }),
  })
  assert.equal(updated.status, 200)
  await page.locator('.dcim-detail .reading').filter({ hasText: '26.7' }).waitFor()
  await second.locator('.dcim-detail .reading').filter({ hasText: '26.7' }).waitFor()
  assert.equal(await page.locator('.dcim-title strong').innerText(), 'r1')
  await shot(second, 'work-r2-live')

  app.server.closeAllConnections()
  await page.locator('.dcim-detail .quality[data-quality=offline]').waitFor()
  assert.equal(await page.locator('.dcim-detail .reading').innerText(), '—')
  await shot(page, 'work-offline')
  await page.locator('.dcim-detail .quality[data-quality=live]').waitFor()
  await page.locator('.dcim-detail .reading').filter({ hasText: '26.7' }).waitFor()
  assert.equal(streams.size, 1)

  const revoked = await request('DELETE', '/api/manage/work-releases/' + r2.body.id, { cookie })
  assert.equal(revoked.status, 200)
  await second.getByText(/访问已失效/).waitFor()
  assert.equal(await second.locator('.dcim-shell, .reading').count(), 0)
  await shot(second, 'work-r2-revoked')
  const denied = await newPage()
  await denied.goto(base + '/?work=' + r1.body.id)
  await denied.getByText('无法打开，请检查网络与分享权限', { exact: true }).waitFor()
  assert.equal(await denied.locator('.dcim-shell, .reading').count(), 0)

  const classic = await newPage()
  classic.setDefaultTimeout(15000)
  await classic.goto(base + '/?view=' + legacy.id + '#' + legacy.token)
  await classic.locator('.dcim-detail .reading').filter({ hasText: '26.7' }).waitFor()
  await classic.locator('footer').filter({ hasText: '已载入 3 / 3' }).waitFor()
  await shot(classic, 'legacy-scene')
  const body = await page.locator('body').innerText()
  for (const forbidden of [upstream.url, template.sceneId, deviceA, deviceB, 'sourceVersion', 'fieldPath'])
    assert.equal(body.includes(forbidden), false)
  await page.close()
  await second.close()
  await denied.close()
  await classic.close()
})
