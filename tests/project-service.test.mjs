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
    id: 'ops',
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
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases') ORDER BY name").all()
}

test('migration backup and restore add only the work table and preserve legacy rows', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'legacy-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 8; index++)
    db.exec(readFileSync(join('apps/server/migrations', `00${index}.sql`), 'utf8'))
  const scene = { ...initialScene(), sceneId: randomUUID(), name: '迁移前 Scene' }
  const version = randomUUID()
  db.prepare('INSERT INTO drafts(id,document) VALUES (?,?)').run(scene.sceneId, JSON.stringify(scene))
  db.prepare('INSERT INTO versions(id,scene,document,mapping_version,template_version,name,created) VALUES (?,?,?,?,?,?,?)')
    .run(version, scene.sceneId, JSON.stringify(scene), randomUUID(), randomUUID(), '旧版本', 1)
  db.prepare('INSERT INTO releases(id,version,digest,expires,revoked) VALUES (?,?,?,?,0)')
    .run(randomUUID(), version, 'legacy-digest', Date.now() + 86400000)
  const beforeSchema = oldSchema(db)
  db.close()
  copyFileSync(file, backup)

  let store = openStore(dir)
  store.close()
  let migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 14)
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='works'").get())
  assert.deepEqual(oldSchema(migrated), beforeSchema)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM drafts').get().count, 1)
  assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM releases').get().count, 1)
  migrated.close()

  rmSync(file + '-wal', { force: true })
  rmSync(file + '-shm', { force: true })
  copyFileSync(backup, file)
  store = openStore(dir)
  store.close()
  migrated = new DatabaseSync(file)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 14)
  assert.deepEqual(oldSchema(migrated), beforeSchema)
  assert.equal(JSON.parse(migrated.prepare('SELECT document FROM drafts WHERE id=?').get(scene.sceneId).document).name, '迁移前 Scene')
  migrated.close()
})

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-service-'))
  const ownerKey = randomUUID()
  const editorAKey = randomUUID()
  const editorBKey = randomUUID()
  const app = await createApp({
    OWNER_KEY: ownerKey,
    EDITORS: JSON.stringify([{ id: 'a', key: editorAKey }, { id: 'b', key: editorBKey }]),
    STORAGE: dir,
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(method, path, { cookie = '', body } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        'X-Studio': '1',
        'Content-Type': 'application/json',
      },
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
  const editorA = await login(editorAKey)
  const editorB = await login(editorBKey)
  const scene = (await request('POST', '/api/manage/templates/room', { cookie: owner, body: {} })).body
  const published = (await request('POST', '/api/manage/publish', {
    cookie: owner,
    body: { scene: scene.sceneId, revision: scene.revision, days: 1 },
  })).body
  const profile = (await request('POST', '/api/manage/device-profiles', {
    cookie: owner,
    body: { name: '测试设备档案', fields: [], rules: [], detailTemplateVersion: 'v1', links: [] },
  })).body
  const binding = {
    id: randomUUID(),
    deviceInstanceId: randomUUID(),
    externalDeviceId: 'A',
    sourceVersion: null,
    itemsPath: '/items',
    deviceIdPath: '/id',
    sourceTimestampPath: '/time',
    fieldPath: '/metrics/temperature',
    title: '机柜 A',
    label: '温度',
    unit: '°C',
    valueType: 'number',
    precision: 1,
    maxAgeSeconds: 300,
    threshold: 35,
  }
  const device = (await request('POST', '/api/manage/devices', {
    cookie: owner,
    body: { profileId: profile.id, dataSourceId: null, externalDeviceId: 'A', displayAlias: '机柜 A', binding },
  })).body
  return { dir, base, request, login, editorAKey, owner, editorA, editorB, scene, published, device }
}

test('management roles, ownership and resource projection are enforced without invalid writes', async t => {
  const f = await fixture(t)
  const create = await f.request('POST', '/api/manage/works', {
    cookie: f.editorA,
    body: { document: projectDoc(f.scene.sceneId, f.device.id) },
  })
  assert.equal(create.status, 200, JSON.stringify(create.body))
  const workId = create.body.id
  assert.equal(create.body.document.revision, 0)
  const own = await f.request('GET', '/api/manage/works/' + workId, { cookie: f.editorA })
  assert.equal(own.status, 200)
  assert.equal(own.body.document.page.widgets[0].sceneRef, f.scene.sceneId)

  const ownerWork = await f.request('POST', '/api/manage/works', {
    cookie: f.owner,
    body: { document: projectDoc(f.scene.sceneId, f.device.id) },
  })
  assert.equal(ownerWork.status, 200)
  assert.equal((await f.request('GET', '/api/manage/works/' + workId, { cookie: f.editorB })).status, 404)
  assert.equal((await f.request('GET', '/api/manage/works/' + workId, { cookie: f.owner })).status, 404)
  assert.equal((await f.request('GET', '/api/manage/works/' + workId)).status, 403)
  assert.equal((await f.request('PUT', '/api/manage/works/' + workId, {
    cookie: f.editorB,
    body: { revision: 0, document: { ...create.body.document, revision: 0 } },
  })).status, 404)

  const invalidDocs = [
    { ...projectDoc(f.scene.sceneId, f.device.id), html: '<script>alert(1)</script>' },
    projectDoc(randomUUID(), f.device.id),
    projectDoc(f.scene.sceneId, randomUUID()),
  ]
  for (const document of invalidDocs)
    assert.equal((await f.request('POST', '/api/manage/works', { cookie: f.editorA, body: { document } })).status, 400)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM works').get().count, 2)
  assert.equal(JSON.parse(db.prepare('SELECT document FROM works WHERE id=?').get(workId).document).revision, 0)
  db.close()
})

test('optimistic revision conflicts have no partial writes and legacy scene release stays valid', async t => {
  const f = await fixture(t)
  const created = await f.request('POST', '/api/manage/works', {
    cookie: f.editorA,
    body: { document: projectDoc(f.scene.sceneId, f.device.id) },
  })
  const workId = created.body.id
  const firstWriter = { ...created.body.document, revision: 0 }
  firstWriter.page.id = 'first-writer'
  const first = await f.request('PUT', '/api/manage/works/' + workId, {
    cookie: f.editorA,
    body: { revision: 0, document: firstWriter },
  })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.document.revision, 1)

  const secondSession = await f.login(f.editorAKey)
  const secondWriter = { ...created.body.document, revision: 0 }
  secondWriter.page.id = 'second-writer'
  const conflict = await f.request('PUT', '/api/manage/works/' + workId, {
    cookie: secondSession,
    body: { revision: 0, document: secondWriter },
  })
  assert.equal(conflict.status, 409)
  const current = await f.request('GET', '/api/manage/works/' + workId, { cookie: secondSession })
  assert.equal(current.body.document.revision, 1)
  assert.equal(current.body.document.page.id, 'first-writer')
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM works').get().count, 1)
  assert.equal(db.prepare('SELECT revision FROM works WHERE id=?').get(workId).revision, 1)
  db.close()

  const workspace = await f.request('GET', '/api/manage/workspace?scene=' + f.scene.sceneId, { cookie: f.owner })
  assert.equal(workspace.body.draft.name, '小型机房')
  assert.equal(workspace.body.draft.revision, 0)
  const publicSession = await f.request('POST', '/api/releases/' + f.published.id + '/session', {
    body: { token: f.published.token },
  })
  assert.equal(publicSession.status, 200)
  const manifest = await f.request('GET', '/api/releases/' + f.published.id + '/manifest', { cookie: publicSession.cookie })
  assert.equal(manifest.status, 200)
  assert.equal(manifest.body.sceneId, f.scene.sceneId)
  assert.equal(manifest.body.name, '小型机房')
})
