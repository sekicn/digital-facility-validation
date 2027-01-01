import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../apps/server/index.mjs'
import { openStore } from '../apps/server/store.mjs'
import { approved, fetchCollection, pointer, mapRecord } from '../apps/server/telemetry.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { valid, external } from '../packages/test-fixtures/generate.mjs'
import { disconnectReadings, refreshReadings } from '../apps/studio/readings.ts'
import { schema } from '../packages/scene-contract/index.ts'

test('公开 Schema 对齐；JSON Pointer 转义、合法 0 / false、过期未知及无映射', () => {
  assert.deepEqual(
    JSON.parse(readFileSync('packages/scene-contract/scene.v1.schema.json')),
    JSON.parse(JSON.stringify(schema)),
  )
  assert.equal(pointer({ 'a/b': { '~': false } }, '/a~1b/~0'), false)
  const b = {
    itemsPath: '',
    deviceIdPath: '/id',
    externalDeviceId: '0',
    sourceVersion: 'x',
    fieldPath: '/v',
    threshold: 10,
    maxAgeSeconds: 5,
  }
  for (const v of [0, false]) {
    const sample = { json: [{ id: 0, v }], quality: 'live', receivedAt: new Date().toISOString() }
    const config = { ...b, valueType: typeof v }
    const reading = mapRecord(sample, config, 'x')
    assert.equal(reading.value, v)
    const deadline = Date.parse(sample.receivedAt) + 5000
    const values = { A: { ...reading, fields: [reading] } }
    assert.equal(refreshReadings(values, deadline - 1), values)
    const expired = refreshReadings(values, deadline).A
    assert.equal(expired.quality, 'stale')
    assert.equal(expired.fields[0].quality, 'stale')
    assert.equal(expired.value, null)
    assert.equal(expired.status, 'unknown')
    const captured = refreshReadings(values, deadline, true).A
    assert.equal(captured.value, v)
    assert.equal(captured.quality, 'stale')
    assert.equal(captured.fields[0].status, 'unknown')
    const disconnected = disconnectReadings(values).A
    assert.equal(disconnected.quality, 'offline')
    assert.equal(disconnected.status, 'unknown')
    assert.equal(disconnected.value, null)
    assert.equal(disconnected.receivedAt, reading.receivedAt)
    assert.equal(disconnected.observedAt, reading.observedAt)
    assert.equal(disconnected.fields, undefined)
    const old = mapRecord(sample, config, 'x', Date.now() + 6000)
    assert.equal(old.quality, 'stale')
    assert.equal(old.status, 'unknown')
  }
  assert.equal(mapRecord(null, null).quality, 'unmapped')
  assert.equal(mapRecord(null, b, 'x').quality, 'loading')
  const sample = { json: [{ id: 0, v: 12, flow: 150 }], quality: 'live', receivedAt: new Date().toISOString() }
  const config = { ...b, valueType: 'number', fields: [{ fieldPath: '/flow', valueType: 'number' }] }
  const reading = mapRecord(sample, config, 'x')
  assert.equal(reading.status, 'critical')
  assert.deepEqual(reading.comparison, { op: 'gte', operand: 10 })
  assert.equal(reading.fields[0].comparison, undefined)
  const custom = mapRecord(sample, { ...config, rules: [
    { op: 'lt', operand: 15, status: 'warning' },
    { op: 'gte', operand: 10, status: 'critical' },
  ] }, 'x')
  assert.equal(custom.status, 'warning')
  assert.deepEqual(custom.comparison, { op: 'lt', operand: 15 })
})
test('AC-20 默认禁止未登记目标，精确 IP、端口与路径，拒绝重定向、超限响应', async (t) => {
  for (const host of [
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    'example.com:8787',
    '[::1]',
    'user@127.0.0.1:8787',
  ])
    assert.throws(() => approved('http://' + host + '/devices'))
  const { server, url } = await startTest()
  t.after(() => server.close())
  for (const [mode, reason] of [
    ['redirect', '目标未批准'],
    ['large', '响应超过 1 MiB'],
  ]) {
    await fetch(url + '/__test__/devices/A', { method: 'PUT', body: JSON.stringify({ mode }) })
    assert.equal((await fetchCollection(url + '/devices')).reason, reason)
  }
})
test('AC-03 错误上传零文件零记录；AC-01 回读原件；权限、409 和引用保护', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'app-'))
  const key = randomUUID()
  const app = await createApp({ STORAGE: dir, OWNER_KEY: key })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true })
  })
  const headers = { 'x-studio': '1' }
  const call = (method, path, payload) =>
    app.inject({ method, url: '/api/manage/' + path, headers, payload })
  assert.equal((await call('GET', 'workspace')).statusCode, 403)
  const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { key } })
  headers.cookie = login.headers['set-cookie'].split(';')[0]
  const upload = (payload) =>
    app.inject({
      method: 'POST',
      url: '/api/manage/assets?name=a.glb',
      headers: { ...headers, 'content-type': 'model/gltf-binary' },
      payload,
    })
  for (const data of [
    Buffer.from('fake'),
    valid.subarray(0, 100),
    external,
    Buffer.alloc(12 * 1024 * 1024 + 1),
  ]) {
    const r = await upload(data)
    console.log(r.statusCode, r.body.slice(0, 100))
    assert.equal(r.statusCode, data.length > 12 * 1024 * 1024 ? 413 : 422)
  }
  const workspace = async () => (await call('GET', 'workspace')).json()
  assert.equal((await workspace()).assets.length, 0)
  assert.deepEqual(readdirSync(join(dir, 'models')), [])
  const { id } = (await upload(valid)).json()
  const { draft, assets } = await workspace()
  assert.equal(assets[0].triangles, 2048)
  assert.deepEqual((await call('GET', 'assets/' + id)).rawPayload, valid)
  draft.nodes.push({
    id: randomUUID(),
    assetVersionId: id,
    name: 'demo',
    position: [1, 2, 3],
    scale: [1, 1, 1],
    rotationRadiansXYZ: [0, 0, 0],
    bindingId: null,
  })
  assert.equal((await call('PUT', 'draft', draft)).statusCode, 200)
  assert.equal((await call('PUT', 'draft', draft)).statusCode, 409)
  assert.equal((await call('DELETE', 'assets/' + id)).statusCode, 409)
  assert.equal((await call('POST', 'test', { url: 'invalid' })).statusCode, 400)
  console.log('读取 GLB', assets[0].hash, assets[0].triangles, '面')
})

test('AC-18 分享令牌过期后拒绝所有资源；真实 SSE 首帧、心跳与重新订阅', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'expiry-'))
  const key = randomUUID()
  const app = await createApp({ STORAGE: dir, OWNER_KEY: key })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  t.after(async () => {
    db.close()
    app.server.closeAllConnections()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { 'x-studio': '1' }
  const post = async (url, payload) => app.inject({ url, method: 'POST', payload, headers })
  headers.cookie = (await post('/api/login', { key })).headers['set-cookie'].split(';')[0]
  const asset = (
    await app.inject({
      method: 'POST',
      url: '/api/manage/assets?name=test.glb',
      payload: valid,
      headers: { ...headers, 'content-type': 'model/gltf-binary' },
    })
  ).json()
  const { draft } = (await app.inject({ url: '/api/manage/workspace', headers })).json()
  draft.nodes.push({
    id: randomUUID(),
    name: 'test',
    position: [0, 0, 0],
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
    bindingId: null,
    assetVersionId: asset.id,
  })
  const { revision } = (
    await app.inject({ url: '/api/manage/draft', method: 'PUT', headers, payload: draft })
  ).json()
  const { id, token } = (await post('/api/manage/publish', { revision })).json()
  const prefix = '/api/releases/' + id
  delete headers.cookie
  headers.cookie = (await post(prefix + '/session', { token })).headers['set-cookie'].split(';')[0]
  for (const heartbeat of [true, false]) {
    const response = await fetch(base + prefix + '/telemetry', {
      headers,
      signal: AbortSignal.timeout(20000),
    })
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (!buffer.includes(heartbeat ? ': heartbeat\n\n' : '\n\n')) {
        const { done, value } = await reader.read()
        assert.equal(done, false)
        buffer += value
      }
      assert.match(buffer, /^id: 1\nevent: snapshot\ndata: .*unmapped/)
    } finally {
      await reader.cancel()
    }
  }
  db.prepare('UPDATE releases SET expires=? WHERE id=?').run(Date.now() - 1, id)
  for (const suffix of ['/manifest', '/models/' + asset.id, '/telemetry']) {
    assert.equal((await app.inject({ url: prefix + suffix, headers })).statusCode, 403)
  }
  assert.equal((await post(prefix + '/session', { token })).statusCode, 403)
})

test('AC-06 待配置绑定可存草稿，发布与映射测试仍校验完整性', async (t) => {
  const upstream = await startTest()
  t.after(() => upstream.server.close())
  const dir = mkdtempSync(join(tmpdir(), 'draft-validation-'))
  const key = randomUUID()
  const app = await createApp({
    STORAGE: dir,
    OWNER_KEY: key,
    TEST_ENDPOINT: upstream.url + '/devices',
    TEST_KEY: randomUUID(),
  })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { 'x-studio': '1' }
  const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { key } })
  headers.cookie = login.headers['set-cookie'].split(';')[0]
  const call = (method, path, payload) =>
    app.inject({ method, url: '/api/manage/' + path, headers, payload })
  const uploaded = await app.inject({
    method: 'POST',
    url: '/api/manage/assets?name=vessel.glb',
    headers: { ...headers, 'content-type': 'model/gltf-binary' },
    payload: valid,
  })
  assert.equal(uploaded.statusCode, 200)
  const workspace = await call('GET', 'workspace')
  const { source } = workspace.json()
  let draft = workspace.json().draft
  const bindingId = randomUUID()
  draft.nodes.push({
    id: randomUUID(),
    assetVersionId: uploaded.json().id,
    name: '待配置模型',
    position: [0, 0, 0],
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
    bindingId,
  })
  draft.bindings.push({
    id: bindingId,
    deviceInstanceId: randomUUID(),
    sourceVersion: null,
    externalDeviceId: '',
    itemsPath: '',
    deviceIdPath: '',
    sourceTimestampPath: '',
    fieldPath: '',
    title: '待配置绑定',
    label: '读数',
    unit: '',
    threshold: 0,
    valueType: 'number',
    maxAgeSeconds: 300,
  })
  const put = async () => {
    const response = await call('PUT', 'draft', draft)
    assert.equal(response.statusCode, 200, response.body)
    draft = response.json()
  }
  const publish = async () => call('POST', 'publish', { revision: draft.revision, scene: draft.sceneId })
  const testMapping = async () => call('POST', 'test', draft.bindings[0])

  await put()
  assert.equal((await publish()).statusCode, 400)
  assert.equal((await testMapping()).statusCode, 400, '缺来源和字段不得执行真实映射')

  Object.assign(draft.bindings[0], {
    sourceVersion: source,
    itemsPath: '/items',
    deviceIdPath: '/id',
    fieldPath: '/metrics/temperature',
  })
  await put()
  assert.equal((await publish()).statusCode, 400, '发布必须拒绝空设备 ID')
  assert.equal((await testMapping()).statusCode, 400, '映射测试必须拒绝空设备 ID')

  draft.bindings[0].externalDeviceId = 'A'
  draft.bindings[0].fieldPath = ''
  await put()
  assert.equal((await publish()).statusCode, 400, '发布必须拒绝空字段路径')
  assert.equal((await testMapping()).statusCode, 400)

  draft.bindings[0].fieldPath = '/metrics/temperature'
  draft.bindings[0].deviceIdPath = ''
  await put()
  assert.equal((await publish()).statusCode, 400, '集合来源必须配置设备键路径')
  assert.equal((await testMapping()).statusCode, 400)

  draft.bindings[0].deviceIdPath = '/id'
  draft.bindings[0].sourceVersion = null
  await put()
  assert.equal((await publish()).statusCode, 400, '发布必须拒绝待配置来源')
  assert.equal((await testMapping()).statusCode, 400, '映射测试必须拒绝待配置来源')

  const unknownSource = { ...draft, bindings: [{ ...draft.bindings[0], sourceVersion: randomUUID() }] }
  assert.equal((await call('PUT', 'draft', unknownSource)).statusCode, 400, '草稿仍拒绝未知来源')
  draft.bindings[0].sourceVersion = source
  await put()
  assert.equal((await publish()).statusCode, 200, '完整绑定仍可发布')

  for (const invalid of [
    { ...draft, nodes: [...draft.nodes, draft.nodes[0]] },
    { ...draft, nodes: [{ ...draft.nodes[0], scale: [0, 1, 1] }] },
    { ...draft, nodes: [{ ...draft.nodes[0], assetVersionId: randomUUID() }] },
    { ...draft, nodes: [{ ...draft.nodes[0], parentId: draft.nodes[0].id }] },
  ]) {
    assert.equal((await call('PUT', 'draft', invalid)).statusCode, 400, '结构、资产、ID、层级和正缩放校验不得放宽')
  }
})

test('AC-02/04 现有 001–005 数据库增量升级并保留资产与场景', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-006-'))
  const path = join(dir, 'workspace.sqlite')
  const asset = randomUUID()
  const db = new DatabaseSync(path)
  try {
    for (let version = 1; version <= 4; version++)
      db.exec(readFileSync('apps/server/migrations/00' + version + '.sql', 'utf8'))
    const scene = {
      schemaVersion: 1,
      revision: 0,
      sceneId: randomUUID(),
      name: '旧数据库场景',
      unit: 'm',
      nodes: [],
      bindings: [],
      defaultCamera: { eye: [6, 5, 8], target: [0, 1, 0] },
    }
    db.prepare('INSERT INTO drafts(id,document) VALUES (?,?)').run(scene.sceneId, JSON.stringify(scene))
    db.prepare('INSERT INTO assets(id,hash,name,bytes,report) VALUES (?,?,?,?,?)').run(
      asset,
      'a'.repeat(64),
      '旧资产.glb',
      1,
      JSON.stringify({ triangles: 0, meshes: 0, materials: 0 }),
    )
  } finally {
    db.close()
  }
  const store = openStore(dir)
  const migrated = new DatabaseSync(path)
  try {
    assert.equal(store.list()[0].asset_root_id, asset)
    assert.equal(store.list()[0].version, 1)
    assert.equal(store.scenes()[0].deleted, false)
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 15)
  } finally {
    migrated.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
