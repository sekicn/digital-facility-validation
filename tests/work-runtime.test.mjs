import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { openStore } from '../apps/server/store.mjs'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

function oldSchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works','work_releases') ORDER BY name").all()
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

test('runtime permission migration preserves version 10 rows after backup restore', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-runtime-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-10-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 10; index++) db.exec(readFileSync(join('apps/server/migrations', String(index).padStart(3, '0') + '.sql'), 'utf8'))
  const workId = randomUUID()
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)')
    .run(workId, 'owner', 0, JSON.stringify({ projectSchema: 1, revision: 0 }), 1)
  db.prepare('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(randomUUID(), workId, 'owner', 0, '{}', 'digest', Date.now() + 10000, 1)
  const before = oldSchema(db)
  db.close()
  copyFileSync(file, backup)

  let store = openStore(dir)
  store.close()
  let migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 14)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_drafts'").get())
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_resources'").get())
  assert.deepEqual(oldSchema(migrated), before)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 1)
  migrated.close()

  rmSync(file + '-wal', { force: true })
  rmSync(file + '-shm', { force: true })
  copyFileSync(backup, file)
  store = openStore(dir)
  store.close()
  migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 14)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_drafts'").get())
  assert.deepEqual(oldSchema(migrated), before)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 1)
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
      {
        on: 'list.activate',
        do: [
          { action: 'select', target: 'session', device: 'event.device' },
          { action: 'focus', target: 'room', deviceRef: deviceId },
        ],
      },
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
  const dir = mkdtempSync(join(tmpdir(), 'work-runtime-service-'))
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
      headers: {
        ...(cookie ? { cookie } : {}),
        'X-Studio': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: raw ? await response.text() : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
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
  const saved = await request('PUT', '/api/manage/draft', {
    cookie,
    headers: { 'If-Match': '"0"' },
    body: template,
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  workspace = (await request('GET', '/api/manage/workspace?scene=' + template.sceneId, { cookie })).body
  assert.equal(workspace.devices.length, 2)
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
  async function open(release, existingCookie = '') {
    const session = existingCookie ? { status: 200, cookie: existingCookie } : await request('POST', '/api/work-releases/' + release.id + '/session', {
      body: { token: release.token },
    })
    const manifest = await request('GET', '/api/work-releases/' + release.id + '/manifest', { cookie: session.cookie })
    return { session, manifest, cookie: session.cookie }
  }
  async function putDevice(patch, id = 'A') {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { dir, request, cookie, scene: template, deviceA, deviceB, bindingA, bindingB, document, audience, legacyRelease, upstream, createWork, publish, open, putDevice }
}

test('authorized scene, model and real readings stay frozen by version while values update', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const r1 = await f.publish(work.body.id, 0)
  assert.equal(r1.status, 200, JSON.stringify(r1.body))
  const opened = await f.open(r1.body)
  assert.equal(opened.manifest.status, 200)
  const scene = await f.request('GET', '/api/work-releases/' + r1.body.id + '/scene', { cookie: opened.cookie })
  assert.equal(scene.status, 200, JSON.stringify(scene.body))
  assert.equal(scene.body.scenes[0].id, 'scene-public')
  assert.equal(scene.body.scenes[0].nodes.length, 2)
  assert.deepEqual(scene.body.scenes[0].nodes.map(node => node.deviceRef), ['device-a', 'device-b'])
  assert.equal(scene.body.scenes[0].nodes.every(node => node.assetRef === 'asset-1'), true)
  assert.equal(scene.body.assets.length, 1)
  assert.equal(scene.body.cards['device-a'].fields.length, 1)
  assert.equal(scene.body.cards['device-b'].fields.length, 0)
  assert.equal(scene.body.cards['device-a'].metricRef, 'metric-1')
  const sceneText = JSON.stringify(scene.body)
  for (const forbidden of [f.scene.sceneId, f.deviceA, f.deviceB, f.bindingA.id, f.upstream.url, 'sourceVersion', 'fieldPath', 'privateNote'])
    assert.equal(sceneText.includes(forbidden), false, '场景视图不得包含 ' + forbidden)

  const model = await f.request('GET', '/api/work-releases/' + r1.body.id + '/models/asset-1', { cookie: opened.cookie, raw: true })
  assert.equal(model.status, 200)
  assert.ok(model.body.length > 100)
  assert.equal((await f.request('GET', '/api/work-releases/' + r1.body.id + '/models/asset-99', { cookie: opened.cookie })).status, 403)
  const telemetry = await f.request('GET', '/api/work-releases/' + r1.body.id + '/telemetry', { cookie: opened.cookie })
  assert.equal(telemetry.status, 200, JSON.stringify(telemetry.body))
  assert.equal(telemetry.body['device-a'].value, 24.1)
  assert.equal(telemetry.body['device-a'].quality, 'live')
  assert.equal(telemetry.body['device-a'].metricRef, 'metric-1')
  assert.equal(telemetry.body['device-a'].fields.length, 1)
  assert.equal(telemetry.body['device-a'].fields[0].id, 'metric-2')
  assert.equal(telemetry.body['device-a'].fields[0].value, 128)
  assert.equal(telemetry.body['device-b'].value, 25.1)
  assert.equal(telemetry.body['device-b'].fields.length, 0)
  assert.equal(telemetry.body['device-c'], undefined)
  assert.ok(telemetry.body['device-a'].receivedAt)
  assert.equal(JSON.stringify(telemetry.body).includes(f.upstream.url), false)
  assert.equal(JSON.stringify(telemetry.body).includes(r1.body.token), false)

  const changed = { ...work.body.document, revision: 0 }
  changed.page.id = 'r2'
  const saved = await f.request('PUT', '/api/manage/works/' + work.body.id, {
    cookie: f.cookie,
    body: { revision: 0, document: changed },
  })
  assert.equal(saved.status, 200)
  const r2 = await f.publish(work.body.id, 1)
  assert.equal(r2.status, 200)
  await f.putDevice({ temperature: 26.7 })
  const updatedR1 = await eventually(
    () => f.request('GET', '/api/work-releases/' + r1.body.id + '/telemetry', { cookie: opened.cookie }),
    response => response.body['device-a'].value === 26.7,
  )
  const r2Open = await f.open(r2.body)
  const updatedR2 = await eventually(
    () => f.request('GET', '/api/work-releases/' + r2.body.id + '/telemetry', { cookie: r2Open.cookie }),
    response => response.body['device-a'].value === 26.7,
  )
  assert.equal(updatedR1.body['device-a'].value, 26.7)
  assert.equal(updatedR2.body['device-a'].value, 26.7)
  assert.deepEqual((await f.request('GET', '/api/work-releases/' + r1.body.id + '/scene', { cookie: opened.cookie })).body, scene.body)
  assert.deepEqual((await f.open(r1.body)).manifest.body, r1.body.document)
  assert.equal((await f.request('GET', '/api/work-releases/' + r2.body.id + '/telemetry', { cookie: opened.cookie })).status, 403)

  const manifestOnly = await f.publish(work.body.id, 1, { scenes: f.audience.scenes, devices: f.audience.devices })
  assert.equal(manifestOnly.status, 200)
  const manifestOnlyOpen = await f.open(manifestOnly.body)
  assert.equal(manifestOnlyOpen.manifest.status, 200)
  assert.equal((await f.request('GET', '/api/work-releases/' + manifestOnly.body.id + '/scene', { cookie: manifestOnlyOpen.cookie })).status, 403)
  assert.equal((await f.request('GET', '/api/work-releases/' + manifestOnly.body.id + '/models/asset-1', { cookie: manifestOnlyOpen.cookie })).status, 403)
  assert.equal((await f.request('GET', '/api/work-releases/' + manifestOnly.body.id + '/telemetry', { cookie: manifestOnlyOpen.cookie })).status, 403)
})

test('revoke, expiry, extra permissions and legacy links remain enforced with real upstream failures', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const r1 = await f.publish(work.body.id, 0)
  const r2 = await f.publish(work.body.id, 0)
  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  const r1Open = await f.open(r1.body)
  const r2Open = await f.open(r2.body)
  await f.putDevice({ mode: 'limited' })
  const stale = await eventually(
    () => f.request('GET', '/api/work-releases/' + r1.body.id + '/telemetry', { cookie: r1Open.cookie }),
    response => response.body['device-a'].quality === 'stale',
  )
  assert.equal(stale.status, 200)
  assert.equal(stale.body['device-a'].quality, 'stale')
  assert.equal(stale.body['device-a'].value, null)
  await f.putDevice({ mode: 'ok', temperature: 28.8 })
  const recovered = await eventually(
    () => f.request('GET', '/api/work-releases/' + r1.body.id + '/telemetry', { cookie: r1Open.cookie }),
    response => response.body['device-a'].value === 28.8,
  )
  assert.equal(recovered.body['device-a'].value, 28.8)

  const before = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  const count = before.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count
  before.close()
  assert.equal((await f.publish(work.body.id, 0, {
    ...f.audience,
    fields: { [f.deviceA]: ['field-1'], [f.deviceB]: ['value'] },
  })).status, 400)
  assert.equal((await f.publish(work.body.id, 0, {
    ...f.audience,
    devices: { ...f.audience.devices, [randomUUID()]: 'device-c' },
  })).status, 400)
  const after = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  assert.equal(after.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, count)

  assert.equal((await f.request('DELETE', '/api/manage/work-releases/' + r2.body.id, { cookie: f.cookie })).status, 200)
  assert.equal((await f.request('GET', '/api/work-releases/' + r2.body.id + '/telemetry', { cookie: r2Open.cookie })).status, 403)
  assert.equal((await f.open(r2.body)).session.status, 403)
  after.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, r1.body.id)
  assert.equal((await f.request('GET', '/api/work-releases/' + r1.body.id + '/telemetry', { cookie: r1Open.cookie })).status, 403)
  after.close()

  const legacy = await f.request('POST', '/api/releases/' + f.legacyRelease.id + '/session', {
    body: { token: f.legacyRelease.token },
  })
  assert.equal(legacy.status, 200)
  const manifest = await f.request('GET', '/api/releases/' + f.legacyRelease.id + '/manifest', { cookie: legacy.cookie })
  assert.equal(manifest.status, 200)
  assert.equal(manifest.body.sceneId, f.scene.sceneId)
})
