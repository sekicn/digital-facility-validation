import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { openStore } from '../apps/server/store.mjs'
import { floorFixture } from './work-multiscene-fixture.mjs'
import { startHistorySource, defaultHistorySamples } from './history-source.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

const baseQuery = {
  device: 'rack-a', metric: 'metric-1',
  from: '2027-01-01T00:00:00.000Z', to: '2027-01-01T04:00:00.000Z',
  timeZone: 'Asia/Shanghai', intervalSeconds: '3600', aggregation: 'avg',
}
function legacySchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works','work_releases','work_release_resources','work_release_offline','work_release_inspection_export','work_release_alert_events','work_release_event_sources') ORDER BY name").all()
}
function count(dir, table) {
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  const result = db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
  db.close()
  return result
}

test('history migration preserves version 16 resources and restores cleanly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-history-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-16-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 16; index++) db.exec(readFileSync(join('apps/server/migrations', String(index).padStart(3, '0') + '.sql'), 'utf8'))
  const workId = randomUUID()
  const releaseId = randomUUID()
  const sourceId = randomUUID()
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)').run(workId, 'owner', 0, '{}', 1)
  db.prepare('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(releaseId, workId, 'owner', 0, '{}', 'digest', Date.now() + 10000, 1)
  db.prepare('INSERT INTO work_release_resources(release,kind,parent,internal_id,public_id,version) VALUES (?,?,?,?,?,?)')
    .run(releaseId, 'scene', '', randomUUID(), 'scene-public', randomUUID())
  db.prepare('INSERT INTO work_release_offline(release,allowed) VALUES (?,1)').run(releaseId)
  db.prepare('INSERT INTO work_release_inspection_export(release,allowed) VALUES (?,1)').run(releaseId)
  db.prepare('INSERT INTO work_release_alert_events(release,allowed) VALUES (?,1)').run(releaseId)
  db.prepare('INSERT INTO work_release_event_sources(release,source,public_id) VALUES (?,?,?)').run(releaseId, sourceId, 'source-1')
  db.prepare('INSERT INTO sources(id,endpoint,label,mode,period,requires_secret,protocol) VALUES (?,?,?,?,?,?,?)')
    .run(sourceId, 'http://127.0.0.1:5000/devices', '旧来源', 'collection', 2000, 0, 'rest')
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
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_history'").get())
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_history_sources'").get())
    assert.equal(migrated.prepare('SELECT history_endpoint FROM sources WHERE id=?').get(sourceId).history_endpoint, null)
    assert.deepEqual(legacySchema(migrated), before)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_resources').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_offline').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_inspection_export').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_alert_events').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_event_sources').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_history').get().n, 0)
    migrated.close()
  }
})

async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startHistorySource()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  const liveEndpoint = upstream.url + '/live/devices'
  const historyEndpoint = upstream.url + '/history'
  const alternateEndpoint = upstream.url + '/alternate/devices'
  const rules = [liveEndpoint, alternateEndpoint, historyEndpoint].map(endpoint => ({ endpoint, mode: 'collection', protocol: 'rest', addresses: ['127.0.0.1'] }))
  let dir
  const site = await floorFixture(t, (_app, settings) => { dir = settings.STORAGE }, {
    env: {
      TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret, POLL_MS: '2000',
      REST_ALLOWLIST: JSON.stringify(rules), SOURCE_MASTER_KEY: randomBytes(32).toString('base64'),
    },
  })
  const sourceId = (await site.data('POST', 'sources', {
    endpoint: liveEndpoint, mode: 'collection', protocol: 'rest', label: '历史测试来源', period: 2000, required: true, historyEndpoint,
  })).id
  assert.equal((await site.request('PUT', 'sources/' + sourceId + '/secret', { secret })).statusCode, 204)
  const { a, b } = site
  for (const binding of [...a.bindings, ...b.bindings]) binding.sourceVersion = sourceId
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 35
  a.bindings[0].rules = []
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].valueType = 'string'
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
  async function get(release, resource, cookie, query = {}) {
    const search = new URLSearchParams(query).toString()
    const response = await fetch(site.base + '/api/work-releases/' + release.id + '/' + resource + (search ? '?' + search : ''), { headers: { ...site.headers, cookie } })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: response.status, body, text }
  }
  const history = (release, cookie, overrides = {}) => {
    const query = { ...baseQuery, ...overrides }
    for (const key of Object.keys(query)) if (query[key] === undefined) delete query[key]
    return get(release, 'history', cookie, query)
  }
  return { ...site, dir, secret, upstream, path, body, savedA, sourceId, liveEndpoint, historyEndpoint, alternateEndpoint, publish, open, get, history }
}

test('history defaults to denial while authorized real samples, immutable releases and copies preserve boundaries', async t => {
  const f = await fixture(t)
  const denied = await f.publish({})
  const deniedCookie = await f.open(denied)
  assert.deepEqual((await f.get(denied, 'history/capability', deniedCookie)).body, { available: false })
  assert.equal((await f.history(denied, deniedCookie)).status, 403)

  const release = await f.publish({ history: true })
  const cookie = await f.open(release)
  assert.deepEqual((await f.get(release, 'history/capability', cookie)).body, { available: true })
  const result = await f.history(release, cookie)
  assert.equal(result.status, 200, result.text)
  assert.equal(result.body.schema, 'work-history@1')
  assert.equal(result.body.status, 'ok')
  assert.equal(result.body.deviceRef, 'rack-a')
  assert.equal(result.body.metricRef, 'metric-1')
  assert.equal(result.body.unit, '°C')
  assert.equal(result.body.intervalSeconds, 3600)
  assert.equal(result.body.timeZone, 'Asia/Shanghai')
  assert.equal(result.body.aggregation, 'avg')
  assert.deepEqual(result.body.points.map(point => point.value), [15, 20, null, 40])
  assert.deepEqual(result.body.points.map(point => point.sampleCount), [2, 1, 0, 1])
  assert.equal(result.body.sampleCount, 4)
  assert.equal(result.body.completeBuckets, 3)
  assert.equal(result.body.completeness, 0.75)
  assert.equal(result.body.source.source, 'source-1')
  assert.equal(result.body.source.quality, 'live')
  assert.ok(Date.parse(result.body.source.lastSuccessAt))
  t.diagnostic('G4-4a public history response ' + JSON.stringify(result.body))
  t.diagnostic('G4-4a approved upstream query ' + JSON.stringify(f.upstream.historyCalls[0]))
  assert.equal(f.upstream.historyCalls[0].deviceId, 'A')
  assert.equal(f.upstream.historyCalls[0].fieldPath, '/metrics/temperature')
  assert.equal(f.upstream.historyCalls[0].from, baseQuery.from)
  assert.equal(f.upstream.historyCalls[0].to, baseQuery.to)
  assert.equal(f.upstream.historyCalls[0].intervalSeconds, '3600')
  assert.equal(f.upstream.historyCalls[0].aggregation, 'avg')
  for (const forbidden of [f.a.sceneId, f.b.sceneId, f.sourceId, f.upstream.url, f.secret, release.token,
    'privateNote', 'sourceVersion', 'fieldPath', '/metrics/', f.a.bindings[0].id]) {
    assert.equal(result.text.includes(forbidden), false, '历史响应含敏感内容 ' + forbidden)
  }
  const telemetry = await f.get(release, 'telemetry', cookie)
  assert.equal(telemetry.status, 200)
  assert.equal(telemetry.body['rack-b'].value, 66.9)
  assert.equal(telemetry.body['rack-b'].status, 'critical')

  f.a.bindings[0].fieldPath = '/metrics/humidity'
  f.a.revision = f.savedA.revision
  await f.data('PUT', 'draft', f.a, { 'If-Match': '"1"' })
  const second = await f.publish({ history: true })
  const secondCookie = await f.open(second)
  const newer = await f.history(second, secondCookie)
  assert.equal(newer.status, 200, newer.text)
  assert.equal(newer.body.status, 'empty')
  assert.equal(f.upstream.historyCalls.at(-1).fieldPath, '/metrics/humidity')
  const frozen = await f.history(release, cookie)
  assert.equal(frozen.body.status, 'ok')
  assert.equal(f.upstream.historyCalls.at(-1).fieldPath, '/metrics/temperature')

  const copied = await f.data('POST', f.path + '/copies', { revision: 0 })
  const copiedRelease = await f.data('POST', 'works/' + copied.id + '/releases', f.body)
  const copiedCookie = await f.open(copiedRelease)
  assert.deepEqual((await f.get(copiedRelease, 'history/capability', copiedCookie)).body, { available: false })
  assert.equal((await f.history(copiedRelease, copiedCookie)).status, 403)
  const singleWork = await f.data('POST', 'works', { document: newWork(f.a.sceneId) })
  const single = await f.request('POST', 'works/' + singleWork.id + '/releases', {
    revision: 0,
    audience: {
      scenes: { [f.a.sceneId]: 'floor-a' }, devices: { [f.key(f.a)]: 'rack-a' },
      fields: { [f.key(f.a)]: ['value', 'field-0'] }, history: true,
    },
  })
  assert.equal(single.statusCode, 400)
})

test('invalid grants and missing explicit history configuration fail atomically and remain unavailable', async t => {
  const f = await fixture(t)
  const before = count(f.dir, 'work_releases')
  for (const history of ['true', 1, null, []]) {
    const result = await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, history } })
    assert.equal(result.statusCode, 400, result.body)
  }
  assert.equal(count(f.dir, 'work_releases'), before)
  const release = await f.publish({ history: true })
  const cookie = await f.open(release)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE sources SET history_endpoint=NULL WHERE id=?').run(f.sourceId)
  db.close()
  assert.deepEqual((await f.get(release, 'history/capability', cookie)).body, { available: false })
  const unavailable = await f.history(release, cookie)
  assert.equal(unavailable.status, 200, unavailable.text)
  assert.equal(unavailable.body.status, 'unavailable')
  assert.equal(unavailable.body.source.quality, 'unavailable')
  assert.deepEqual(unavailable.body.points, [])
  assert.equal((await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, history: true } })).statusCode, 400)
  assert.equal(count(f.dir, 'work_releases'), before + 1)
  const deniedSource = await f.request('POST', 'sources', {
    endpoint: f.alternateEndpoint, mode: 'collection', protocol: 'rest', label: '未批准历史端点', period: 2000, required: false,
    historyEndpoint: f.upstream.url + '/unapproved-history',
  })
  assert.equal(deniedSource.statusCode, 403)
})

test('history validates release scope, metric type, cross-release sessions, revoke, expiry and old Scene compatibility', async t => {
  const f = await fixture(t)
  const first = await f.publish({ history: true })
  const second = await f.publish({ history: true })
  const firstCookie = await f.open(first)
  const secondCookie = await f.open(second)
  assert.equal((await f.history(second, firstCookie)).status, 403)
  for (const [overrides, expected] of [
    [{ unknown: 'x' }, 400], [{ metric: undefined }, 400], [{ device: 'internal' }, 403],
    [{ metric: 'metric-9' }, 403], [{ device: 'duct' }, 400], [{ to: baseQuery.from }, 400],
    [{ timeZone: 'Invalid/Timezone' }, 400], [{ aggregation: 'raw' }, 400],
  ]) {
    const result = await f.history(first, firstCookie, overrides)
    assert.equal(result.status, expected, JSON.stringify(overrides) + ' ' + result.text)
  }
  const legacy = await f.data('POST', 'publish', { scene: f.b.sceneId, revision: 1, days: 1 })
  const legacyCookie = await f.open(legacy, 'releases')
  const legacyManifest = await fetch(f.base + '/api/releases/' + legacy.id + '/manifest', { headers: { ...f.headers, cookie: legacyCookie } })
  assert.equal(legacyManifest.status, 200)
  assert.equal((await f.request('DELETE', 'work-releases/' + second.id)).statusCode, 200)
  assert.equal((await f.history(second, secondCookie)).status, 403)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, first.id)
  db.close()
  assert.equal((await f.history(first, firstCookie)).status, 403)
})

test('empty, disconnect, recovery, missing payload and invalid values remain distinct', async t => {
  const f = await fixture(t)
  await f.upstream.patch({ samples: [] })
  const release = await f.publish({ history: true })
  const cookie = await f.open(release)
  const empty = await f.history(release, cookie)
  assert.equal(empty.status, 200, empty.text)
  assert.equal(empty.body.status, 'empty')
  assert.equal(empty.body.sampleCount, 0)
  assert.equal(empty.body.completeBuckets, 0)
  assert.equal(empty.body.completeness, 0)
  assert.equal(empty.body.points.length, 4)
  assert.ok(empty.body.points.every(point => point.value === null))
  const syncedAt = empty.body.source.lastSuccessAt
  assert.ok(Date.parse(syncedAt))
  for (const mode of ['limited', 'offline']) {
    await f.upstream.patch({ mode })
    const stale = await f.history(release, cookie)
    assert.equal(stale.status, 200, stale.text)
    assert.equal(stale.body.status, 'stale')
    assert.equal(stale.body.source.quality, 'stale')
    assert.equal(stale.body.source.lastSuccessAt, syncedAt)
    assert.deepEqual(stale.body.points, [])
  }
  await f.upstream.patch({ mode: 'ok', samples: defaultHistorySamples() })
  assert.equal((await f.history(release, cookie)).body.status, 'ok')
  await f.upstream.patch({ mode: 'invalid' })
  assert.equal((await f.history(release, cookie)).status, 502)
  await f.upstream.patch({ mode: 'ok', includeSamples: false })
  const unavailable = await f.history(release, cookie)
  assert.equal(unavailable.status, 200, unavailable.text)
  assert.equal(unavailable.body.status, 'unavailable')
  assert.equal(unavailable.body.source.quality, 'unavailable')
  assert.deepEqual(unavailable.body.points, [])
})

test('late history responses cannot overwrite newer reads or survive revoke', { timeout: 20000 }, async t => {
  const f = await fixture(t)
  const release = await f.publish({ history: true })
  const cookie = await f.open(release)
  const before = f.upstream.historyCalls.length
  await f.upstream.patch({ delayMs: 1000 })
  const older = f.history(release, cookie)
  while (f.upstream.historyCalls.length === before) await delay(25)
  const samples = defaultHistorySamples()
  samples[0].value = 11
  await f.upstream.patch({ delayMs: 0, samples })
  const newer = await f.history(release, cookie)
  assert.equal(newer.status, 200, newer.text)
  assert.equal(newer.body.points[0].value, 15.5)
  assert.equal((await older).status, 409)

  const beforeRevoke = f.upstream.historyCalls.length
  await f.upstream.patch({ delayMs: 1000 })
  const pending = f.history(release, cookie)
  while (f.upstream.historyCalls.length === beforeRevoke) await delay(25)
  assert.equal((await f.request('DELETE', 'work-releases/' + release.id)).statusCode, 200)
  assert.equal((await pending).status, 403)

  const expiring = await f.publish({ history: true })
  const expiringCookie = await f.open(expiring)
  const beforeExpiry = f.upstream.historyCalls.length
  const expiringRead = f.history(expiring, expiringCookie)
  while (f.upstream.historyCalls.length === beforeExpiry) await delay(25)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, expiring.id)
  db.close()
  assert.equal((await expiringRead).status, 403)
})

test('history applies the shared five-second upstream timeout without returning old samples', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const release = await f.publish({ history: true })
  const cookie = await f.open(release)
  const live = await f.history(release, cookie)
  assert.equal(live.body.status, 'ok')
  await f.upstream.patch({ delayMs: 5100 })
  const started = Date.now()
  const stale = await f.history(release, cookie)
  assert.equal(stale.status, 200, stale.text)
  assert.equal(stale.body.status, 'stale')
  assert.equal(stale.body.source.lastSuccessAt, live.body.source.lastSuccessAt)
  assert.deepEqual(stale.body.points, [])
  assert.ok(Date.now() - started >= 4800 && Date.now() - started < 7000)
})
