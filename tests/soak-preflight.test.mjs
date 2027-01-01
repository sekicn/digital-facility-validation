import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSoakEvents, validateSoakSchedule, positiveLimit, createContinuityTracker,
  evaluatePowerSafety, duTargets, sumDiskUsage, cleanupActions,
} from '../scripts/soak-plan.mjs'

test('full schedule never samples or reads during offline, and recovers before the next authorized read', () => {
  const plan = buildSoakEvents({ mode: 'full', durationMs: 86400000, sampleMs: 900000 })
  assert.equal(plan.offline.start, 5400000)
  assert.equal(plan.offline.end, 5430000)
  for (const event of plan.events) {
    if (event.at >= plan.offline.start && event.at < plan.offline.end) {
      assert.equal(event.id.startsWith('sample-') || event.id.startsWith('reading-'), false, event.id)
    }
    assert.equal(event.at < plan.revokedAt || ['expire', 'revoke'].includes(event.id), true, event.id)
  }
  assert.equal(plan.events.some(event => event.id === 'reading-5430000'), true)
  const restart = plan.events.find(event => event.id === 'service-restart')
  assert.equal(restart.at, 7200000)
  assert.doesNotThrow(() => validateSoakSchedule(plan.events, plan))
})

test('last valid sample precedes revoke, and expiry creates no sampled history after revocation', () => {
  const full = buildSoakEvents({ mode: 'full', durationMs: 86400000, sampleMs: 900000 })
  const pilot = buildSoakEvents({ mode: 'pilot', durationMs: 150000, sampleMs: 60000 })
  for (const plan of [full, pilot]) {
    const samples = plan.events.filter(event => event.id.startsWith('sample-'))
    const revoke = plan.events.find(event => event.id === 'revoke')
    const last = samples.at(-1)
    assert.ok(last.at < revoke.at)
    assert.equal(plan.events.filter(event => event.id.startsWith('sample-') && event.at >= revoke.at).length, 0)
    assert.equal(plan.events.some(event => event.id === 'expire' && event.at > revoke.at), true)
  }
  assert.equal(full.events.at(-2).id, 'revoke')
  assert.equal(full.events.at(-1).id, 'expire')
  assert.equal(pilot.events.at(-1).id, 'expire')
})

test('schedule validator rejects offline sampling and any post-revoke work except expiry', () => {
  const offline = { start: 5400000, end: 5430000 }
  const revokedAt = 86385000
  assert.throws(() => validateSoakSchedule([{ at: 5400000, id: 'reading-5400000' }], { offline, revokedAt }))
  assert.throws(() => validateSoakSchedule([{ at: revokedAt, id: 'sample-86400000' }], { offline, revokedAt }))
  assert.throws(() => validateSoakSchedule([{ at: revokedAt + 1, id: 'service-restart' }], { offline, revokedAt }))
  assert.throws(() => validateSoakSchedule([{ at: 2, id: 'pair' }, { at: 1, id: 'renew' }], { offline, revokedAt }))
})

test('resource thresholds are finite, positive and capped instead of allowing NaN bypasses', () => {
  assert.equal(positiveLimit('33', 'test', 33), 33)
  assert.equal(positiveLimit(2, 'test', 2), 2)
  for (const value of [NaN, Infinity, -Infinity, 0, -1, '', 'not-a-number', null, undefined]) {
    assert.throws(() => positiveLimit(value, 'test', 33), /有限正数/)
  }
})

test('continuity rejects an unexpected full-mode gap and marks pilot recovery explicitly', () => {
  let now = 100000
  const full = createContinuityTracker({ mode: 'full', maxGapMs: 15000, now: () => now })
  full.heartbeat()
  now += 16000
  assert.throws(() => full.heartbeat(), /连续活跃时间中断/)
  assert.equal(full.snapshot().interrupted, true)
  assert.equal(full.snapshot().activeMs, 0)
  assert.equal(full.snapshot().gaps.length, 1)
  const pilot = createContinuityTracker({ mode: 'pilot', maxGapMs: 15000, now: () => now })
  const resumed = pilot.resume({ lastHeartbeatAt: new Date(now - 30000).toISOString() })
  assert.equal(resumed.recoveredFromCheckpoint, true)
  assert.equal(resumed.recoveryGapMs, 30000)
  assert.equal(pilot.snapshot().recoveredFromCheckpoint, true)
  const fullResume = createContinuityTracker({ mode: 'full', maxGapMs: 15000, now: () => now })
  assert.throws(() => fullResume.resume({ lastHeartbeatAt: new Date(now - 30000).toISOString() }), /不可从长中断恢复/)
})

test('power and memory safety reject unplugged, low-memory and unknown states', () => {
  const ac = "Now drawing from 'AC Power'"
  const battery = "Now drawing from 'Battery Power'"
  const memory = percent => 'System-wide memory free percentage: ' + percent + '%'
  assert.equal(evaluatePowerSafety({ mode: 'full', pmsetOutput: ac, memoryOutput: memory(33) }).allowed, true)
  assert.equal(evaluatePowerSafety({ mode: 'full', pmsetOutput: battery, memoryOutput: memory(80) }).allowed, false)
  assert.equal(evaluatePowerSafety({ mode: 'full', pmsetOutput: ac, memoryOutput: memory(32) }).allowed, false)
  assert.equal(evaluatePowerSafety({ mode: 'full', pmsetOutput: 'unknown', memoryOutput: memory(80) }).allowed, false)
  assert.equal(evaluatePowerSafety({ mode: 'full', pmsetOutput: ac, memoryOutput: 'unknown' }).allowed, false)
  assert.equal(evaluatePowerSafety({ mode: 'pilot', pmsetOutput: ac, memoryOutput: memory(38) }).allowed, true)
})

test('resource disk accounting includes both workdir and real evidence, and cleanup preserves every action and error', async () => {
  assert.deepEqual(duTargets('/tmp/work', '/tmp/evidence'), ['/tmp/work', '/tmp/evidence'])
  assert.equal(sumDiskUsage('12 /tmp/work\n34 /tmp/evidence\n'), 46 / 1024)
  const calls = []
  const errors = await cleanupActions([
    async () => { calls.push('first'); throw Error('close failed') },
    async () => { calls.push('second') },
  ])
  assert.deepEqual(calls, ['first', 'second'])
  assert.equal(errors.length, 1)
  assert.equal(errors[0].message, 'close failed')
})
