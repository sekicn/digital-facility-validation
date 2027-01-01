import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const host = await import('../scripts/soak-plan.mjs')
const soakSource = readFileSync(new URL('../scripts/soak-terminal.mjs', import.meta.url), 'utf8')
const kib = value => value * 1024
const meminfo = (total, available) => `MemTotal:       ${total} kB\nMemAvailable:   ${available} kB\n`

test('Linux requires the isolated cloud profile and an absolute Chrome executable, while Darwin stays compatible', () => {
  assert.equal(typeof host.assertLinuxHostConfig, 'function')
  assert.doesNotThrow(() => host.assertLinuxHostConfig({ platform: 'linux', profile: 'isolated-linux', chromeBin: '/usr/bin/chromium' }))
  assert.doesNotThrow(() => host.assertLinuxHostConfig({ platform: 'darwin', profile: '', chromeBin: '' }))
  assert.throws(() => host.assertLinuxHostConfig({ platform: 'linux', profile: '', chromeBin: '/usr/bin/chromium' }), /isolated-linux/)
  assert.throws(() => host.assertLinuxHostConfig({ platform: 'linux', profile: 'desktop', chromeBin: '/usr/bin/chromium' }), /isolated-linux/)
  assert.throws(() => host.assertLinuxHostConfig({ platform: 'linux', profile: 'isolated-linux', chromeBin: 'chromium' }), /绝对路径/)
  assert.match(soakSource, /\/proc\/meminfo/)
  assert.match(soakSource, /\/proc\/self\/cgroup/)
  assert.match(soakSource, /\/sys\/class\/power_supply/)
})

test('Linux meminfo rejects missing, malformed and impossible values and enforces the 33 percent floor', () => {
  assert.equal(typeof host.parseLinuxMeminfo, 'function')
  assert.deepEqual(host.parseLinuxMeminfo(meminfo(16000000, 12000000)), { totalBytes: kib(16000000), availableBytes: kib(12000000) })
  for (const value of [
    'MemTotal: 16000000 kB\n',
    'MemTotal: 16000000\nMemAvailable: 12000000 kB\n',
    'MemTotal: nope kB\nMemAvailable: 12000000 kB\n',
    meminfo(0, 0),
    meminfo(1000, 1001),
  ]) assert.throws(() => host.parseLinuxMeminfo(value), /内存信息/)
  const low = host.evaluateLinuxMemorySafety({ meminfo: meminfo(16000000, 4000000) })
  assert.equal(low.allowed, false)
  assert.equal(low.memoryFreePercent, 25)
  assert.match(low.reason, /内存不足/)
  const invalid = host.evaluateLinuxMemorySafety({ meminfo: 'invalid' })
  assert.equal(invalid.allowed, false)
  assert.match(invalid.reason, /内存信息/)
})

test('Linux power accepts an explicit external supply or a server without supplies, and rejects unknown or battery-only power', () => {
  assert.equal(typeof host.evaluateLinuxPowerSafety, 'function')
  const none = host.evaluateLinuxPowerSafety([])
  assert.equal(none.allowed, true)
  assert.equal(none.acConnected, null)
  assert.equal(none.powerSource, 'none')
  const mains = host.evaluateLinuxPowerSafety([{ type: 'Mains', online: 1 }])
  assert.equal(mains.allowed, true)
  assert.equal(mains.acConnected, true)
  assert.equal(host.evaluateLinuxPowerSafety([{ type: 'Battery', status: 'Discharging' }]).allowed, false)
  assert.equal(host.evaluateLinuxPowerSafety([{ type: 'Mains', online: 0 }]).allowed, false)
  assert.equal(host.evaluateLinuxPowerSafety([{ type: 'Mains' }]).allowed, false)
  assert.equal(host.evaluateLinuxPowerSafety([{ type: 'Battery', status: 'Unknown' }]).allowed, false)
  assert.equal(host.evaluateLinuxPowerSafety([{ type: 'Battery', status: 'Discharging' }, { type: 'Mains', online: 1 }]).allowed, true)
})

test('Linux finite cgroup v1/v2 limits use the stricter available memory and reject invalid constraints', () => {
  assert.equal(typeof host.evaluateLinuxMemorySafety, 'function')
  const source = meminfo(16000000, 12000000)
  const v2 = host.evaluateLinuxMemorySafety({ meminfo: source, cgroup: { version: 2, limit: 4000000 * 1024, usage: 3000000 * 1024 } })
  assert.equal(v2.allowed, false)
  assert.equal(v2.memoryFreePercent, 25)
  assert.equal(v2.cgroup.limited, true)
  const v1 = host.evaluateLinuxMemorySafety({ meminfo: source, cgroup: { version: 1, limit: 8000000 * 1024, usage: 2000000 * 1024 } })
  assert.equal(v1.allowed, true)
  assert.equal(v1.memoryFreePercent, 75)
  const unlimitedV1 = host.evaluateLinuxMemorySafety({ meminfo: source, cgroup: { version: 1, limit: '9223372036854771712' } })
  const unlimitedV2 = host.evaluateLinuxMemorySafety({ meminfo: source, cgroup: { version: 2, limit: 'max' } })
  assert.equal(unlimitedV1.allowed, true)
  assert.equal(unlimitedV2.allowed, true)
  for (const cgroup of [
    { version: 2, limit: 'not-a-number', usage: 1 },
    { version: 2, limit: 100, usage: -1 },
    { version: 3, limit: 100, usage: 1 },
  ]) assert.equal(host.evaluateLinuxMemorySafety({ meminfo: source, cgroup }).allowed, false)
})

test('a normal isolated Linux server with no cgroup or power-supply constraint passes real resource evaluation', () => {
  assert.equal(typeof host.evaluateLinuxMemorySafety, 'function')
  const memory = host.evaluateLinuxMemorySafety({ meminfo: meminfo(10000000, 9000000), cgroup: null })
  const power = host.evaluateLinuxPowerSafety([])
  assert.equal(memory.allowed, true)
  assert.equal(memory.memoryFreePercent, 90)
  assert.equal(memory.cgroup.limited, false)
  assert.equal(power.allowed, true)
  assert.equal(memory.allowed && power.allowed, true)
})
