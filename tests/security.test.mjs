import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../apps/server/index.mjs'
import { openStore, hash } from '../apps/server/store.mjs'
import { archive } from '../apps/server/archives.mjs'
import { browserTest } from './browser.mjs'

const modelBytes = readFileSync('packages/test-fixtures/vessel.glb')

function mappedBinding(sourceVersion, overrides = {}) {
  return {
    id: randomUUID(),
    deviceInstanceId: randomUUID(),
    sourceVersion,
    externalDeviceId: 'A',
    itemsPath: '/records',
    deviceIdPath: '/id',
    sourceTimestampPath: '',
    fieldPath: '/metrics/temperature',
    title: '北罐',
    label: '温度',
    unit: '°C',
    valueType: 'number',
    threshold: 35,
    maxAgeSeconds: 300,
    ...overrides,
  }
}

async function upstreamFixture(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { server, url: 'http://127.0.0.1:' + server.address().port }
}

async function appFixture(t, settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-security-'))
  const ownerKey = randomUUID()
  const app = await createApp({ STORAGE: dir, OWNER_KEY: ownerKey, ...settings })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  let cookie = ''
  t.after(async () => {
    app.server.closeAllConnections()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(method, path, body, options = {}) {
    const headers = { 'x-studio': '1', ...options.headers }
    if (options.owner !== false && cookie) headers.cookie = cookie
    let payload
    if (Buffer.isBuffer(body)) {
      payload = body
      headers['content-type'] = options.type ?? 'application/octet-stream'
    } else if (body !== undefined) {
      payload = JSON.stringify(body)
      headers['content-type'] = 'application/json'
    }
    const response = await fetch(base + path, { method, headers, body: payload })
    const raw = Buffer.from(await response.arrayBuffer())
    const text = raw.toString('utf8')
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    return { status: response.status, headers: response.headers, text, raw, json }
  }
  async function login() {
    const response = await request('POST', '/api/login', { key: ownerKey }, { owner: false })
    assert.equal(response.status, 200, response.text)
    cookie = response.headers.get('set-cookie').split(';')[0]
    return cookie
  }
  await login()
  const send = (method, path, body, options = {}) => request(method, '/api/manage/' + path, body, options)
  const workspace = async (scene = '') => {
    const response = await send('GET', 'workspace' + (scene ? '?scene=' + scene : ''))
    assert.equal(response.status, 200, response.text)
    return response.json
  }
  return { app, base, dir, ownerKey, request, send, workspace, cookie: () => cookie }
}

async function addSource(f, endpoint, mode = 'collection', required = false) {
  const response = await f.send('POST', 'sources', {
    endpoint, mode, label: '安全测试来源', period: 2000, required,
  })
  assert.equal(response.status, 200, response.text)
  return response.json.id
}

async function upload(f) {
  const response = await f.send('POST', 'assets?name=vessel.glb', modelBytes, { type: 'model/gltf-binary' })
  assert.equal(response.status, 200, response.text)
  return response.json.id
}

function withModel(scene, assetVersionId, binding) {
  scene.nodes = [{
    id: randomUUID(), assetVersionId, name: '复用模型', bindingId: binding.id,
    position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1],
  }]
  scene.bindings = [binding]
  return scene
}

test('同一来源 A/B 真实请求串行且全局上游 in-flight 不超过 4', async (t) => {
  let active = 0
  let globalMax = 0
  const sourceActive = new Map()
  let sourceMax = 0
  const requests = []
  const upstream = await upstreamFixture(t, async (req, res) => {
    active++
    globalMax = Math.max(globalMax, active)
    const source = req.url.startsWith('/device/') ? 'device' : req.url.split('/')[2]
    const count = (sourceActive.get(source) ?? 0) + 1
    sourceActive.set(source, count)
    if (source === 'device') sourceMax = Math.max(sourceMax, count)
    requests.push({ url: req.url, at: Date.now() })
    await delay(90)
    res.on('close', () => {
      active--
      sourceActive.set(source, sourceActive.get(source) - 1)
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url.startsWith('/device/')) {
      res.end(JSON.stringify({ id: req.url.endsWith('/A') ? 'A' : 'B', metrics: { temperature: 24.1 } }))
    } else {
      res.end(JSON.stringify({ records: [{ id: 'A', metrics: { temperature: 24.1 } }] }))
    }
  })
  const deviceEndpoint = upstream.url + '/device/{deviceId}'
  const collectionEndpoints = Array.from({ length: 5 }, (_, i) => upstream.url + '/collection/' + i)
  const rules = [
    { endpoint: deviceEndpoint, mode: 'device', addresses: ['127.0.0.1'] },
    ...collectionEndpoints.map((endpoint) => ({ endpoint, mode: 'collection', addresses: ['127.0.0.1'] })),
  ]
  const f = await appFixture(t, { REST_ALLOWLIST: JSON.stringify(rules) })
  const deviceSource = await addSource(f, deviceEndpoint, 'device')
  const collectionSources = []
  for (const endpoint of collectionEndpoints) collectionSources.push(await addSource(f, endpoint))
  const started = Date.now()
  const samples = await Promise.all([
    f.send('POST', 'test', mappedBinding(deviceSource, { externalDeviceId: 'A', itemsPath: '', deviceIdPath: '' })),
    f.send('POST', 'test', mappedBinding(deviceSource, { externalDeviceId: 'B', itemsPath: '', deviceIdPath: '' })),
    ...collectionSources.map((id) => f.send('POST', 'test', mappedBinding(id))),
  ])
  for (const sample of samples) assert.equal(sample.status, 200, sample.text)
  assert.equal(sourceMax, 1, '同一 dataSource 的 A/B 请求不得并行进入真实上游')
  assert.ok(globalMax > 1 && globalMax <= 4, '真实全局并发应利用额度但不得超过 4：' + globalMax)
  assert.ok(Date.now() - started >= 150, '串行延迟必须来自真实上游等待')
  assert.equal(requests.length, 7)
  console.log('真实上游并发', { sourceMax, globalMax, durationMs: Date.now() - started, requests: requests.length })
})

test('诊断只含映射记录字段、真实 HTTP 状态与耗时，样例 UTF-8 不超过 4 KiB', async (t) => {
  const privateField = randomUUID() + '秘密'.repeat(3000)
  const longFields = Array.from({ length: 12 }, (_, i) => ({ label: '长字段' + i, fieldPath: '/long' + i, unit: '', valueType: 'string' }))
  const record = {
    id: 'A', metrics: { temperature: 24.1 }, privateField,
    ...Object.fromEntries(longFields.map((field, i) => ['long' + i, '值'.repeat(200)])),
  }
  const upstream = await upstreamFixture(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ records: [record] }))
  })
  const endpoint = upstream.url + '/records'
  const f = await appFixture(t, {
    REST_ALLOWLIST: JSON.stringify([{ endpoint, mode: 'collection', addresses: ['127.0.0.1'] }]),
  })
  const source = await addSource(f, endpoint)
  const response = await f.send('POST', 'test', mappedBinding(source))
  assert.equal(response.status, 200, response.text)
  assert.equal(response.json.diagnostics.httpStatus, 200)
  assert.ok(Number.isFinite(response.json.diagnostics.durationMs) && response.json.diagnostics.durationMs >= 0)
  assert.equal(typeof response.json.diagnostics.sample, 'string')
  assert.ok(response.json.diagnostics.sample.includes('/metrics/temperature'))
  assert.ok(response.json.diagnostics.sample.includes('24.1'))
  assert.ok(Buffer.byteLength(response.json.diagnostics.sample, 'utf8') <= 4096)
  assert.ok(!response.text.includes(privateField))
  assert.ok(!response.text.includes(endpoint))
  const truncated = await f.send('POST', 'test', mappedBinding(source, { fields: longFields }))
  assert.equal(truncated.json.fields.length, 12)
  assert.equal(truncated.json.diagnostics.truncated, true)
  assert.ok(Buffer.byteLength(truncated.json.diagnostics.sample, 'utf8') <= 4096)
  assert.ok(!truncated.text.includes(privateField))
})

test('006 迁移旧 Scene v1 为可复用设备目录且不改稳定 deviceInstanceId', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-006-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  const sceneId = randomUUID()
  const deviceInstanceId = randomUUID()
  const old = withModel({
    schemaVersion: 1, revision: 0, sceneId, name: '旧场景', unit: 'm',
    defaultCamera: { eye: [6, 5, 8], target: [0, 1, 0] }, nodes: [], bindings: [],
  }, randomUUID(), mappedBinding(null, { deviceInstanceId }))
  db.exec(readFileSync('apps/server/migrations/001.sql', 'utf8'))
  db.exec(readFileSync('apps/server/migrations/002.sql', 'utf8'))
  db.exec(readFileSync('apps/server/migrations/003.sql', 'utf8'))
  db.exec(readFileSync('apps/server/migrations/004.sql', 'utf8'))
  db.exec(readFileSync('apps/server/migrations/005.sql', 'utf8'))
  db.prepare('INSERT INTO drafts(id,document) VALUES (?,?)').run(sceneId, JSON.stringify(old))
  db.close()
  const store = openStore(dir)
  t.after(() => store.close())
  assert.equal(store.devices()[0].id, deviceInstanceId)
  assert.equal(store.devices()[0].displayAlias, '北罐')
  assert.equal(store.deviceProfiles().length, 1)
  assert.equal(store.deviceProfiles()[0].detailTemplateVersion.length > 0, true)
  const migrated = new DatabaseSync(join(dir, 'workspace.sqlite'))
  t.after(() => migrated.close())
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 17)
})

test('设备目录 API 跨场景复用，公开清单冻结 alias 与显式字段并支持安全链接', async (t) => {
  const endpointSecret = randomUUID()
  const upstream = await upstreamFixture(t, (req, res) => {
    res.writeHead(req.headers.authorization === 'Bearer ' + endpointSecret ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ records: [{ id: 'A', metrics: { temperature: 24.1 } }] }))
  })
  const endpoint = upstream.url + '/records'
  const masterKey = randomBytes(32).toString('base64')
  const f = await appFixture(t, {
    REST_ALLOWLIST: JSON.stringify([{ endpoint, mode: 'collection', addresses: ['127.0.0.1'] }]),
    SOURCE_MASTER_KEY: masterKey,
  })
  const source = await addSource(f, endpoint, 'collection', true)
  assert.equal((await f.send('PUT', 'sources/' + source + '/secret', { secret: endpointSecret })).status, 204)
  const profile = await f.send('POST', 'device-profiles', {
    name: '温度设备档案',
    fields: [{ key: 'temperature', label: '温度', valueType: 'number', unit: '°C', precision: 1 }],
    rules: [{ op: 'gte', operand: 35, status: 'critical' }],
    detailTemplateVersion: 'detail-v1',
    links: [{ label: '运维文档', url: 'https://example.test/docs' }],
  })
  assert.equal(profile.status, 200, profile.text)
  const snapshot = mappedBinding(source, {
    links: [{ label: '运维文档', url: 'https://example.test/docs' }],
  })
  const device = await f.send('POST', 'devices', {
    profileId: profile.json.id,
    dataSourceId: source,
    externalDeviceId: 'A',
    displayAlias: '一号北罐',
    binding: snapshot,
  })
  assert.equal(device.status, 200, device.text)
  const asset = await upload(f)
  const first = (await f.workspace()).draft
  withModel(first, asset, { ...snapshot, deviceInstanceId: device.json.id })
  const saved = await f.send('PUT', 'draft', first)
  assert.equal(saved.status, 200, saved.text)
  const second = await f.send('POST', 'scenes', { from: first.sceneId, name: '第二场景' })
  assert.equal(second.status, 200, second.text)
  assert.equal(second.json.bindings[0].deviceInstanceId, device.json.id)
  assert.equal((await f.workspace(first.sceneId)).draft.bindings[0].deviceInstanceId, device.json.id)
  const published = await f.send('POST', 'publish', { scene: first.sceneId, revision: saved.json.revision })
  assert.equal(published.status, 200, published.text)
  const session = await f.request('POST', '/api/releases/' + published.json.id + '/session', { token: published.json.token }, { owner: false })
  const manifest = await f.request('GET', '/api/releases/' + published.json.id + '/manifest', undefined, {
    owner: false, headers: { cookie: session.headers.get('set-cookie').split(';')[0] },
  })
  assert.equal(manifest.status, 200, manifest.text)
  const card = Object.values(manifest.json.cards)[0]
  assert.equal(card.displayAlias, '一号北罐')
  assert.deepEqual(card.links, [{ label: '运维文档', url: 'https://example.test/docs' }])
  for (const forbidden of ['externalDeviceId', 'sourceVersion', 'fieldPath', 'diagnostics', endpointSecret, masterKey, endpoint])
    assert.ok(!manifest.text.includes(forbidden), forbidden)
  const unsafe = await f.send('POST', 'device-profiles', {
    name: '危险链接', fields: [], rules: [], detailTemplateVersion: 'v1',
    links: [{ label: 'bad', url: 'javascript:alert(1)' }],
  })
  assert.equal(unsafe.status, 400)
  const extraSecret = await f.send('POST', 'device-profiles', {
    name: '额外秘密字段', fields: [], detailTemplateVersion: 'v1', links: [],
    rules: [{ op: 'gte', operand: 35, status: 'critical', secret: endpointSecret }],
  })
  assert.equal(extraSecret.status, 400)
  const unsafeDraft = structuredClone(saved.json)
  unsafeDraft.bindings[0].links = [{ label: '凭据链接', url: 'https://user:secret@example.test/docs' }]
  const unsafeSave = await f.send('PUT', 'draft', unsafeDraft)
  assert.equal(unsafeSave.status, 400, '草稿也不得发布带 userinfo 的链接')
})

test('DNS 多地址与 IPv6 只按精确白名单连接并固定地址', async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ records: [{ id: 'A', metrics: { temperature: 24.1 } }] }))
  })
  server.listen(0, '::1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = server.address().port
  // Some Linux hosts only resolve localhost to IPv4. Exercise both records in a fixed order.
  const lookup = dns.lookup
  const resolver = t.mock.method(dns, 'lookup', async (host, options) => {
    if (host !== 'dual.test') return lookup(host, options)
    assert.equal(options.all, true)
    return [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }]
  })
  syncBuiltinESMExports()
  t.after(() => {
    resolver.mock.restore()
    syncBuiltinESMExports()
  })
  const hostnameEndpoint = 'http://dual.test:' + port + '/records'
  const literalEndpoint = 'http://[::1]:' + port + '/records'
  const deniedEndpoint = 'http://dual.test:' + port + '/denied'
  const f = await appFixture(t, { REST_ALLOWLIST: JSON.stringify([
    { endpoint: hostnameEndpoint, mode: 'collection', addresses: ['::1', '127.0.0.1'] },
    { endpoint: literalEndpoint, mode: 'collection', addresses: ['::1'] },
    { endpoint: deniedEndpoint, mode: 'collection', addresses: ['::1'] },
  ]) })
  const hostnameSource = await addSource(f, hostnameEndpoint)
  const literalSource = await addSource(f, literalEndpoint)
  const deniedSource = await addSource(f, deniedEndpoint)
  for (const source of [hostnameSource, literalSource]) {
    const response = await f.send('POST', 'test', mappedBinding(source))
    assert.equal(response.json.quality, 'live', response.text)
  }
  const denied = await f.send('POST', 'test', mappedBinding(deniedSource))
  assert.notEqual(denied.json.quality, 'live')
  const logs = await f.send('GET', 'audit-logs')
  assert.ok(logs.json.some((entry) => entry.event === 'ssrf.address' && entry.targetDigest === hash('source:' + deniedSource)))
})

test('owner-only 审计覆盖登录、上传、来源、测试、发布、导入、撤销和 SSRF 拒绝', async (t) => {
  const upstream = await upstreamFixture(t, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/records', 'content-type': 'application/json' })
      return res.end('{}')
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ records: [{ id: 'A', metrics: { temperature: 24.1 } }] }))
  })
  const redirectEndpoint = upstream.url + '/redirect'
  const addressEndpoint = upstream.url + '/address'
  const liveEndpoint = upstream.url + '/records'
  const dnsEndpoint = 'http://' + 'a'.repeat(64) + '.invalid:8787/records'
  const rules = [
    { endpoint: redirectEndpoint, mode: 'collection', addresses: ['127.0.0.1'] },
    { endpoint: addressEndpoint, mode: 'collection', addresses: ['127.0.0.2'] },
    { endpoint: liveEndpoint, mode: 'collection', addresses: ['127.0.0.1'] },
    { endpoint: dnsEndpoint, mode: 'collection', addresses: [] },
  ]
  const f = await appFixture(t, { REST_ALLOWLIST: JSON.stringify(rules) })
  const deniedLogin = await f.request('POST', '/api/login', { key: randomUUID() }, { owner: false })
  assert.equal(deniedLogin.status, 401)
  const deniedTarget = 'http://169.254.169.254/latest/meta-data'
  assert.equal((await f.send('POST', 'sources', {
    endpoint: deniedTarget, mode: 'collection', label: 'denied', period: 2000, required: false,
  })).status, 403)
  const sources = {}
  for (const [kind, endpoint] of Object.entries({ redirect: redirectEndpoint, address: addressEndpoint, dns: dnsEndpoint, live: liveEndpoint }))
    sources[kind] = await addSource(f, endpoint)
  for (const kind of ['redirect', 'address', 'dns']) {
    const result = await f.send('POST', 'test', mappedBinding(sources[kind]))
    assert.equal(result.status, 200, result.text)
    assert.notEqual(result.json.quality, 'live')
  }
  const asset = await upload(f)
  const failedVersion = await f.send('POST', 'assets/' + asset + '/versions?name=bad.glb', Buffer.from('bad'), { type: 'model/gltf-binary' })
  assert.equal(failedVersion.status, 422)
  const draft = withModel((await f.workspace()).draft, asset, mappedBinding(sources.live))
  const saved = await f.send('PUT', 'draft', draft)
  assert.equal(saved.status, 200, saved.text)
  const tested = await f.send('POST', 'test', draft.bindings[0])
  assert.equal(tested.json.quality, 'live', tested.text)
  const exported = await f.send('GET', 'projects/' + draft.sceneId)
  assert.equal(exported.status, 200, exported.text)
  const imported = await f.send('POST', 'projects', exported.raw, { type: 'application/zip' })
  assert.equal(imported.status, 200, imported.text)
  const published = await f.send('POST', 'publish', { scene: draft.sceneId, revision: saved.json.revision })
  assert.equal(published.status, 200, published.text)
  assert.equal((await f.send('DELETE', 'releases/' + published.json.id)).status, 200)
  const unauthorized = await f.request('GET', '/api/manage/audit-logs', undefined, { owner: false })
  assert.equal(unauthorized.status, 403)
  const response = await f.send('GET', 'audit-logs')
  assert.equal(response.status, 200, response.text)
  const events = new Set(response.json.map((entry) => entry.event))
  for (const expected of ['login', 'asset.upload', 'source.create', 'source.test', 'release.publish', 'project.import', 'release.revoke', 'ssrf.redirect', 'ssrf.address', 'ssrf.dns', 'ssrf.target'])
    assert.ok(events.has(expected), '缺少审计事件 ' + expected)
  for (const entry of response.json) {
    assert.match(entry.targetDigest, /^[a-f0-9]{64}$/)
    assert.ok(Number.isFinite(entry.createdAt))
    assert.deepEqual(Object.keys(entry).sort(), ['actor', 'createdAt', 'event', 'ipDigest', 'result', 'targetDigest'])
  }
  for (const prohibited of [redirectEndpoint, addressEndpoint, dnsEndpoint, liveEndpoint, deniedTarget, published.json.token, f.ownerKey])
    assert.ok(!response.text.includes(prohibited), prohibited)
  const targetDigests = new Set(response.json.map((entry) => entry.targetDigest))
  assert.ok(targetDigests.has(hash('source:' + sources.redirect)))
  assert.ok(targetDigests.has(hash('source:' + sources.address)))
  assert.ok(targetDigests.has(hash('source:' + sources.dns)))
  assert.ok(response.json.some((entry) => entry.event === 'asset.upload' && entry.result === 'denied' && entry.targetDigest === hash('asset:' + asset)))
})

test('AC16/17/19 导出全文件、bundle、Chrome 网络与 SSE 不泄露随机秘密，目录绑定与安全链接可见', { timeout: 90000 }, async (t) => {
  const upstreamSecret = randomUUID()
  const masterKey = randomBytes(32).toString('base64')
  const privateField = randomUUID()
  const upstream = await upstreamFixture(t, (req, res) => {
    const allowed = req.headers.authorization === 'Bearer ' + upstreamSecret
    res.writeHead(allowed ? 200 : 401, {
      'content-type': 'application/json',
      'x-upstream-secret': allowed ? upstreamSecret : 'none',
    })
    res.end(JSON.stringify({ records: [{ id: 'A', metrics: { temperature: 24.1 }, privateField }] }))
  })
  const endpoint = upstream.url + '/records'
  const f = await appFixture(t, {
    REST_ALLOWLIST: JSON.stringify([{ endpoint, mode: 'collection', addresses: ['127.0.0.1'] }]),
    SOURCE_MASTER_KEY: masterKey,
  })
  const source = await addSource(f, endpoint, 'collection', true)
  await f.send('PUT', 'sources/' + source + '/secret', { secret: upstreamSecret })
  const profile = await f.send('POST', 'device-profiles', {
    name: '浏览器设备档案',
    fields: [{ key: 'temperature', label: '温度', valueType: 'number', unit: '°C', precision: 1 }],
    rules: [], detailTemplateVersion: 'detail-browser-v1',
    links: [{ label: '安全运维文档', url: 'https://example.test/runbook' }],
  })
  const snapshot = mappedBinding(source, {
    title: '公开北罐', links: [{ label: '安全运维文档', url: 'https://example.test/runbook' }],
  })
  const device = await f.send('POST', 'devices', {
    profileId: profile.json.id, dataSourceId: source, externalDeviceId: 'A',
    displayAlias: '公开别名', binding: snapshot,
  })
  assert.equal(device.status, 200, device.text)
  const asset = await upload(f)
  const draft = withModel((await f.workspace()).draft, asset, { ...snapshot, deviceInstanceId: device.json.id })
  const saved = await f.send('PUT', 'draft', draft)
  assert.equal(saved.status, 200, saved.text)
  const exported = await f.send('GET', 'projects/' + draft.sceneId)
  const packageFiles = await archive(exported.raw)
  const imported = await f.send('POST', 'projects', exported.raw, { type: 'application/zip' })
  assert.equal(imported.status, 200, imported.text)
  assert.equal(imported.json.bindings[0].sourceVersion, null)
  assert.equal((await f.send('POST', 'publish', { scene: imported.json.sceneId, revision: imported.json.revision })).status, 400)
  const published = await f.send('POST', 'publish', { scene: draft.sceneId, revision: saved.json.revision })
  assert.equal(published.status, 200, published.text)
  const shareToken = published.json.token
  const releaseId = published.json.id
  const viewerSession = await f.request('POST', '/api/releases/' + releaseId + '/session', { token: shareToken }, { owner: false })
  const viewerCookie = viewerSession.headers.get('set-cookie').split(';')[0]
  const browser = await browserTest(t)
  const editor = await browser()
  const captured = []
  const responseBodies = []
  const secrets = [upstreamSecret, f.ownerKey, masterKey, shareToken, privateField]
  const monitor = (page) => {
    page.on('request', (request) => {
      captured.push(JSON.stringify({ url: request.url(), headers: request.headers(), postData: request.postData() }))
    })
    page.on('response', (response) => {
      captured.push(JSON.stringify({ url: response.url(), headers: response.headers() }))
      if (response.headers()['content-type']?.startsWith('application/json')) {
        responseBodies.push(response.text().then((body) => captured.push(body)).catch(() => {}))
      }
    })
  }
  monitor(editor)
  await editor.context().addCookies([{
    name: 'studio', value: f.cookie().split('=')[1], url: f.base, httpOnly: true, sameSite: 'Strict',
  }])
  editor.setDefaultTimeout(8000)
  await editor.goto(f.base)
  await editor.waitForSelector('main')
  await editor.getByRole('button', { name: '加入场景', exact: true }).click()
  await editor.getByRole('button', { name: '数据绑定', exact: true }).click()
  await editor.screenshot({ path: 'evidence/security-editor.png' })
  await editor.getByRole('combobox', { name: '从设备目录绑定', exact: true }).click()
  await editor.getByRole('option', { name: '公开别名', exact: true }).click()
  assert.equal(await editor.getByLabel('外部设备 ID', { exact: true }).inputValue(), 'A')
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await editor.getByText(/已保存 · r/).waitFor()
  const viewer = await browser()
  monitor(viewer)
  await viewer.context().addCookies([{
    name: 'studio', value: viewerCookie.split('=')[1], url: f.base, httpOnly: true, sameSite: 'Strict',
  }])
  await viewer.goto(f.base + '/?view=' + releaseId)
  await viewer.locator('.reading').filter({ hasText: '24.1' }).waitFor()
  await viewer.getByText('公开别名', { exact: true }).waitFor()
  const link = viewer.getByRole('link', { name: '安全运维文档', exact: true })
  assert.equal(await link.getAttribute('href'), 'https://example.test/runbook')
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  const sseResponse = await fetch(f.base + '/api/releases/' + releaseId + '/telemetry', {
    headers: { cookie: viewerCookie }, signal: AbortSignal.timeout(10000),
  })
  const reader = sseResponse.body.pipeThrough(new TextDecoderStream()).getReader()
  let sse = ''
  try {
    while (!sse.includes('\n\n')) {
      const { done, value } = await reader.read()
      assert.equal(done, false)
      sse += value
    }
  } finally { await reader.cancel() }
  captured.push(sse)
  const manifest = await f.request('GET', '/api/releases/' + releaseId + '/manifest', undefined, {
    owner: false, headers: { cookie: viewerCookie },
  })
  assert.ok(!manifest.text.includes('diagnostics'))
  const distFiles = []
  for (const file of readdirSync('apps/studio/dist', { recursive: true })) {
    const path = join('apps/studio/dist', file)
    try { distFiles.push(readFileSync(path)) } catch { /* directory */ }
  }
  await Promise.all(responseBodies)
  const network = captured.join('\n')
  for (const secret of secrets) {
    for (const [name, data] of packageFiles) assert.ok(!data.includes(secret), name + ' 泄露秘密')
    for (const data of distFiles) assert.ok(!data.includes(secret), '前端 bundle 泄露秘密')
    assert.ok(!network.includes(secret), 'Chrome 网络或 SSE 泄露秘密')
  }
  console.log('安全扫描', { packageFiles: packageFiles.size, distFiles: distFiles.length, networkBytes: network.length, sseBytes: sse.length })
})
