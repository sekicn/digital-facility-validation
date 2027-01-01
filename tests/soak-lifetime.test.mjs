import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import {
  buildSoakEvents, validateSoakSchedule, createContinuityTracker,
} from '../scripts/soak-plan.mjs'
import { loopFixture } from './terminal-loop-fixture.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

const planModule = await import('../scripts/soak-plan.mjs')
const serverSource = readFileSync(new URL('../apps/server/index.mjs', import.meta.url), 'utf8')
const soakSource = readFileSync(new URL('../scripts/soak-terminal.mjs', import.meta.url), 'utf8')

test('full schedule rejects a missing required sample and incomplete sample history', () => {
  const plan = buildSoakEvents({ mode: 'full', durationMs: 86400000, sampleMs: 900000 })
  assert.throws(() => validateSoakSchedule(plan.events.filter(event => event.id !== 'sample-900000'), plan), /缺少采样/)
  assert.equal(typeof planModule.assertNoMissedSamples, 'function')
  const expected = plan.events.filter(event => event.id.startsWith('sample-')).map(event => ({ scheduleAtMs: event.at }))
  assert.doesNotThrow(() => planModule.assertNoMissedSamples(expected, plan, true))
  assert.throws(() => planModule.assertNoMissedSamples(expected.slice(0, -1), plan, true), /缺少采样/)
  assert.throws(() => planModule.assertNoMissedSamples([expected[0], expected[2]], plan), /缺少采样/)
})

test('continuity resume reads nested numeric heartbeat and rejects legacy, invalid, rollback and full recovery', () => {
  let now = 100000
  const pilot = createContinuityTracker({ mode: 'pilot', maxGapMs: 15000, now: () => now })
  const resumed = pilot.resume({ continuity: { lastHeartbeatAt: 70000 }, updatedAt: 'not-a-date' })
  assert.deepEqual(resumed, { recoveredFromCheckpoint: true, recoveryGapMs: 30000 })
  assert.equal(pilot.snapshot().recoveredFromCheckpoint, true)
  for (const previous of [
    { lastHeartbeatAt: 70000, updatedAt: new Date(70000).toISOString() },
    { continuity: { lastHeartbeatAt: '70000' } },
    { continuity: { lastHeartbeatAt: NaN } },
    { continuity: {} },
  ]) assert.throws(() => createContinuityTracker({ mode: 'pilot', now: () => now }).resume(previous), /检查点无效/)
  assert.throws(() => createContinuityTracker({ mode: 'pilot', now: () => now }).resume({ continuity: { lastHeartbeatAt: now + 1 } }), /回拨/)
  const full = createContinuityTracker({ mode: 'full', maxGapMs: 15000, now: () => now })
  assert.throws(() => full.resume({ continuity: { lastHeartbeatAt: now - 1 } }), /禁止跨进程恢复/)
})

test('soak script refreshes owner login and binds terminals to the published release under test', () => {
  assert.match(serverSource, /until:\s*Date\.now\(\)\s*\+\s*1800000/)
  assert.match(serverSource, /maxAge:\s*1800/)
  assert.match(soakSource, /releaseDays:\s*full \? 2 : 1/)
  assert.match(soakSource, /async function renewAuthorization\(\) \{\s*await fixture\.login\(\)/)
  assert.match(soakSource, /async function revokeCurrent\(\) \{\s*await fixture\.login\(\)/)
  assert.match(soakSource, /async function expireAnother\(\) \{\s*await fixture\.login\(\)/)
  assert.match(soakSource, /fixture\.issue\(mode === 'full' \? Date\.now\(\) \+ 7200000 : Date\.now\(\) \+ 35000, fixture\.release\.id\)/)
  assert.match(soakSource, /fixture\.issue\(Date\.now\(\) \+ 10000, fixture\.release\.id\)/)
})

test('real owner login, paired terminal renewal, release clamp, revoke and short expiry stay enforced', async t => {
  const fixture = await loopFixture(t, { releaseDays: 2 })
  const work = await fixture.manage('POST', 'works', { document: newWork(fixture.scene.sceneId) })
  const release = await fixture.publishLoop(work.id, 0)
  const history = await fixture.manage('GET', 'works/' + work.id + '/releases')
  const published = history.find(item => item.id === release.id)
  assert.ok(published)
  assert.ok(published.expires > Date.now() + 86400000, 'full fixture release must outlive 24h')

  const registration = await fixture.issue(Date.now() + 10000, release.id)
  assert.equal(registration.release, release.id)
  const pairing = await fixture.request('POST', 'terminals/' + registration.id + '/pair', '', { code: registration.code })
  const session = await fixture.request('POST', 'terminals/' + registration.id + '/session', pairing.cookie)
  assert.ok(session.body.authorizedUntil <= published.expires)

  const login = await fixture.request('POST', 'login', '', { key: fixture.key })
  assert.match(login.headers.get('set-cookie'), /Max-Age=1800/)
  const refreshed = await fixture.login()
  assert.ok(refreshed.startsWith('studio='))
  assert.notEqual(refreshed, login.cookie)
  await fixture.manage('GET', 'works/' + work.id + '/releases')

  const authorizedUntil = Math.min(published.expires - 1000, Date.now() + 3600000)
  const renewed = await fixture.manage('PUT', 'terminals/' + registration.id + '/authorization', { authorizedUntil })
  assert.equal(renewed.authorizedUntil, authorizedUntil)
  await fixture.manage('PUT', 'terminals/' + registration.id + '/authorization', { authorizedUntil: published.expires + 1 }, 400)
  await fixture.login()
  await fixture.manage('DELETE', 'terminals/' + registration.id)
  await fixture.request('POST', 'terminals/' + registration.id + '/session', pairing.cookie, undefined, 403)

  const expiring = await fixture.issue(Date.now() + 1200, release.id)
  const expiringPair = await fixture.request('POST', 'terminals/' + expiring.id + '/pair', '', { code: expiring.code })
  await delay(1500)
  await fixture.request('POST', 'terminals/' + expiring.id + '/session', expiringPair.cookie, undefined, 410)
})
