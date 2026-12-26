import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApp } from '../apps/server/index.mjs'

function node(assetVersionId, name) {
  return { id: randomUUID(), assetVersionId, name, bindingId: null, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-asset-diff-'))
  const owner = randomUUID()
  const app = await createApp({ OWNER_KEY: owner, STORAGE: dir })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-studio': '1' }, payload: { key: owner } })
  const cookie = login.cookies[0].name + '=' + login.cookies[0].value
  const send = (method, url, payload) => app.inject({ method, url: '/api/manage/' + url, payload, headers: { cookie, 'x-studio': '1', ...(Buffer.isBuffer(payload) ? { 'content-type': 'model/gltf-binary' } : {}) } })
  const upload = async (name, path, root) => (await send('POST', (root ? 'assets/' + root + '/versions' : 'assets') + '?name=' + encodeURIComponent(name), readFileSync(path))).json().id
  const v1 = await upload('vessel.glb', 'packages/test-fixtures/vessel.glb')
  const v2 = await upload('循环泵.glb', 'packages/test-fixtures/循环泵.glb', v1)
  const other = await upload('配电柜.glb', 'packages/test-fixtures/配电柜.glb')
  return { app, send, v1, v2, other }
}

test('P1-06 同根版本差异、跨根拒绝、选择性迁移与发布快照隔离', async (t) => {
  const f = await fixture(t)
  const diff = await f.send('GET', `assets/${f.v1}/diff?from=${f.v1}&to=${f.v2}`)
  assert.equal(diff.statusCode, 200, diff.body)
  assert.equal(diff.json().from.version, 1)
  assert.equal(diff.json().to.version, 2)
  assert.equal(diff.json().migrationAllowed, true)
  assert.ok(diff.json().changes.some((change) => change.key === 'triangles' && change.from === 2048 && change.to !== 2048))
  assert.ok(diff.json().changes.some((change) => change.key === 'hash' && change.from !== change.to))
  assert.ok(!diff.body.includes('workspace.sqlite'))
  const cross = await f.send('GET', `assets/${f.v1}/diff?from=${f.other}&to=${f.v2}`)
  assert.equal(cross.statusCode, 409)

  const workspace = await f.send('GET', 'workspace')
  const draft = workspace.json().draft
  draft.nodes = [node(f.v1, '迁移对象'), node(f.v1, '保留对象')]
  const saved = await f.send('PUT', 'draft', draft)
  assert.equal(saved.statusCode, 200, saved.body)
  const published = await f.send('POST', 'publish', { scene: draft.sceneId, revision: saved.json().revision })
  const release = published.json()
  const session = await f.app.inject({ method: 'POST', url: `/api/releases/${release.id}/session`, headers: { 'x-studio': '1' }, payload: { token: release.token } })
  const releaseCookie = session.cookies[0].name + '=' + session.cookies[0].value
  const migrated = await f.send('POST', `assets/${f.v1}/migrate`, { sceneId: draft.sceneId, revision: saved.json().revision, from: f.v1, to: f.v2, nodes: [draft.nodes[0].id] })
  assert.equal(migrated.statusCode, 200, migrated.body)
  assert.equal(migrated.json().revision, 2)
  assert.equal(migrated.json().nodes[0].assetVersionId, f.v2)
  assert.equal(migrated.json().nodes[1].assetVersionId, f.v1)
  const manifest = await f.app.inject({ method: 'GET', url: `/api/releases/${release.id}/manifest`, headers: { cookie: releaseCookie, 'x-studio': '1' } })
  assert.deepEqual(manifest.json().nodes.map((node) => node.assetVersionId), [f.v1, f.v1])
  const stale = await f.send('POST', `assets/${f.v1}/migrate`, { sceneId: draft.sceneId, revision: saved.json().revision, from: f.v1, to: f.v2, nodes: [draft.nodes[0].id] })
  assert.equal(stale.statusCode, 409)
  const after = await f.send('GET', 'workspace')
  assert.deepEqual(after.json().draft.nodes, migrated.json().nodes)
  const crossMigration = await f.send('POST', `assets/${f.v1}/migrate`, { sceneId: draft.sceneId, revision: 2, from: f.v1, to: f.other, nodes: [draft.nodes[0].id] })
  assert.equal(crossMigration.statusCode, 409)
  const empty = await f.send('POST', `assets/${f.v1}/migrate`, { sceneId: draft.sceneId, revision: 2, from: f.v1, to: f.v2, nodes: [] })
  assert.equal(empty.statusCode, 400)
  const audit = await f.send('GET', 'audit-logs')
  assert.ok(audit.json().some((entry) => entry.event === 'asset.migrate' && entry.result === 'success'))
})
