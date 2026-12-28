import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../apps/server/index.mjs'
import { openStore } from '../apps/server/store.mjs'
import { startTest } from '../apps/test-api/index.mjs'

function node(assetVersionId, bindingId) {
  return { id: randomUUID(), assetVersionId, name: 'Editor 模型', bindingId, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
function binding(sourceVersion) {
  return { id: randomUUID(), deviceInstanceId: randomUUID(), sourceVersion, externalDeviceId: 'A', itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', title: '温度', label: '温度', unit: '°C', threshold: 35, valueType: 'number', maxAgeSeconds: 300 }
}
async function fixture(t) {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'studio-roles-'))
  const ownerKey = randomUUID()
  const editors = [{ id: 'alice', key: randomUUID() }, { id: 'bob', key: randomUUID() }]
  const app = await createApp({
    OWNER_KEY: ownerKey,
    STORAGE: dir,
    TEST_ENDPOINT: upstream.url + '/devices',
    TEST_KEY: randomUUID(),
    EDITORS: JSON.stringify(editors),
  })
  t.after(async () => {
    upstream.server.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const config = app.config
  async function login(key) {
    const response = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key } })
    assert.equal(response.statusCode, 200, response.body)
    return response.cookies[0].name + '=' + response.cookies[0].value
  }
  const ownerCookie = await login(ownerKey)
  const send = (cookie) => (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  return { app, editors, login, owner: send(ownerCookie), ownerCookie }
}

test('P1-04 多 Editor 最小权限、独立预览与 Owner-only 管理面', async (t) => {
  const f = await fixture(t)
  const editorKey = f.editors[0].key
  const editorCookie = await f.login(editorKey)
  const editor = (await f.app.inject({ method: 'GET', url: '/api/manage/workspace', headers: { cookie: editorCookie, 'x-studio': '1' } }))
  assert.equal(editor.statusCode, 200, editor.body)
  assert.equal(editor.json().role, 'editor')
  assert.equal(editor.json().actor, 'editor:alice')
  const send = (method, url, payload) => f.app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie: editorCookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  for (const [method, url, payload] of [
    ['GET', 'audit-logs'],
    ['GET', 'release-access/' + randomUUID()],
    ['POST', 'sources', { endpoint: 'http://127.0.0.1:8787/devices', mode: 'collection', label: '越权', period: 2000, required: false }],
    ['PUT', 'sources/' + randomUUID() + '/secret', { secret: randomUUID() }],
    ['POST', 'publish', { scene: randomUUID(), revision: 0 }],
    ['DELETE', 'releases/' + randomUUID()],
    ['POST', 'releases/' + randomUUID() + '/offline'],
  ]) assert.equal((await send(method, url, payload)).statusCode, 403, method + ' ' + url + ' 应拒绝 Editor')

  const uploaded = await send('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))
  assert.equal(uploaded.statusCode, 200, uploaded.body)
  const workspace = await send('GET', 'workspace')
  const draft = workspace.json().draft
  const card = binding(workspace.json().source)
  draft.nodes = [node(uploaded.json().id, card.id)]
  draft.bindings = [card]
  const saved = await send('PUT', 'draft', draft)
  assert.equal(saved.statusCode, 200, saved.body)
  const tested = await send('POST', 'test', card)
  assert.equal(tested.json().quality, 'live', tested.body)
  const preview = await send('POST', 'previews', saved.json())
  assert.equal(preview.statusCode, 200, preview.body)
  const previewId = preview.json().id
  assert.equal((await send('GET', 'previews/' + previewId + '/manifest')).statusCode, 200)
  const bobCookie = await f.login(f.editors[1].key)
  const bobPreview = await f.app.inject({ method: 'GET', url: '/api/manage/previews/' + previewId + '/manifest', headers: { cookie: bobCookie, 'x-studio': '1' } })
  assert.equal(bobPreview.statusCode, 403, 'Editor 之间预览必须隔离')
  const ownerPublish = await f.owner('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  assert.equal(ownerPublish.statusCode, 200, ownerPublish.body)
  assert.equal((await send('DELETE', 'releases/' + ownerPublish.json().id)).statusCode, 403)
  f.release = ownerPublish.json()
  f.asset = uploaded.json().id
  f.editorCookie = editorCookie
})

test('P1-04 发布会话/清单/模型/遥测/拒绝均留脱敏访问日志', async (t) => {
  const f = await fixture(t)
  const editorCookie = await f.login(f.editors[0].key)
  const uploaded = await f.owner('POST', 'assets?name=vessel.glb', readFileSync('packages/test-fixtures/vessel.glb'))
  const workspace = await f.owner('GET', 'workspace')
  const draft = workspace.json().draft
  const card = binding(workspace.json().source)
  draft.nodes = [node(uploaded.json().id, card.id)]
  draft.bindings = [card]
  const saved = await f.owner('PUT', 'draft', draft)
  const published = await f.owner('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  const { id, token } = published.json()
  const denied = await f.app.inject({ method: 'POST', url: `/api/releases/${id}/session`, headers: { 'x-studio': '1' }, payload: { token: randomUUID() } })
  assert.equal(denied.statusCode, 403)
  const session = await f.app.inject({ method: 'POST', url: `/api/releases/${id}/session`, headers: { 'x-studio': '1' }, payload: { token } })
  const cookie = session.cookies[0].name + '=' + session.cookies[0].value
  assert.equal((await f.app.inject({ method: 'GET', url: `/api/releases/${id}/manifest`, headers: { cookie, 'x-studio': '1' } })).statusCode, 200)
  assert.equal((await f.app.inject({ method: 'GET', url: `/api/releases/${id}/models/${uploaded.json().id}`, headers: { cookie, 'x-studio': '1' } })).statusCode, 200)
  const base = await f.app.listen({ host: '127.0.0.1', port: 0 })
  const stream = await fetch(`${base}/api/releases/${id}/telemetry`, { headers: { cookie }, signal: AbortSignal.timeout(5000) })
  const reader = stream.body.getReader()
  const first = await reader.read()
  assert.ok(new TextDecoder().decode(first.value).includes('snapshot'))
  await reader.cancel()
  assert.equal((await f.owner('DELETE', 'releases/' + id)).statusCode, 200)
  assert.equal((await f.app.inject({ method: 'GET', url: `/api/releases/${id}/manifest`, headers: { cookie, 'x-studio': '1' } })).statusCode, 403)

  const access = await f.owner('GET', 'release-access/' + id)
  assert.equal(access.statusCode, 200, access.body)
  const events = new Set(access.json().map((entry) => entry.event))
  for (const event of ['release.session', 'release.manifest', 'release.model', 'release.telemetry.open', 'release.access']) assert.ok(events.has(event), '缺少 ' + event)
  assert.ok(access.json().some((entry) => entry.event === 'release.session' && entry.result === 'denied'))
  for (const entry of access.json()) {
    assert.equal(entry.actor, 'release')
    assert.match(entry.targetDigest, /^[a-f0-9]{64}$/)
    assert.match(entry.ipDigest, /^[a-f0-9]{64}$/)
  }
  assert.ok(!access.body.includes(token))
  assert.ok(!access.body.includes('127.0.0.1'))
  const editorAccess = await f.app.inject({ method: 'GET', url: '/api/manage/release-access/' + id, headers: { cookie: editorCookie, 'x-studio': '1' } })
  assert.equal(editorAccess.statusCode, 403)
  const audit = await f.owner('GET', 'audit-logs')
  assert.ok(audit.json().some((entry) => entry.event === 'asset.upload' && entry.actor === 'owner'))
  assert.ok(audit.json().every((entry) => /^[a-f0-9]{64}$/.test(entry.targetDigest) && /^[a-f0-9]{64}$/.test(entry.ipDigest)))
})

test('P1-04 008 审计迁移保留旧记录并默认 Owner', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-audit-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  store.audit('legacy.event', 'success', 'legacy')
  store.close()
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 13)
  const row = db.prepare('SELECT actor,ip_digest FROM audit_logs').get()
  assert.equal(row.actor, 'owner')
  assert.equal(row.ip_digest, '')
  db.close()
})
