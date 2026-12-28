import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import { openStore, hash } from '../apps/server/store.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

function oldSchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works','work_releases','work_release_resources') ORDER BY name").all()
}
function unpack(bytes) {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, Buffer.from(data)]))
}
async function eventually(read, accept, timeout = 6000) {
  const end = Date.now() + timeout
  let result
  while (Date.now() < end) {
    result = await read()
    if (accept(result)) return result
    await delay(100)
  }
  return result
}

test('offline permission migration preserves version 11 resources and legacy tables', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-offline-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-11-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 11; index++) db.exec(readFileSync(join('apps/server/migrations', String(index).padStart(3, '0') + '.sql'), 'utf8'))
  const workId = randomUUID()
  const releaseId = randomUUID()
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)').run(workId, 'owner', 0, '{}', 1)
  db.prepare('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(releaseId, workId, 'owner', 0, '{}', 'digest', Date.now() + 10000, 1)
  db.prepare('INSERT INTO work_release_resources(release,kind,parent,internal_id,public_id,version) VALUES (?,?,?,?,?,?)')
    .run(releaseId, 'scene', '', randomUUID(), 'scene-public', randomUUID())
  const before = oldSchema(db)
  db.close()
  copyFileSync(file, backup)

  let store = openStore(dir)
  store.close()
  let migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 13)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_drafts'").get())
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_offline'").get())
  assert.deepEqual(oldSchema(migrated), before)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM work_release_resources').get().count, 1)
  migrated.close()

  rmSync(file + '-wal', { force: true })
  rmSync(file + '-shm', { force: true })
  copyFileSync(backup, file)
  store = openStore(dir)
  store.close()
  migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 13)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_drafts'").get())
  assert.deepEqual(oldSchema(migrated), before)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM work_release_resources').get().count, 1)
  migrated.close()
})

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

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-offline-service-'))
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
  async function request(method, path, { cookie = '', body, headers = {}, raw = false } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), 'X-Studio': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: raw ? Buffer.from(await response.arrayBuffer()) : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
  }
  const login = await request('POST', '/api/login', { body: { key: owner } })
  const cookie = login.cookie
  const template = (await request('POST', '/api/manage/templates/room', { cookie, body: {} })).body
  let workspace = (await request('GET', '/api/manage/workspace?scene=' + template.sceneId, { cookie })).body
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
  const document = projectDoc(template.sceneId, deviceA)
  const audience = {
    scenes: { [template.sceneId]: 'scene-public' },
    devices: { [deviceA]: 'device-a', [deviceB]: 'device-b' },
    fields: { [deviceA]: ['value', 'field-0'], [deviceB]: ['value'] },
  }
  async function createWork() {
    return request('POST', '/api/manage/works', { cookie, body: { document } })
  }
  async function publish(workId, revision = 0, access = audience) {
    return request('POST', `/api/manage/works/${workId}/releases`, {
      cookie,
      body: { revision, days: 1, audience: access },
    })
  }
  async function open(release) {
    const session = await request('POST', '/api/work-releases/' + release.id + '/session', { body: { token: release.token } })
    const manifest = await request('GET', '/api/work-releases/' + release.id + '/manifest', { cookie: session.cookie })
    return { session, manifest, cookie: session.cookie }
  }
  async function putDevice(patch, id = 'A') {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { dir, request, cookie, scene: template, deviceA, deviceB, bindingA, bindingB, document, audience, legacyRelease, upstream, createWork, publish, open, putDevice }
}

test('offline ZIP contains only authorized non-realtime snapshots and keeps R1/R2 separate', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const access = { ...f.audience, offline: true }
  const r1 = await f.publish(work.body.id, 0, access)
  assert.equal(r1.status, 200, JSON.stringify(r1.body))
  const opened = await f.open(r1.body)
  assert.equal(opened.manifest.status, 200)
  const exported = await f.request('POST', '/api/work-releases/' + r1.body.id + '/offline', { cookie: opened.cookie, raw: true })
  assert.equal(exported.status, 200, exported.body.toString())
  const files = unpack(exported.body)
  assert.deepEqual(Object.keys(files).sort(), ['checksums.json', 'offline-manifest.json', 'release/manifest.json', 'release/models/asset-1.glb', 'release/telemetry.json'].sort())
  const metadata = JSON.parse(files['offline-manifest.json'].toString())
  assert.equal(metadata.realtime, false)
  assert.equal(metadata.releaseId, r1.body.id)
  assert.ok(Date.parse(metadata.collectedAt))
  const manifest = JSON.parse(files['release/manifest.json'].toString())
  assert.equal(manifest.format, 'work-offline@1')
  assert.equal(manifest.scene.scenes[0].nodes.length, 2)
  assert.equal(manifest.scene.cards['device-b'].fields.length, 0)
  const readings = JSON.parse(files['release/telemetry.json'].toString())
  assert.equal(readings['device-a'].quality, 'stale')
  assert.equal(readings['device-a'].status, 'unknown')
  assert.equal(readings['device-a'].value, 24.1)
  assert.equal(readings['device-a'].fields[0].value, 128)
  assert.equal(readings['device-b'].value, 25.1)
  const checksums = JSON.parse(files['checksums.json'].toString())
  for (const [name, data] of Object.entries(files)) {
    if (name === 'checksums.json') continue
    assert.equal(hash(data), checksums[name], name)
    const text = data.toString()
    for (const forbidden of [f.scene.sceneId, f.deviceA, f.deviceB, f.bindingA.id, f.upstream.url, r1.body.token, 'sourceVersion', 'fieldPath', 'privateNote'])
      assert.equal(text.includes(forbidden), false, name + ' 含敏感内容 ' + forbidden)
  }

  const changed = { ...work.body.document, revision: 0 }
  changed.page.id = 'r2'
  const saved = await f.request('PUT', '/api/manage/works/' + work.body.id, { cookie: f.cookie, body: { revision: 0, document: changed } })
  assert.equal(saved.status, 200)
  const r2 = await f.publish(work.body.id, 1, access)
  assert.equal(r2.status, 200, JSON.stringify(r2.body))
  await f.putDevice({ temperature: 26.7 })
  await delay(2200)
  const openedR2 = await f.open(r2.body)
  const exportedR2 = await f.request('POST', '/api/work-releases/' + r2.body.id + '/offline', { cookie: openedR2.cookie, raw: true })
  assert.equal(exportedR2.status, 200, exportedR2.body.toString())
  const readingsR2 = JSON.parse(unpack(exportedR2.body)['release/telemetry.json'].toString())
  assert.equal(readingsR2['device-a'].value, 26.7)
  assert.equal(JSON.parse(unpack(exportedR2.body)['release/manifest.json'].toString()).project.page.id, 'r2')
  assert.deepEqual(JSON.parse(files['release/manifest.json'].toString()).project, r1.body.document)
  assert.notDeepEqual(exportedR2.body, exported.body)

})

test('offline snapshot captures missing upstream values without fabrication', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const release = await f.publish(work.body.id, 0, { ...f.audience, offline: true })
  assert.equal(release.status, 200)
  const opened = await f.open(release.body)
  await f.putDevice({ mode: 'limited' })
  const missing = await eventually(
    () => f.request('POST', '/api/work-releases/' + release.body.id + '/offline', { cookie: opened.cookie, raw: true }),
    response => response.status === 200 && JSON.parse(unpack(response.body)['release/telemetry.json'].toString())['device-a'].value === null,
  )
  assert.equal(missing.status, 200)
  const readings = JSON.parse(unpack(missing.body)['release/telemetry.json'].toString())
  assert.equal(readings['device-a'].quality, 'stale')
  assert.equal(readings['device-a'].value, null)
  assert.notEqual(readings['device-a'].value, 24.1)
})

test('offline permission, cross-release, revoke and expiry default to denial while old Scene offline stays compatible', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const denied = await f.publish(work.body.id, 0)
  const deniedOpen = await f.open(denied.body)
  assert.equal(deniedOpen.manifest.status, 200)
  assert.equal((await f.request('POST', '/api/work-releases/' + denied.body.id + '/offline', { cookie: deniedOpen.cookie, raw: true })).status, 403)

  const access = { ...f.audience, offline: true }
  const first = await f.publish(work.body.id, 0, access)
  const second = await f.publish(work.body.id, 0, access)
  const firstOpen = await f.open(first.body)
  const secondOpen = await f.open(second.body)
  const downloaded = await f.request('POST', '/api/work-releases/' + first.body.id + '/offline', { cookie: firstOpen.cookie, raw: true })
  assert.equal(downloaded.status, 200)
  assert.equal((await f.request('POST', '/api/work-releases/' + second.body.id + '/offline', { cookie: firstOpen.cookie, raw: true })).status, 403)
  assert.equal((await f.request('DELETE', '/api/manage/work-releases/' + second.body.id, { cookie: f.cookie })).status, 200)
  assert.equal((await f.request('POST', '/api/work-releases/' + second.body.id + '/offline', { cookie: secondOpen.cookie, raw: true })).status, 403)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, first.body.id)
  assert.equal((await f.request('POST', '/api/work-releases/' + first.body.id + '/offline', { cookie: firstOpen.cookie, raw: true })).status, 403)
  db.close()
  assert.equal(JSON.parse(unpack(downloaded.body)['offline-manifest.json'].toString()).realtime, false)

  const oldOffline = await f.request('POST', '/api/manage/releases/' + f.legacyRelease.id + '/offline', { cookie: f.cookie, raw: true })
  assert.equal(oldOffline.status, 200)
  const oldFiles = unpack(oldOffline.body)
  assert.ok(oldFiles['index.html'])
  assert.ok(oldFiles['release/telemetry.json'])
  const legacySession = await f.request('POST', '/api/releases/' + f.legacyRelease.id + '/session', {
    body: { token: f.legacyRelease.token },
  })
  assert.equal(legacySession.status, 200)
  assert.equal((await f.request('GET', '/api/releases/' + f.legacyRelease.id + '/manifest', { cookie: legacySession.cookie })).status, 200)
})
