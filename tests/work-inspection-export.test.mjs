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
import { startTest } from '../apps/test-api/index.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

function legacySchema(db) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE name IN ('drafts','versions','releases','works','work_releases','work_release_resources','work_release_offline') ORDER BY name").all()
}
function count(dir, table) {
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  const result = db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
  db.close()
  return result
}

test('inspection export migration preserves version 14 resources and restores cleanly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-inspection-export-migration-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.sqlite')
  const backup = join(dir, 'version-14-backup.sqlite')
  const db = new DatabaseSync(file)
  for (let index = 1; index <= 14; index++) db.exec(readFileSync(join('apps/server/migrations', String(index).padStart(3, '0') + '.sql'), 'utf8'))
  const workId = randomUUID()
  const releaseId = randomUUID()
  db.prepare('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)').run(workId, 'owner', 0, '{}', 1)
  db.prepare('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)')
    .run(releaseId, workId, 'owner', 0, '{}', 'digest', Date.now() + 10000, 1)
  db.prepare('INSERT INTO work_release_resources(release,kind,parent,internal_id,public_id,version) VALUES (?,?,?,?,?,?)')
    .run(releaseId, 'scene', '', randomUUID(), 'scene-public', randomUUID())
  db.prepare('INSERT INTO work_release_offline(release,allowed) VALUES (?,1)').run(releaseId)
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
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 16)
    assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE name='work_release_inspection_export'").get())
    assert.deepEqual(legacySchema(migrated), before)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_resources').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_offline').get().n, 1)
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM work_release_inspection_export').get().n, 0)
    migrated.close()
  }
})

async function fixture(t) {
  const secret = randomUUID()
  process.env.TEST_KEY = secret
  const upstream = await startTest()
  t.after(async () => {
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
  })
  let dir
  const site = await floorFixture(t, (_app, settings) => { dir = settings.STORAGE }, { env: { TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: secret, POLL_MS: '2000' } })
  const { base, data, request, headers, a, b, c, sensor, key, work, releaseBody } = site
  a.bindings[0].externalDeviceId = 'A'
  a.bindings[0].fieldPath = '/metrics/temperature'
  a.bindings[0].threshold = 35
  a.bindings[0].rules = []
  a.bindings[0].fields[0].fieldPath = '/metrics/flowRate'
  a.bindings[1].externalDeviceId = 'C'
  a.bindings[1].fieldPath = '/metrics/tankLevel'
  a.bindings[1].title = '=SUM(1,2)'
  a.bindings[1].threshold = 30
  a.bindings[1].rules = []
  b.bindings[0].externalDeviceId = 'B'
  b.bindings[0].fieldPath = '/metrics/temperature'
  b.bindings[0].title = '二层机柜'
  b.bindings[0].threshold = -20
  b.bindings[0].rules = []
  const savedA = await data('PUT', 'draft', a, { 'If-Match': '"0"' })
  await data('PUT', 'draft', b, { 'If-Match': '"0"' })
  const aliasDb = new DatabaseSync(join(dir, 'workspace.sqlite'))
  aliasDb.prepare('UPDATE device_instances SET display_alias=? WHERE id=?').run('=SUM(1,2)', sensor)
  aliasDb.close()
  const created = await data('POST', 'works', { document: work })
  const path = 'works/' + created.id
  const body = releaseBody()
  body.audience.fields[key(a)] = ['value', 'field-0']
  async function publish(access = {}) {
    return data('POST', path + '/releases', { ...body, audience: { ...body.audience, ...access } })
  }
  async function open(release, area = 'work-releases') {
    const response = await fetch(base + '/api/' + area + '/' + release.id + '/session', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: release.token }),
    })
    assert.equal(response.status, 200, await response.text())
    return response.headers.get('set-cookie').split(';')[0]
  }
  async function get(release, resource, cookie, query = {}) {
    const search = new URLSearchParams(query).toString()
    const response = await fetch(base + '/api/work-releases/' + release.id + '/' + resource + (search ? '?' + search : ''), { headers: { ...headers, cookie } })
    const bytes = Buffer.from(await response.arrayBuffer())
    return { status: response.status, text: bytes.toString('utf8'), bytes, type: response.headers.get('content-type'), disposition: response.headers.get('content-disposition') }
  }
  async function putDevice(id, patch) {
    const response = await fetch(upstream.url + '/__test__/devices/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + secret }, body: JSON.stringify(patch),
    })
    assert.equal(response.status, 200)
  }
  return { ...site, dir, created, path, body, savedA, secret, upstream, publish, open, get, putDevice }
}

test('inspectionExport defaults to denial, rejects invalid grants atomically and is not copied from offline or works', async t => {
  const f = await fixture(t)
  const before = count(f.dir, 'work_releases')
  for (const inspectionExport of ['true', 1, null, []]) {
    const result = await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, inspectionExport } })
    assert.equal(result.statusCode, 400, result.body)
  }
  assert.equal(count(f.dir, 'work_releases'), before)
  assert.equal(count(f.dir, 'work_release_inspection_export'), 0)

  const denied = await f.publish()
  const deniedCookie = await f.open(denied)
  assert.equal((await f.get(denied, 'manifest', deniedCookie)).status, 200)
  assert.deepEqual(JSON.parse((await f.get(denied, 'capabilities', deniedCookie)).text), { inspectionExport: false })
  assert.equal((await f.get(denied, 'inspection-export.csv', deniedCookie)).status, 403)

  assert.equal((await f.request('POST', f.path + '/releases', { ...f.body, audience: { ...f.body.audience, offline: true } })).statusCode, 400)
  const singleWork = await f.data('POST', 'works', { document: newWork(f.a.sceneId) })
  const singleAudience = {
    scenes: { [f.a.sceneId]: 'floor-a' }, devices: { [f.key(f.a)]: 'rack-a' },
    fields: { [f.key(f.a)]: ['value', 'field-0'] }, offline: true,
  }
  const offline = await f.data('POST', 'works/' + singleWork.id + '/releases', { revision: 0, audience: singleAudience })
  const offlineCookie = await f.open(offline)
  assert.deepEqual(JSON.parse((await f.get(offline, 'capabilities', offlineCookie)).text), { inspectionExport: false })
  assert.equal((await f.get(offline, 'inspection-export.csv', offlineCookie)).status, 403)
  const offlineDownload = await fetch(f.base + '/api/work-releases/' + offline.id + '/offline', { method: 'POST', headers: { ...f.headers, cookie: offlineCookie } })
  assert.equal(offlineDownload.status, 200)
  assert.equal((await f.request('POST', 'works/' + singleWork.id + '/releases', { revision: 0, audience: { ...singleAudience, inspectionExport: true } })).statusCode, 400)

  const granted = await f.publish({ inspectionExport: true })
  const grantedCookie = await f.open(granted)
  assert.deepEqual(JSON.parse((await f.get(granted, 'capabilities', grantedCookie)).text), { inspectionExport: true })
  assert.equal((await f.get(granted, 'inspection-export.csv', grantedCookie)).status, 200)
  assert.equal((await f.request('POST', 'terminals', { release: granted.id, label: '屏幕', authorizedUntil: Date.now() + 60000 })).statusCode, 400)

  const copied = await f.data('POST', f.path + '/copies', { revision: 0 })
  const copiedRelease = await f.data('POST', 'works/' + copied.id + '/releases', f.body)
  const copiedCookie = await f.open(copiedRelease)
  assert.deepEqual(JSON.parse((await f.get(copiedRelease, 'capabilities', copiedCookie)).text), { inspectionExport: false })
  assert.equal((await f.get(copiedRelease, 'inspection-export.csv', copiedCookie)).status, 403)

  const legacy = await f.data('POST', 'publish', { scene: f.a.sceneId, revision: f.savedA.revision, days: 1 })
  const legacyCookie = await f.open(legacy, 'releases')
  const manifest = await fetch(f.base + '/api/releases/' + legacy.id + '/manifest', { headers: { ...f.headers, cookie: legacyCookie } })
  assert.equal(manifest.status, 200)
})

test('authorized CSV contains only current public multi-floor anomalies with safe filtering and escaping', async t => {
  const f = await fixture(t)
  await f.putDevice('B', { temperature: -12.5 })
  await f.putDevice('C', { tankLevel: 32.4 })
  await f.putDevice('A', { mode: 'missing-flow' })
  const release = await f.publish({ inspectionExport: true })
  const cookie = await f.open(release)
  const probeB = await f.data('POST', 'test', f.b.bindings[0])
  const [, publicView] = await f.snapshot(release)
  t.diagnostic('G4-2c1 B mapping ' + JSON.stringify(probeB))
  t.diagnostic('G4-2c1 public cards ' + JSON.stringify(publicView.cards))
  const first = await f.get(release, 'inspection-export.csv', cookie)
  assert.equal(first.status, 200, first.text)
  assert.match(first.type, /^text\/csv/)
  assert.match(first.disposition, /attachment/)
  assert.ok(first.text.startsWith('\uFEFF'))
  assert.match(first.text, /异常对象数","3/)
  assert.match(first.text, /异常指标数","3/)
  assert.match(first.text, /-12\.5/)
  assert.ok(first.text.includes("'=SUM(1,2)"))
  assert.match(first.text, /位置未配置/)
  assert.match(first.text, /无数据/)
  assert.match(first.text, /采集时间","接收时间/)
  assert.match(first.text, /非服务端确认或正式验收/)
  for (const forbidden of [f.a.sceneId, f.b.sceneId, f.c.sceneId, f.key(f.a), f.key(f.b), f.key(f.c), f.sensor,
    f.a.bindings[0].id, f.a.bindings[1].id, f.b.bindings[0].id, f.upstream.url, f.secret, release.token,
    'sourceVersion', 'fieldPath', '/metrics/', 'privateNote', '内部备用设备']) {
    assert.equal(first.text.includes(forbidden), false, 'CSV 含敏感内容 ' + forbidden)
  }

  const searched = await f.get(release, 'inspection-export.csv', cookie, { query: '列头柜' })
  assert.match(searched.text, /异常对象数","2/)
  assert.equal(searched.text.includes('=SUM(1,2)'), false)
  const floor = await f.get(release, 'inspection-export.csv', cookie, { scene: 'floor-b' })
  assert.match(floor.text, /异常对象数","1/)
  assert.match(floor.text, /-12\.5/)
  const noModel = await f.get(release, 'inspection-export.csv', cookie, { device: 'duct' })
  assert.match(noModel.text, /位置未配置/)
  assert.ok(noModel.text.includes("'=SUM(1,2)"))
  const reset = await f.get(release, 'inspection-export.csv', cookie)
  assert.match(reset.text, /异常对象数","3/)
  const noMatch = await f.get(release, 'inspection-export.csv', cookie, { query: '不存在' })
  assert.match(noMatch.text, /异常对象数","0/)
  assert.match(noMatch.text, /当前范围无异常/)

  await f.putDevice('A', { mode: 'limited' })
  await delay(2200)
  const missing = await f.get(release, 'inspection-export.csv', cookie)
  assert.equal(missing.status, 200)
  assert.match(missing.text, /过期/)
  assert.match(missing.text, /无数据/)
  assert.equal(missing.text.includes('24.1'), false)

  await f.putDevice('B', { temperature: -30 })
  await f.putDevice('C', { tankLevel: 20 })
  await f.putDevice('A', { mode: 'ok' })
  let recovered = false
  const recoveryDeadline = Date.now() + 10000
  while (Date.now() < recoveryDeadline && !recovered) {
    const telemetry = await f.get(release, 'telemetry', cookie)
    const readings = telemetry.status === 200 ? JSON.parse(telemetry.text) : {}
    recovered = readings['rack-a']?.quality === 'live' && readings['rack-a']?.value === 24.1 &&
      readings['rack-b']?.quality === 'live' && readings['rack-b']?.value === -30 && readings.duct?.quality === 'live' && readings.duct?.value === 20
    if (!recovered) await delay(250)
  }
  assert.equal(recovered, true, '真实上游未在退避后恢复')
  const empty = await f.get(release, 'inspection-export.csv', cookie)
  assert.match(empty.text, /异常对象数","0/)
  assert.match(empty.text, /异常指标数","0/)
  assert.match(empty.text, /空间路径","对象","指标/)
})

test('scope, cross-release, revoked, expired and unauthorized requests are denied without changing existing reads', async t => {
  const f = await fixture(t)
  const first = await f.publish({ inspectionExport: true })
  const second = await f.publish({ inspectionExport: true })
  const firstCookie = await f.open(first)
  const secondCookie = await f.open(second)
  assert.equal((await f.get(second, 'inspection-export.csv', firstCookie)).status, 403)
  for (const [query, expected] of [
    [{ scene: 'hidden' }, 403], [{ device: 'internal' }, 403],
    [{ scene: 'floor-b', device: 'rack-a' }, 400], [{ scene: 'floor-a', device: 'duct' }, 400],
    [{ fields: '/metrics/temperature' }, 400], [{ history: 'day' }, 400], [{ 'query[x]': 'y' }, 400],
    [{ query: 'x'.repeat(81) }, 400],
  ]) {
    assert.equal((await f.get(first, 'inspection-export.csv', firstCookie, query)).status, expected, JSON.stringify(query))
  }
  assert.equal((await f.request('DELETE', 'work-releases/' + second.id)).statusCode, 200)
  assert.equal((await f.get(second, 'inspection-export.csv', secondCookie)).status, 403)
  const db = new DatabaseSync(join(f.dir, 'workspace.sqlite'))
  db.prepare('UPDATE work_releases SET expires=? WHERE id=?').run(Date.now() - 1000, first.id)
  db.close()
  assert.equal((await f.get(first, 'inspection-export.csv', firstCookie)).status, 403)
})

test('an in-flight upstream read rechecks revoke before releasing CSV', { timeout: 15000 }, async t => {
  const f = await fixture(t)
  const release = await f.publish({ inspectionExport: true })
  const cookie = await f.open(release)
  await f.putDevice('A', { mode: 'slow' })
  const pending = f.get(release, 'inspection-export.csv', cookie)
  const deadline = Date.now() + 3000
  while (!f.upstream.calls.length && Date.now() < deadline) await delay(50)
  assert.ok(f.upstream.calls.length > 0, '上游请求未开始')
  assert.equal((await f.request('DELETE', 'work-releases/' + release.id)).statusCode, 200)
  const result = await pending
  assert.equal(result.status, 403)
  assert.doesNotMatch(result.text, /空间路径","对象","指标/)
})
