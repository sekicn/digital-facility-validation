import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { initialScene } from '../packages/scene-contract/index.ts'
import { openStore } from '../apps/server/store.mjs'
import { createApp } from '../apps/server/index.mjs'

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

function oldSchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works') ORDER BY name").all()
}

test('work release migration preserves version 9 works and legacy tables after backup restore', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-release-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-9-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 9; index++) db.exec(readFileSync(join('apps/server/migrations', `00${index}.sql`), 'utf8'))
  const scene = { ...initialScene(), sceneId: randomUUID(), name: '版本 9 Scene' }
  db.prepare('INSERT INTO drafts(id,document) VALUES (?,?)').run(scene.sceneId, JSON.stringify(scene))
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)')
    .run(randomUUID(), 'owner', 0, JSON.stringify({ projectSchema: 1, revision: 0 }), 1)
  const before = oldSchema(db)
  db.close()
  copyFileSync(file, backup)

  let store = openStore(dir)
  store.close()
  let migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 14)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_drafts'").get())
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_releases'").get())
  assert.deepEqual(oldSchema(migrated), before)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM works').get().count, 1)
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
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM works').get().count, 1)
  migrated.close()
})

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-release-service-'))
  const ownerKey = randomUUID()
  const editorKey = randomUUID()
  const sourceAddress = 'http://127.0.0.1:65432/devices'
  const app = await createApp({
    OWNER_KEY: ownerKey,
    EDITORS: JSON.stringify([{ id: 'a', key: editorKey }]),
    STORAGE: dir,
    TEST_ENDPOINT: sourceAddress,
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(method, path, { cookie = '', body } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), 'X-Studio': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
  }
  async function login(key) {
    const response = await request('POST', '/api/login', { body: { key } })
    assert.equal(response.status, 200)
    return response.cookie
  }
  const owner = await login(ownerKey)
  const editor = await login(editorKey)
  const scene = (await request('POST', '/api/manage/templates/room', { cookie: owner, body: {} })).body
  const legacyRelease = (await request('POST', '/api/manage/publish', {
    cookie: owner,
    body: { scene: scene.sceneId, revision: scene.revision, days: 1 },
  })).body
  const profile = (await request('POST', '/api/manage/device-profiles', {
    cookie: owner,
    body: { name: '发布测试档案', fields: [], rules: [], detailTemplateVersion: 'v1', links: [] },
  })).body
  const binding = {
    id: randomUUID(), deviceInstanceId: randomUUID(), externalDeviceId: 'A', sourceVersion: null,
    itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature',
    title: '机柜 A', label: '温度', unit: '°C', valueType: 'number', precision: 1, maxAgeSeconds: 300, threshold: 35,
  }
  const device = (await request('POST', '/api/manage/devices', {
    cookie: owner,
    body: { profileId: profile.id, dataSourceId: null, externalDeviceId: 'A', displayAlias: '机柜 A', binding },
  })).body
  const document = projectDoc(scene.sceneId, device.id)
  const audience = { scenes: { [scene.sceneId]: 'public-room' }, devices: { [device.id]: 'public-device' } }
  async function createWork(cookie = owner, doc = document) {
    return request('POST', '/api/manage/works', { cookie, body: { document: doc } })
  }
  async function publish(cookie, workId, revision = 0, access = audience) {
    return request('POST', `/api/manage/works/${workId}/releases`, {
      cookie,
      body: { revision, days: 1, audience: access },
    })
  }
  async function open(release, cookie = '') {
    const session = cookie ? { status: 200, cookie } : await request('POST', '/api/work-releases/' + release.id + '/session', {
      body: { token: release.token },
    })
    const manifest = await request('GET', '/api/work-releases/' + release.id + '/manifest', { cookie: session.cookie })
    return { session, manifest }
  }
  return { dir, request, owner, editor, scene, legacyRelease, device, document, audience, sourceAddress, createWork, publish, open }
}

function assertPublic(document, f, token) {
  const text = JSON.stringify(document)
  assert.equal(document.page.widgets[0].sceneRef, 'public-room')
  assert.equal(document.page.rules[2].do[1].deviceRef, 'public-device')
  assert.equal(document.revision, undefined)
  for (const forbidden of [f.scene.sceneId, f.device.id, f.sourceAddress, token, 'privateNote', 'externalDeviceId', 'sourceVersion', 'owner'])
    assert.equal(text.includes(forbidden), false, '公开清单不得包含 ' + forbidden)
}

test('R1 and R2 are immutable independent public manifests with audience-scoped sessions', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  assert.equal(work.status, 200, JSON.stringify(work.body))
  const workId = work.body.id
  const r1 = await f.publish(f.owner, workId, 0)
  assert.equal(r1.status, 200, JSON.stringify(r1.body))
  assertPublic(r1.body.document, f, r1.body.token)
  const firstOpen = await f.open(r1.body)
  assert.equal(firstOpen.session.status, 200)
  assert.equal(firstOpen.manifest.status, 200)
  assert.deepEqual(firstOpen.manifest.body, r1.body.document)
  assert.equal((await f.request('POST', '/api/work-releases/' + r1.body.id + '/session', {
    body: { token: 'invalid-test-token' },
  })).status, 403)

  const changed = { ...work.body.document, revision: 0 }
  changed.page.id = 'r2'
  const saved = await f.request('PUT', '/api/manage/works/' + workId, {
    cookie: f.owner,
    body: { revision: 0, document: changed },
  })
  assert.equal(saved.status, 200)
  const r2 = await f.publish(f.owner, workId, 1)
  assert.equal(r2.status, 200, JSON.stringify(r2.body))
  assert.notEqual(r2.body.id, r1.body.id)
  assert.equal(r2.body.document.page.id, 'r2')
  assertPublic(r2.body.document, f, r2.body.token)
  const secondOpen = await f.open(r2.body)
  assert.equal(secondOpen.manifest.status, 200)
  assert.equal((await f.open(r1.body)).manifest.status, 200)
  assert.deepEqual((await f.open(r1.body)).manifest.body, r1.body.document)
  assert.equal((await f.open(r2.body, firstOpen.session.cookie)).manifest.status, 403, 'R1 会话不得读取 R2')

  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  const rows = db.prepare('SELECT revision,document,digest FROM work_releases ORDER BY revision').all()
  assert.deepEqual(rows.map(row => row.revision), [0, 1])
  assert.equal(rows.some(row => row.document.includes(r1.body.token) || row.document.includes(r2.body.token)), false)
  assert.equal(rows.some(row => row.digest === r1.body.token || row.digest === r2.body.token), false)
  db.close()
})

test('failed publishes and unauthorized roles have no partial rows', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const workId = work.body.id
  assert.equal((await f.publish(f.owner, workId, 99)).status, 409)
  assert.equal((await f.publish(f.owner, workId, 0, { scenes: {}, devices: f.audience.devices })).status, 400)
  assert.equal((await f.publish(f.owner, workId, 0, { scenes: { [randomUUID()]: 'other' }, devices: f.audience.devices })).status, 400)
  assert.equal((await f.publish(f.owner, workId, 0, { scenes: { [f.scene.sceneId]: f.scene.sceneId }, devices: f.audience.devices })).status, 400)
  assert.equal((await f.publish(f.owner, workId, 0, { scenes: { [f.scene.sceneId]: 'https://private.example' }, devices: f.audience.devices })).status, 400)

  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  const original = db.prepare('SELECT document FROM works WHERE id=?').get(workId).document
  const privateDocument = JSON.parse(original)
  privateDocument.privateNote = '不得公开'
  db.prepare('UPDATE works SET document=? WHERE id=?').run(JSON.stringify(privateDocument), workId)
  assert.equal((await f.publish(f.owner, workId, 0)).status, 400)
  db.prepare('UPDATE works SET document=? WHERE id=?').run(original, workId)

  const editorWork = await f.createWork(f.editor)
  assert.equal(editorWork.status, 200)
  assert.equal((await f.publish(f.editor, editorWork.body.id, 0)).status, 403)
  assert.equal((await f.publish(f.owner, editorWork.body.id, 0)).status, 404)
  assert.equal((await f.publish('', workId, 0)).status, 403)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 0)
  db.close()
})

test('revoke and expiry invalidate existing and new sessions without deleting history or legacy releases', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const workId = work.body.id
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  const revoked = await f.publish(f.owner, workId, 0)
  const expired = await f.publish(f.owner, workId, 0)
  assert.equal(revoked.status, 200)
  assert.equal(expired.status, 200)
  const revokedOpen = await f.open(revoked.body)
  const expiredOpen = await f.open(expired.body)
  assert.equal(revokedOpen.manifest.status, 200)
  assert.equal(expiredOpen.manifest.status, 200)
  assert.equal((await f.request('DELETE', '/api/manage/work-releases/' + revoked.body.id, { cookie: f.editor })).status, 403)
  assert.equal((await f.request('DELETE', '/api/manage/work-releases/' + revoked.body.id, { cookie: f.owner })).status, 200)
  assert.equal((await f.open(revoked.body, revokedOpen.session.cookie)).manifest.status, 403)
  assert.equal((await f.open(revoked.body)).session.status, 403)
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expired.body.id)
  assert.equal((await f.open(expired.body, expiredOpen.session.cookie)).manifest.status, 403)
  assert.equal((await f.open(expired.body)).session.status, 403)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 2)
  db.close()

  const legacySession = await f.request('POST', '/api/releases/' + f.legacyRelease.id + '/session', {
    body: { token: f.legacyRelease.token },
  })
  assert.equal(legacySession.status, 200)
  const legacyManifest = await f.request('GET', '/api/releases/' + f.legacyRelease.id + '/manifest', { cookie: legacySession.cookie })
  assert.equal(legacyManifest.status, 200)
  assert.equal(legacyManifest.body.sceneId, f.scene.sceneId)
})
