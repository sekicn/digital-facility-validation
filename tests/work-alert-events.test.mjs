import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { openStore } from '../apps/server/store.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startAlertEventSource } from './alert-event-source.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

function legacySchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works','work_releases','work_release_resources','work_release_offline','work_release_inspection_export') ORDER BY name").all()
}
function count(dir, table) {
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  const result = db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
  db.close()
  return result
}

test('alert event migration preserves version 15 resources and restores cleanly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-alert-events-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-15-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 15; index++) db.exec(readFileSync(join('apps/server/migrations', String(index).padStart(3, '0') + '.sql'), 'utf8'))
  const workId = randomUUID()
  const releaseId = randomUUID()
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)').run(workId, 'owner', 0, '{}', 1)
  db.prepare('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(releaseId, workId, 'owner', 0, '{}', 'digest', Date.now() + 10000, 1)
  db.prepare('INSERT INTO work_release_resources(release,kind,parent,internal_id,public_id,version) VALUES (?,?,?,?,?,?)')
    .run(releaseId, 'scene', '', randomUUID(), 'scene-public', randomUUID())
  db.prepare('INSERT INTO work_release_offline(release,allowed) VALUES (?,1)').run(releaseId)
  db.prepare('INSERT INTO work_release_inspection_export(release,allowed) VALUES (?,1)').run(releaseId)
  const before = legacySchema(db)
  db.close()
  copyFileSync(file, backup)
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      rmSync(file + '-wal', { force: true })
      rmSync(file + '-shm', { force: true })
      copyFileSync(backup, file)
    }
    const store = openStore(dir)
    store.close()
    const migrated = new DatabaseSync(file)
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 17)
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_alert_events'").get())
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_event_sources'").get())
    assert.deepEqual(legacySchema(migrated), before)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_resources').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_offline').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_inspection_export').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_alert_events').get().n, 0)
    migrated.close()
  }
})

async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startAlertEventSource()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  let dir
  const site = await floorFixture(t, (_app, settings) => {
    dir = settings.STORAGE
    if (process.env.G4_3A_DEBUG) _app.addHook('onError', async (_req, _res, error) => { console.log('G4-3a error', error.stack) })
  }, { env: { TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret, POLL_MS: '2000' } })
  const { a, b } = site
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 35
  a.bindings[0].rules = []
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].threshold = 30
  a.bindings[1].rules = []
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].threshold = 35
  b.bindings[0].rules = []
  const savedA = await site.data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await site.data('PUT', 'draft', b, { 'If-Match': '"0"' })
  const created = await site.data('POST', 'works', { document: site.work })
  const path = 'works/' + created.id
  const body = site.releaseBody()
  body.audience.fields[site.key(a)] = ['value', 'field-0']
  const publish = access => site.data('POST', path + '/releases', { ...body, audience: { ...body.audience, ...access } })
  async function open(release, area = 'work-releases') {
    const response = await fetch(site.base + '/api/' + area + '/' + release.id + '/session', {
      method: 'POST', headers: { ...site.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: release.token }),
    })
    assert.equal(response.status, 200, await response.text())
    return response.headers.get('set-cookie').split(';')[0]
  }
  async function get(release, resource, cookie, query = '') {
    const response = await fetch(site.base + '/api/work-releases/' + release.id + '/' + resource + query, { headers: { ...site.headers, cookie } })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: response.status, body, text }
  }
  return { ...site, dir, secret, upstream, path, body, savedA, publish, open, get }
}

test('alertEvents defaults to denial and authorized events preserve public identity, independent events and locations', async t => {
  const f = await fixture(t)
  const denied = await f.publish({})
  const deniedCookie = await f.open(denied)
  assert.equal((await f.get(denied, 'manifest', deniedCookie)).status, 200)
  assert.deepEqual((await f.get(denied, 'alert-events/capability', deniedCookie)).body, { available: false })
  assert.equal((await f.get(denied, 'alert-events', deniedCookie)).status, 403)

  const release = await f.publish({ alertEvents: true })
  const cookie = await f.open(release)
  assert.deepEqual((await f.get(release, 'alert-events/capability', cookie)).body, { available: true })
  const result = await f.get(release, 'alert-events', cookie)
  assert.equal(result.status, 200, result.text)
  assert.equal(result.body.schema, 'work-alert-events@1')
  assert.equal(result.body.deviceCount, 3)
  assert.equal(result.body.eventCount, 4)
  assert.deepEqual(result.body.events.map(event => event.key), ['c-1', 'b-1', 'a-2', 'a-1'])
  assert.equal(result.body.events.filter(event => event.deviceRef === 'rack-a').length, 2)
  assert.equal(result.body.events[0].location.label, '位置未配置')
  assert.equal(result.body.events[1].location.sceneRef, 'floor-b')
  assert.equal(result.body.sources[0].source, 'source-1')
  assert.equal(result.body.sources[0].quality, 'live')
  assert.ok(Date.parse(result.body.sources[0].lastSuccessAt))
  assert.equal(result.body.events.every(event => event.state === 'active'), true)
  const telemetry = await f.get(release, 'telemetry', cookie)
  assert.equal(telemetry.status, 200)
  assert.equal(telemetry.body['rack-b'].value, 66.9)
  assert.equal(telemetry.body['rack-b'].status, 'critical')
  assert.equal(telemetry.body['rack-a'].fields[0].value, 128)
  for (const forbidden of [f.a.sceneId, f.b.sceneId, f.c.sceneId, f.key(f.a), f.key(f.b), f.key(f.c), f.sensor,
    f.a.bindings[0].id, f.b.bindings[0].id, f.upstream.url, f.secret, release.token, 'private-device', 'privateNote', 'sourceVersion', 'fieldPath', '/metrics/']) {
    assert.equal(result.text.includes(forbidden), false, '事件响应含敏感内容 ' + forbidden)
  }

  const copied = await f.data('POST', f.path + '/copies', { revision: 0 })
  const copiedRelease = await f.data('POST', 'works/' + copied.id + '/releases', f.body)
  const copiedCookie = await f.open(copiedRelease)
  assert.deepEqual((await f.get(copiedRelease, 'alert-events/capability', copiedCookie)).body, { available: false })
  assert.equal((await f.get(copiedRelease, 'alert-events', copiedCookie)).status, 403)

  const singleWork = await f.data('POST', 'works', { document: newWork(f.a.sceneId) })
  const single = await f.request('POST', 'works/' + singleWork.id + '/releases', {
    revision: 0,
    audience: {
      scenes: { [f.a.sceneId]: 'floor-a' }, devices: { [f.key(f.a)]: 'rack-a' },
      fields: { [f.key(f.a)]: ['value', 'field-0'] }, alertEvents: true,
    },
  })
  assert.equal(single.statusCode, 400)

  const before = count(f.dir, 'work_releases')
  const invalid = await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, alertEvents: 'true' } })
  assert.equal(invalid.statusCode, 400)
  f.a.bindings[0].sourceVersion = null
  f.a.revision = f.savedA.revision
  await f.data('PUT', 'draft', f.a, { 'If-Match': '"1"' })
  const noSource = await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, alertEvents: true } })
  assert.equal(noSource.statusCode, 400)
  assert.equal(count(f.dir, 'work_releases'), before)
  assert.equal(count(f.dir, 'work_release_alert_events'), 1)

  const legacy = await f.data('POST', 'publish', { scene: f.b.sceneId, revision: 1, days: 1 })
  const legacyCookie = await f.open(legacy, 'releases')
  const legacyManifest = await fetch(f.base + '/api/releases/' + legacy.id + '/manifest', { headers: { ...f.headers, cookie: legacyCookie } })
  assert.equal(legacyManifest.status, 200)
})

test('invalid input, cross-release, revoke, expiry and arbitrary scopes are rejected', async t => {
  const f = await fixture(t)
  const first = await f.publish({ alertEvents: true })
  const second = await f.publish({ alertEvents: true })
  const firstCookie = await f.open(first)
  const secondCookie = await f.open(second)
  assert.equal((await f.get(second, 'alert-events', firstCookie)).status, 403)
  for (const query of ['?history=day', '?device=rack-a', '?fields=/metrics/temperature']) {
    assert.equal((await f.get(first, 'alert-events', firstCookie, query)).status, 400)
  }
  await f.upstream.patch({ mode: 'invalid' })
  const invalid = await f.get(first, 'alert-events', firstCookie)
  assert.equal(invalid.status, 502)
  await f.upstream.patch({ mode: 'ok' })
  assert.equal((await f.get(first, 'alert-events', firstCookie)).status, 200)
  assert.equal((await f.request('DELETE', 'work-releases/' + second.id)).statusCode, 200)
  assert.equal((await f.get(second, 'alert-events', secondCookie)).status, 403)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, first.id)
  db.close()
  assert.equal((await f.get(first, 'alert-events', firstCookie)).status, 403)
})

test('disconnect preserves only proven active events, recovery updates clears and late responses never overwrite newer state', { timeout: 20000 }, async t => {
  const f = await fixture(t)
  const release = await f.publish({ alertEvents: true })
  const cookie = await f.open(release)
  const live = await f.get(release, 'alert-events', cookie)
  assert.equal(live.status, 200)
  const lastSuccessAt = live.body.sources[0].lastSuccessAt
  await f.upstream.patch({ mode: 'limited' })
  const stale = await f.get(release, 'alert-events', cookie)
  assert.equal(stale.status, 200)
  assert.equal(stale.body.sources[0].quality, 'stale')
  assert.equal(stale.body.sources[0].lastSuccessAt, lastSuccessAt)
  assert.deepEqual(stale.body.events, live.body.events)
  assert.equal(stale.body.eventCount, 4)
  assert.equal(stale.body.deviceCount, 3)

  await f.upstream.patch({ mode: 'ok', events: [
    { key: 'a-1', deviceId: 'A', occurredAt: '2026-12-31T23:50:00.000Z', changedAt: '2026-12-31T23:55:00.000Z', severity: 'critical', state: 'active' },
    { key: 'a-2', deviceId: 'A', occurredAt: '2026-12-31T23:51:00.000Z', changedAt: '2026-12-31T23:56:00.000Z', severity: 'warning', state: 'cleared' },
  ] })
  const recovered = await f.get(release, 'alert-events', cookie)
  assert.equal(recovered.body.sources[0].quality, 'live')
  assert.equal(recovered.body.eventCount, 1)
  assert.deepEqual(recovered.body.events.map(event => event.key), ['a-1'])

  const beforeDelay = f.upstream.calls.length
  await f.upstream.patch({ delayMs: 1000 })
  const older = f.get(release, 'alert-events', cookie)
  while (f.upstream.calls.length === beforeDelay) await delay(25)
  await f.upstream.patch({ delayMs: 0, events: [
    { key: 'a-3', deviceId: 'A', occurredAt: '2026-12-31T23:50:00.000Z', changedAt: '2026-12-31T23:59:00.000Z', severity: 'info', state: 'active' },
  ] })
  const newer = await f.get(release, 'alert-events', cookie)
  assert.equal(newer.status, 200)
  assert.deepEqual(newer.body.events.map(event => event.key), ['a-3'])
  const late = await older
  assert.equal(late.status, 409)
  assert.doesNotMatch(late.text, /a-3/)

  const beforeRevoke = f.upstream.calls.length
  await f.upstream.patch({ delayMs: 1000 })
  const pending = f.get(release, 'alert-events', cookie)
  while (f.upstream.calls.length === beforeRevoke) await delay(25)
  assert.equal((await f.request('DELETE', 'work-releases/' + release.id)).statusCode, 200)
  assert.equal((await pending).status, 403)
})

test('a source without event payload is explicitly unavailable without inventing events', async t => {
  const f = await fixture(t)
  await f.upstream.patch({ includeEvents: false })
  const release = await f.publish({ alertEvents: true })
  const cookie = await f.open(release)
  assert.deepEqual((await f.get(release, 'alert-events/capability', cookie)).body, { available: true })
  const result = await f.get(release, 'alert-events', cookie)
  assert.equal(result.status, 200)
  assert.equal(result.body.sources[0].quality, 'unavailable')
  assert.equal(result.body.sources[0].lastSuccessAt, null)
  assert.equal(result.body.deviceCount, 0)
  assert.equal(result.body.eventCount, 0)
  assert.deepEqual(result.body.events, [])
})
