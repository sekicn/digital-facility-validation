import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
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

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-preview-copy-'))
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
    body: { name: '预览复制档案', fields: [], rules: [], detailTemplateVersion: 'v1', links: [] },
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
  async function createWork(cookie = owner) {
    return request('POST', '/api/manage/works', { cookie, body: { document } })
  }
  async function preview(cookie, workId, revision) {
    return request('POST', `/api/manage/works/${workId}/previews`, { cookie, body: { revision } })
  }
  async function copy(cookie, workId, revision) {
    return request('POST', `/api/manage/works/${workId}/copies`, { cookie, body: { revision } })
  }
  async function publish(workId) {
    return request('POST', `/api/manage/works/${workId}/releases`, {
      cookie: owner,
      body: { revision: 0, days: 1, audience },
    })
  }
  return { dir, request, owner, editor, scene, legacyRelease, device, document, sourceAddress, createWork, preview, copy, publish }
}

test('management preview is revision-scoped, cropped and non-persistent, with invalid requests rejected', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  assert.equal(work.status, 200)
  const workId = work.body.id
  const preview = await f.preview(f.owner, workId, 0)
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.preview, true)
  assert.deepEqual(preview.body.capabilities, { offline: false, telemetry: false, models: false })
  assert.equal(preview.body.document.page.widgets[0].sceneRef, 'preview-scene-1')
  assert.equal(preview.body.document.page.rules[2].do[1].deviceRef, 'preview-device-1')
  assert.equal(preview.body.token, undefined)
  const text = JSON.stringify(preview.body)
  for (const forbidden of [f.scene.sceneId, f.device.id, f.sourceAddress, 'privateNote', 'externalDeviceId'])
    assert.equal(text.includes(forbidden), false)

  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 0)
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='work_previews'").get(), undefined)
  assert.equal((await f.preview(f.owner, workId, 99)).status, 409)
  assert.equal((await f.preview(f.editor, workId, 0)).status, 404)
  assert.equal((await f.preview('', workId, 0)).status, 403)
  assert.equal((await f.request('POST', `/api/work-releases/${workId}/session`, { body: { token: randomUUID() } })).status, 403)

  const editorWork = await f.createWork(f.editor)
  assert.equal(editorWork.status, 200)
  assert.equal((await f.preview(f.editor, editorWork.body.id, 0)).status, 200)
  assert.equal((await f.preview(f.owner, editorWork.body.id, 0)).status, 404)
  const editorCopy = await f.copy(f.editor, editorWork.body.id, 0)
  assert.equal(editorCopy.status, 200)
  assert.equal(editorCopy.body.document.revision, 0)
  assert.equal((await f.request('GET', '/api/manage/works/' + editorCopy.body.id, { cookie: f.owner })).status, 404)

  const original = db.prepare('SELECT document FROM works WHERE id=?').get(workId).document
  const invalid = JSON.parse(original)
  invalid.privateNote = '不得复制或预览'
  db.prepare('UPDATE works SET document=? WHERE id=?').run(JSON.stringify(invalid), workId)
  assert.equal((await f.preview(f.owner, workId, 0)).status, 400)
  assert.equal((await f.copy(f.owner, workId, 0)).status, 400)
  db.prepare('UPDATE works SET document=? WHERE id=?').run(original, workId)
  assert.equal((await f.copy(f.owner, workId, 99)).status, 409)
  assert.equal((await f.copy(f.editor, workId, 0)).status, 404)
  assert.equal((await f.copy('', workId, 0)).status, 403)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM works').get().count, 3)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 0)
  db.close()
})

test('copy is an independent revision-zero draft without release, audience or token inheritance', async t => {
  const f = await fixture(t)
  const work = await f.createWork()
  const sourceId = work.body.id
  const r1 = await f.publish(sourceId)
  assert.equal(r1.status, 200, JSON.stringify(r1.body))
  const copied = await f.copy(f.owner, sourceId, 0)
  assert.equal(copied.status, 200, JSON.stringify(copied.body))
  assert.notEqual(copied.body.id, sourceId)
  assert.equal(copied.body.document.revision, 0)
  assert.equal(copied.body.token, undefined)
  assert.equal(copied.body.document.page.widgets[0].sceneRef, f.scene.sceneId)
  assert.equal(copied.body.document.page.rules[2].do[1].deviceRef, f.device.id)
  assert.equal(JSON.stringify(copied.body.document).includes(r1.body.token), false)
  assert.equal((await f.request('GET', '/api/manage/works/' + copied.body.id, { cookie: f.editor })).status, 404)

  const changed = { ...copied.body.document, revision: 0 }
  changed.page.id = 'copy-changed'
  const saved = await f.request('PUT', '/api/manage/works/' + copied.body.id, {
    cookie: f.owner,
    body: { revision: 0, document: changed },
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.document.revision, 1)
  const source = await f.request('GET', '/api/manage/works/' + sourceId, { cookie: f.owner })
  assert.equal(source.body.document.revision, 0)
  assert.equal(source.body.document.page.id, 'r1')

  const r1Session = await f.request('POST', '/api/work-releases/' + r1.body.id + '/session', {
    body: { token: r1.body.token },
  })
  assert.equal(r1Session.status, 200)
  const r1Manifest = await f.request('GET', '/api/work-releases/' + r1.body.id + '/manifest', { cookie: r1Session.cookie })
  assert.equal(r1Manifest.status, 200)
  assert.deepEqual(r1Manifest.body, r1.body.document)
  assert.equal((await f.request('POST', '/api/work-releases/' + copied.body.id + '/session', {
    body: { token: r1.body.token },
  })).status, 403)

  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM works').get().count, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM work_releases').get().count, 1)
  assert.equal(JSON.parse(db.prepare('SELECT document FROM works WHERE id=?').get(copied.body.id).document).page.id, 'copy-changed')
  assert.equal(JSON.stringify(db.prepare('SELECT document FROM works WHERE id=?').get(copied.body.id)).includes(r1.body.token), false)
  db.close()

  const legacySession = await f.request('POST', '/api/releases/' + f.legacyRelease.id + '/session', {
    body: { token: f.legacyRelease.token },
  })
  assert.equal(legacySession.status, 200)
  const legacyManifest = await f.request('GET', '/api/releases/' + f.legacyRelease.id + '/manifest', { cookie: legacySession.cookie })
  assert.equal(legacyManifest.status, 200)
  assert.equal(legacyManifest.body.sceneId, f.scene.sceneId)
})
