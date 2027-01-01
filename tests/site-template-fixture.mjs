import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../apps/server/index.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

export async function siteFixture(t, source = false, { configure, env = {} } = {}) {
  const label = source ? 'SENTINEL-A' : '站点乙'
  const owner = 'owner-' + randomUUID()
  const secret = 'credential-' + randomUUID()
  const endpoint = '/devices'
  const reading = source ? 41.321 : 27.6
  const deviceName = source ? 'SENTINEL-private-device' : '乙站机柜'
  const primaryLabel = source ? 'SENTINEL-field-name' : '乙站进风'
  const note = source ? 'SENTINEL-私有备注' : '目标站维护说明'
  const extraLabel = source ? 'SENTINEL-extra-field' : '乙站回风'
  const secondId = source ? '' : '乙站备用机柜'
  const telemetry = createServer((request, response) => {
    if (request.url !== endpoint || request.headers.authorization !== 'Bearer ' + secret) {
      response.writeHead(401).end()
      return
    }
    const time = new Date().toISOString()
    const items = [
      { id: deviceName, time, metrics: { primary: reading, other: 989.111, extra: source ? 51.876 : 32.4 } },
      ...(!source ? [{ id: secondId, time, metrics: { primary: 66.9 } }] : []),
    ]
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ items }))
  })
  telemetry.listen(0, '127.0.0.1')
  await once(telemetry, 'listening')
  const url = 'http://127.0.0.1:' + telemetry.address().port + endpoint
  const dir = mkdtempSync(join(tmpdir(), 'site-template-'))
  const settings = { OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: url, TEST_KEY: secret, POLL_MS: '2000', ...env }
  const app = await createApp(settings)
  configure?.(app, settings)
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    telemetry.closeAllConnections()
    await new Promise(resolve => telemetry.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { 'X-Studio': '1' }
  const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { key: owner } })
  assert.equal(login.statusCode, 200)
  const cookie = login.headers['set-cookie'].split(';')[0]
  function request(method, url, payload, extra = {}) {
    return app.inject({ method, url: '/api/manage/' + url, headers: { ...headers, cookie, ...extra }, payload })
  }
  async function data(method, path, payload, extra) {
    const result = await request(method, path, payload, extra)
    assert.equal(result.statusCode, 200, result.body)
    return result.json()
  }
  const scene = await data('POST', 'templates/room-space', {})
  const workspace = await data('GET', 'workspace?scene=' + scene.sceneId)
  scene.name = label + ' 机房'
  scene.cameraBookmarks = source ? [
    { id: randomUUID(), name: 'SENTINEL-first-camera', description: 'SENTINEL-camera-note', eye: [10, 8, 12], target: [0, 1, 0] },
    { id: randomUUID(), name: 'SENTINEL-second-camera', eye: [-8, 5, -10], target: [0, 1, 0], dwellSeconds: 4 },
  ] : []
  const rack = scene.nodes[4]
  const attached = [rack, ...(!source ? [scene.nodes[5]] : [])]
  scene.bindings = attached.map((node, index) => {
    node.name = index ? secondId : deviceName
    node.bindingId = randomUUID()
    return {
      id: node.bindingId, deviceInstanceId: randomUUID(), externalDeviceId: node.name, sourceVersion: workspace.source,
      itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/primary',
      title: node.name, label: primaryLabel, unit: '°C', valueType: 'number', precision: source ? 3 : 1,
      note, maxAgeSeconds: 300, threshold: 30,
      fields: index ? [] : [
        ...(!source ? [{ label: '未映射字段', fieldPath: '/metrics/other', unit: '°C', valueType: 'number' }] : []),
        { label: extraLabel, fieldPath: '/metrics/extra', unit: '°C', valueType: 'number', precision: 1 },
      ],
      ...(source && { links: [{ label: 'SENTINEL-private-link', url: 'https://private.invalid/SENTINEL-private' }] }),
    }
  })
  const savedScene = await data('PUT', 'draft', scene, { 'If-Match': '"0"' })
  const device = savedScene.bindings[0].deviceInstanceId
  const canaries = [owner, secret, url, device, rack.id, rack.assetVersionId, deviceName, primaryLabel, extraLabel, note,
    workspace.source, scene.name, scene.sceneId, scene.bindings[0].id, '/metrics/primary', '/metrics/extra', String(reading),
    ...scene.cameraBookmarks.flatMap(camera => [camera.id, camera.name, camera.description]),
    'SENTINEL-private-link', 'https://private.invalid/SENTINEL-private', '51.876',
  ].filter(Boolean)
  const fields = ['value', source ? 'field-0' : 'field-1']
  const audience = { scenes: { [scene.sceneId]: 'scene-1' }, devices: { [device]: 'device-1' }, fields: { [device]: fields } }
  let work, release, terminal
  if (source) {
    const document = newWork(scene.sceneId)
    document.page.id = 'SENTINEL-private-page'
    const widget = document.page.widgets[1]
    widget.id = 'SENTINEL-private-widget'
    widget.title = 'SENTINEL-private-title'
    delete widget.input
    widget.deviceRef = device
    widget.frame.x = 72
    const rule = document.page.rules.find(rule => rule.on === 'metrics.activate')
    rule.on = widget.id + '.activate'
    rule.do = [
      { action: 'select', target: 'session', deviceRef: device },
      { action: 'focus', target: document.page.widgets[0].id, deviceRef: device },
    ]
    document.page.terminalLoop = {
      enabled: true, stations: scene.cameraBookmarks.map((camera, index) => ({ bookmarkId: camera.id, dwellSeconds: 3 + index })),
    }
    work = await data('POST', 'works', { document })
    release = await data('POST', 'works/' + work.id + '/releases', { revision: 0, audience })
    terminal = await data('POST', 'terminals', {
      release: release.id, label: 'SENTINEL-terminal-label', authorizedUntil: Date.now() + 60000,
    })
    const terminalPath = '/api/terminals/' + terminal.id
    const paired = await app.inject({ method: 'POST', url: terminalPath + '/pair', headers, payload: { code: terminal.code } })
    assert.equal(paired.statusCode, 200)
    const registration = paired.cookies.find(item => item.name === 'registration').value
    const session = await app.inject({
      method: 'POST', url: terminalPath + '/session', headers: { ...headers, cookie: 'registration=' + registration },
    })
    assert.equal(session.statusCode, 200)
    const terminalToken = session.cookies.find(item => item.name === 'terminal').value
    canaries.push('SENTINEL', document.page.id, widget.id, widget.title, work.id, release.id, release.token,
      terminal.id, terminal.code, 'SENTINEL-terminal-label', registration, terminalToken,
      login.cookies.find(item => item.name === 'studio').value, base + '/?work=' + release.id + '#' + release.token)
  }
  async function snapshot({ id, token }) {
    const prefix = '/api/work-releases/' + id + '/'
    const session = await app.inject({ method: 'POST', url: prefix + 'session', headers, payload: { token } })
    assert.equal(session.statusCode, 200)
    const auth = { cookie: session.headers['set-cookie'].split(';')[0] }
    return Promise.all(['manifest', 'scene'].map(async resource => {
      const response = await app.inject({ url: prefix + resource, headers: auth })
      assert.equal(response.statusCode, 200)
      return response.json()
    }))
  }
  return { base, owner, headers, scene: savedScene, device, deviceName, fields, canaries, request, data, audience, work, release, terminal, snapshot }
}

export function assertNoSiteBytes(bytes, canaries) {
  for (const marker of canaries) assert.equal(bytes.includes(Buffer.from(marker)), false, '站点私有哨兵残留')
}
