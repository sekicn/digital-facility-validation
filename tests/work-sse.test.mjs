import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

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
      { on: 'list.activate', do: [{ action: 'select', target: 'session', device: 'event.device' }, { action: 'focus', target: 'room', deviceRef: deviceId }] },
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
async function eventually(check, timeout = 6000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return true
    await delay(50)
  }
  return false
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-sse-'))
  const owner = randomUUID()
  const upstream = await startTest()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, TEST_ENDPOINT: upstream.url + '/devices', POLL_MS: '2000' })
  const active = new Set()
  app.addHook('onRequest', (req, res, done) => {
    if (req.url.endsWith('/stream')) {
      const response = res.raw
      const writeHead = response.writeHead.bind(response)
      response.writeHead = (status, ...args) => {
        if (status === 200) {
          active.add(response)
          response.on('close', () => active.delete(response))
        }
        return writeHead(status, ...args)
      }
    }
    done()
  })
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
  const legacyRelease = (await request('POST', '/api/manage/publish', {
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
  async function publish(revision = 0, access = audience) {
    return request('POST', `/api/manage/works/${work.body.id}/releases`, {
      cookie,
      body: { revision, days: 1, audience: access },
    })
  }
  async function session(release) {
    const response = await request('POST', '/api/work-releases/' + release.id + '/session', { body: { token: release.token } })
    assert.equal(response.status, 200)
    return response.cookie
  }
  async function openSse(release, releaseCookie, endpoint = '/api/work-releases/' + release.id + '/stream') {
    const response = await fetch(base + endpoint, { headers: { cookie: releaseCookie } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    async function next(timeout = 6000) {
      const end = Date.now() + timeout
      while (true) {
        const boundary = buffer.indexOf('\n\n')
        if (boundary >= 0) {
          const raw = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const event = { id: '', event: '', data: null }
          for (const line of raw.split('\n')) {
            if (line.startsWith('id:')) event.id = line.slice(3).trim()
            else if (line.startsWith('event:')) event.event = line.slice(6).trim()
            else if (line.startsWith('data:')) event.data = JSON.parse(line.slice(5))
          }
          return event
        }
        const remaining = Math.max(1, end - Date.now())
        const result = await Promise.race([
          reader.read(),
          delay(remaining).then(() => { throw Error('等待 SSE 事件超时') }),
        ])
        if (result.done) return null
        buffer += decoder.decode(result.value, { stream: true })
      }
    }
    return { reader, next, cancel: () => reader.cancel() }
  }
  async function putDevice(patch, id = 'A') {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { dir, base, request, cookie, scene: template, deviceA, deviceB, bindingA, bindingB, upstream, legacyRelease, work, audience, publish, session, openSse, putDevice, active }
}

test('authorized SSE emits snapshots, deltas, failure and recovery, then reconnects and releases cleanly', async t => {
  const f = await fixture(t)
  const release = await f.publish()
  assert.equal(release.status, 200, JSON.stringify(release.body))
  const cookie = await f.session(release.body)
  const stream = await f.openSse(release.body, cookie)
  const snapshot = await stream.next()
  assert.equal(snapshot.event, 'snapshot')
  assert.equal(snapshot.id, '1')
  let live
  do { live = await stream.next() } while (live.data['device-a'].value !== 24.1)
  assert.equal(live.data['device-b'].value, 25.1)
  assert.equal(live.data['device-a'].fields.length, 1)
  assert.equal(live.data['device-b'].fields.length, 0)
  assert.equal(live.data['device-a'].metricRef, 'metric-1')
  assert.equal(live.data['device-a'].fields[0].id, 'metric-2')
  assert.equal(JSON.stringify(live.data).includes(f.upstream.url), false)
  assert.equal(JSON.stringify(live.data).includes('sourceVersion'), false)

  await f.putDevice({ temperature: 26.7 })
  let event
  do { event = await stream.next() } while (event.data['device-a'].value !== 26.7)
  assert.equal(event.event, 'delta')
  assert.ok(Number(event.id) > Number(snapshot.id))
  await f.putDevice({ mode: 'limited' })
  do { event = await stream.next() } while (event.data['device-a'].quality !== 'stale')
  assert.equal(event.data['device-a'].value, null)
  await f.putDevice({ mode: 'ok', temperature: 28.8 })
  do { event = await stream.next() } while (event.data['device-a'].value !== 28.8)
  assert.equal(event.data['device-a'].quality, 'live')
  await stream.cancel()
  assert.equal(await eventually(() => f.active.size === 0), true)

  const reconnected = await f.openSse(release.body, cookie)
  const restored = await reconnected.next()
  assert.equal(restored.event, 'snapshot')
  assert.equal(restored.id, '1')
  assert.equal(restored.data['device-a'].value, 28.8)
  await reconnected.cancel()
  assert.equal(await eventually(() => f.active.size === 0), true)
})

test('revoke, expiry, cross-release and no-permission streams close while classic Scene SSE remains valid', async t => {
  const f = await fixture(t)
  const first = await f.publish()
  const second = await f.publish()
  const firstCookie = await f.session(first.body)
  const secondCookie = await f.session(second.body)
  assert.equal((await f.request('GET', '/api/work-releases/' + second.body.id + '/stream', { cookie: firstCookie })).status, 403)

  const secondStream = await f.openSse(second.body, secondCookie)
  assert.equal((await secondStream.next()).event, 'snapshot')
  const revokedAt = Date.now()
  assert.equal((await f.request('DELETE', '/api/manage/work-releases/' + second.body.id, { cookie: f.cookie })).status, 200)
  assert.equal(await secondStream.next(2000), null)
  assert.ok(Date.now() - revokedAt < 1500, '撤销应在明确上限内关闭')
  assert.equal(await eventually(() => f.active.size === 0), true)

  const firstStream = await f.openSse(first.body, firstCookie)
  assert.equal((await firstStream.next()).event, 'snapshot')
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, first.body.id)
  assert.equal(await firstStream.next(2000), null)
  assert.equal(await eventually(() => f.active.size === 0), true)
  db.close()

  const manifestOnly = await f.publish(0, { scenes: f.audience.scenes, devices: f.audience.devices })
  const manifestCookie = await f.session(manifestOnly.body)
  assert.equal((await f.request('GET', '/api/work-releases/' + manifestOnly.body.id + '/stream', { cookie: manifestCookie })).status, 403)

  const legacyCookie = (await f.request('POST', '/api/releases/' + f.legacyRelease.id + '/session', {
    body: { token: f.legacyRelease.token },
  })).cookie
  const legacy = await f.openSse(f.legacyRelease, legacyCookie, '/api/releases/' + f.legacyRelease.id + '/telemetry')
  const snapshot = await legacy.next()
  assert.equal(snapshot.event, 'snapshot')
  assert.equal(Object.values(snapshot.data)[0].value, 24.1)
  await legacy.cancel()
})
