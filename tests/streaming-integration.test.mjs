import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { createApp } from '../apps/server/index.mjs'
import { createScheduler } from '../apps/server/telemetry.mjs'
import { secretBox, sourcePolicy } from '../apps/server/sources.mjs'
import { openStore } from '../apps/server/store.mjs'
import { startStreamFixture } from '../apps/test-api/stream-fixture.mjs'

async function waitFor(check, timeout = 5000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await delay(25)
  }
  throw Error('等待条件超时')
}
function binding(sourceVersion, mode = 'device') {
  return { id: randomUUID(), deviceInstanceId: randomUUID(), sourceVersion, externalDeviceId: 'A', itemsPath: mode === 'device' ? '' : '/items', deviceIdPath: mode === 'device' ? '' : '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', title: '温度', label: '温度', unit: '°C', threshold: 35, valueType: 'number', maxAgeSeconds: 300 }
}
function record(temperature) {
  return { id: 'A', metrics: { temperature }, time: new Date().toISOString() }
}

function schedulerFor(t, endpoint, protocol, secret) {
  const box = secretBox(randomBytes(32).toString('base64'))
  const source = { id: randomUUID(), endpoint, protocol, mode: 'collection', period: 60000, requires_secret: true }
  source.secret = box.seal(source.id, secret)
  const policy = sourcePolicy(JSON.stringify([{ endpoint, protocol, mode: source.mode, addresses: ['127.0.0.1'] }]))
  const lookups = t.mock.fn(id => id === source.id ? source : undefined)
  const scheduler = createScheduler({ store: { sourceConfig: lookups }, policy, box })
  t.after(() => scheduler.close())
  return { scheduler, source, box, lookups, card: binding(source.id, 'collection') }
}

test('离线快照在没有订阅者时保留 SSE 采样并释放上游', { timeout: 10000 }, async t => {
  const fixture = await startStreamFixture()
  t.after(() => fixture.close())
  const { scheduler, card } = schedulerFor(t, fixture.sse, 'sse', fixture.secret)
  const snapshot = scheduler.snapshot({ bindings: [card], nodes: [{ id: 'pump', bindingId: card.id }] })
  await waitFor(() => fixture.counters.sseClients === 1)
  fixture.sendSse({ items: [record(26.4)] })
  const { pump } = await snapshot
  assert.equal(pump.quality, 'live')
  assert.equal(pump.value, 26.4)
  await waitFor(() => fixture.counters.sseClients === 0)
})

async function restSource(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return 'http://127.0.0.1:' + server.address().port + '/devices'
}

test('REST 更换凭证清除缓存，旧请求与新请求均只返回新采样', { timeout: 10000 }, async t => {
  const keys = [randomUUID(), randomUUID(), randomUUID()]
  const requests = []
  const delayed = Promise.withResolvers()
  const endpoint = await restSource(t, (req, res) => {
    const index = keys.findIndex(key => req.headers.authorization === 'Bearer ' + key)
    requests.push(index)
    const send = () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ items: [record(20 + index)] }))
    }
    if (index === 1) delayed.resolve(send)
    else send()
  })
  const { scheduler, source, box, card } = schedulerFor(t, endpoint, 'rest', keys[0])
  assert.equal((await scheduler.test(card)).value, 20)
  source.secret = box.seal(source.id, keys[1])
  scheduler.reset(source.id)
  const previous = scheduler.test(card)
  const finishPrevious = await delayed.promise
  source.secret = box.seal(source.id, keys[2])
  scheduler.reset(source.id)
  const current = scheduler.test(card)
  finishPrevious()
  assert.equal((await previous).value, 22)
  assert.equal((await current).value, 22)
  assert.equal((await scheduler.test(card)).value, 22)
  assert.deepEqual(requests, [0, 1, 2])
})

test('SSE 同源授权仅复用一轮，下一轮与其他连接独立检查', async t => {
  const endpoint = await restSource(t, (_, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ items: [record(24)] }))
  })
  const { scheduler, source, box, lookups, card } = schedulerFor(t, endpoint, 'rest', randomUUID())
  assert.equal((await scheduler.test(card)).quality, 'live')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const decrypt = t.mock.method(box, 'open')
  const bindings = [card, { ...card, id: randomUUID() }]
  const nodes = bindings.map((b, i) => ({ id: 'pump' + i, bindingId: b.id }))
  function connect(id) {
    const events = []
    const response = Object.assign(new EventEmitter(), {
      write: chunk => events.push(JSON.parse(chunk.split('data: ')[1])),
      end() {},
    })
    scheduler.open(response, id, { bindings, nodes }, Date.now() + 60000)
    return events
  }
  const first = connect('first')
  assert.equal(first[0].pump0.value, 24)
  lookups.mock.resetCalls()
  decrypt.mock.resetCalls()
  t.mock.timers.tick(250)
  assert.equal(lookups.mock.callCount(), 1)
  assert.equal(decrypt.mock.callCount(), 1)
  source.secret = null
  const second = connect('second')
  assert.equal(second[0].pump0.quality, 'unauthorized')
  lookups.mock.resetCalls()
  t.mock.timers.tick(250)
  assert.equal(lookups.mock.callCount(), 2)
  assert.equal(first.at(-1).pump0.quality, 'unauthorized')
  assert.equal(first.at(-1).pump1.quality, 'unauthorized')
  scheduler.close('first')
  scheduler.close('second')
})
async function appFor(t, fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-streaming-'))
  const owner = randomUUID()
  const rules = [
    { endpoint: fixture.mqttDevice, mode: 'device', protocol: 'mqtt', username: 'reader', addresses: ['127.0.0.1'] },
    { endpoint: fixture.sse, mode: 'collection', protocol: 'sse', addresses: ['127.0.0.1'] },
    { endpoint: fixture.ws, mode: 'collection', protocol: 'ws', addresses: ['127.0.0.1'] },
  ]
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir, REST_ALLOWLIST: JSON.stringify(rules), SOURCE_MASTER_KEY: randomBytes(32).toString('base64') })
  t.after(async () => {
    app.server.closeAllConnections()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  return { app, dir, send, cookie }
}
async function nextEvent(reader) {
  let buffer = ''
  while (!buffer.includes('\n\n')) {
    const { done, value } = await reader.read()
    assert.equal(done, false)
    buffer += value
  }
  return buffer
}

test('P1-02 MQTT API → 密文 → 发布 → 两访客共享上游 → 断开释放', { timeout: 25000 }, async (t) => {
  const fixture = await startStreamFixture({ secret: randomUUID() })
  t.after(() => fixture.close())
  const { app, send, cookie } = await appFor(t, fixture)
  const wrong = await send('POST', 'sources', { endpoint: fixture.mqttDevice, mode: 'device', protocol: 'sse', label: '错误协议', period: 2000, required: true })
  assert.equal(wrong.statusCode, 403)
  const sourceResponse = await send('POST', 'sources', { endpoint: fixture.mqttDevice, mode: 'device', protocol: 'mqtt', label: 'MQTT 只读', period: 2000, required: true })
  assert.equal(sourceResponse.statusCode, 200, sourceResponse.body)
  const source = sourceResponse.json().id
  assert.equal((await send('PUT', 'sources/' + source + '/secret', { secret: fixture.secret })).statusCode, 204)
  const uploaded = await send('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))
  assert.equal(uploaded.statusCode, 200)
  const card = binding(source)
  const workspace = await send('GET', 'workspace')
  const draft = workspace.json().draft
  draft.nodes = [{ id: randomUUID(), assetVersionId: uploaded.json().id, name: 'MQTT 储罐', bindingId: card.id, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }]
  draft.bindings = [card]
  const saved = await send('PUT', 'draft', draft)
  assert.equal(saved.statusCode, 200, saved.body)

  const testing = send('POST', 'test', card)
  await waitFor(() => fixture.counters.subscriptions === 1)
  await fixture.publishMqtt('devices/A/telemetry', record(24.1))
  const tested = await testing
  assert.equal(tested.statusCode, 200, tested.body)
  assert.equal(tested.json().quality, 'live')
  assert.equal(tested.json().value, 24.1)
  await waitFor(() => fixture.counters.mqttClients === 0)
  console.log('MQTT 管理测试完成', fixture.counters)

  const published = await send('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  assert.equal(published.statusCode, 200, published.body)
  const { id, token } = published.json()
  const session = await app.inject({ method: 'POST', url: `/api/releases/${id}/session`, headers: { 'x-studio': '1' }, payload: { token } })
  const releaseCookie = session.cookies[0].name + '=' + session.cookies[0].value
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const open = () => fetch(`${base}/api/releases/${id}/telemetry`, { headers: { cookie: releaseCookie }, signal: AbortSignal.timeout(10000) })
  const first = await open()
  const second = await open()
  console.log('MQTT 发布响应', first.status, second.status)
  const readers = [first, second].map((response) => response.body.pipeThrough(new TextDecoderStream()).getReader())
  t.after(() => Promise.all(readers.map((reader) => reader.cancel().catch(() => {}))))
  await Promise.all(readers.map(nextEvent))
  console.log('MQTT 发布首帧完成', fixture.counters)
  await waitFor(() => fixture.counters.mqttClients === 1 && fixture.counters.subscriptions >= 2)
  const attempts = fixture.counters.mqttAttempts
  const subscriptions = fixture.counters.subscriptions
  await fixture.publishMqtt('devices/A/telemetry', record(41.8))
  const events = []
  for (const reader of readers) {
    let event = ''
    for (let count = 0; count < 8 && !event.includes('"value":41.8'); count++) event += await nextEvent(reader)
    events.push(event)
    assert.ok(event.includes('"value":41.8'), event)
    assert.ok(event.includes('"quality":"live"'))
  }
  assert.equal(fixture.counters.mqttAttempts, attempts, '两个发布访客不得新增上游连接')
  assert.equal(fixture.counters.subscriptions, subscriptions)
  const rotated = randomUUID()
  fixture.rotateSecret(rotated)
  assert.equal((await send('PUT', 'sources/' + source + '/secret', { secret: rotated })).statusCode, 204)
  await waitFor(() => fixture.counters.mqttClients === 1 && fixture.counters.subscriptions > subscriptions)
  await fixture.publishMqtt('devices/A/telemetry', record(42.4))
  for (const reader of readers) {
    let event = ''
    for (let count = 0; count < 8 && !event.includes('"value":42.4'); count++) event += await nextEvent(reader)
    events.push(event)
    assert.ok(event.includes('"value":42.4'), '轮换凭据后现有发布应恢复')
    assert.ok(!event.includes(rotated))
  }
  await Promise.all(readers.map((reader) => reader.cancel()))
  await waitFor(() => fixture.counters.mqttClients === 0)
  const manifest = await app.inject({ method: 'GET', url: `/api/releases/${id}/manifest`, headers: { cookie: releaseCookie, 'x-studio': '1' } })
  for (const response of [workspace, tested, manifest, ...events]) {
    const text = typeof response === 'string' ? response : response.body
    assert.ok(!text.includes(fixture.secret))
    assert.ok(!text.includes(fixture.mqttDevice))
  }
  assert.equal((await send('GET', 'workspace')).json().sources.find((item) => item.id === source).protocol, 'mqtt')
  console.log('MQTT 两访客共享 1 条上游连接；断开后客户端', fixture.counters.mqttClients)
})

test('P1-02 SSE/WS 共用管理映射测试且 sources.protocol 增量迁移保留旧来源', { timeout: 20000 }, async (t) => {
  const fixture = await startStreamFixture({ secret: randomUUID() })
  t.after(() => fixture.close())
  const { send } = await appFor(t, fixture)
  for (const protocol of ['sse', 'ws']) {
    const created = await send('POST', 'sources', { endpoint: fixture[protocol], mode: 'collection', protocol, label: protocol, period: 2000, required: true })
    assert.equal(created.statusCode, 200, created.body)
    const source = created.json().id
    assert.equal((await send('PUT', 'sources/' + source + '/secret', { secret: fixture.secret })).statusCode, 204)
    const card = binding(source, 'collection')
    const testing = send('POST', 'test', card)
    await waitFor(() => fixture.counters[protocol + 'Clients'] === 1)
    ;(protocol === 'sse' ? fixture.sendSse : fixture.sendWs)({ items: [record(26.4)] })
    const tested = await testing
    assert.equal(tested.statusCode, 200, tested.body)
    assert.equal(tested.json().quality, 'live')
    assert.equal(tested.json().value, 26.4)
    assert.ok(!tested.body.includes(fixture.secret))
  }

  const dir = mkdtempSync(join(tmpdir(), 'studio-stream-migration-'))
  const store = openStore(dir)
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 16)
  assert.ok(db.prepare('PRAGMA table_info(sources)').all().some((column) => column.name === 'protocol'))
  db.prepare("INSERT INTO sources(id,endpoint,protocol) VALUES(?,?, 'rest')").run(randomUUID(), 'http://127.0.0.1:9999/devices')
  store.close()
  db.close()
  const reopened = openStore(dir)
  assert.equal(reopened.sources()[0].protocol, 'rest')
  reopened.close()
  rmSync(dir, { recursive: true, force: true })
})
