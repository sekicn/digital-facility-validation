import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createStreamAdapter } from '../apps/server/streaming.mjs'
import { sourcePolicy } from '../apps/server/sources.mjs'
import { mapRecord } from '../apps/server/telemetry.mjs'
import { startStreamFixture } from '../apps/test-api/stream-fixture.mjs'

async function waitFor(check, timeout = 4000) {
  const end = Date.now() + timeout
  let value
  while (Date.now() < end) {
    value = await check()
    if (value) return value
    await delay(20)
  }
  throw Error('等待条件超时')
}
function config(protocol, endpoint, mode = 'collection') {
  return { id: protocol + '-test', protocol, endpoint, mode, addresses: ['127.0.0.1'], username: 'reader', reconnectBaseMs: 50 }
}
function binding(sourceVersion) {
  return { sourceVersion, externalDeviceId: 'A', itemsPath: '', deviceIdPath: '', sourceTimestampPath: '/time', fieldPath: '/metrics/temperature', threshold: 35, valueType: 'number', maxAgeSeconds: 300 }
}
function record(temperature = 24.1) {
  return { metrics: { temperature }, time: new Date().toISOString() }
}
async function fixtureFor(t) {
  const fixture = await startStreamFixture({ secret: randomUUID() })
  t.after(() => fixture.close())
  return fixture
}

test('P1-02 协议白名单精确匹配 scheme、目标、模式与 MQTT 只读用户名', () => {
  const rules = [{ endpoint: 'mqtt://127.0.0.1:1883/devices/{deviceId}/telemetry', mode: 'device', protocol: 'mqtt', username: 'reader', addresses: ['127.0.0.1'] }]
  const policy = sourcePolicy(JSON.stringify(rules))
  assert.equal(policy(rules[0].endpoint, 'device', 'mqtt').username, 'reader')
  assert.equal(policy(rules[0].endpoint, 'device', 'rest'), null)
  assert.equal(policy(rules[0].endpoint, 'collection', 'mqtt'), null)
  assert.throws(() => sourcePolicy(JSON.stringify([{ ...rules[0], endpoint: 'mqtt://user:secret@127.0.0.1:1883/devices/{deviceId}/telemetry' }])), /地址|userinfo|凭据/)
})

test('P1-02 MQTT 真实订阅按主题映射设备、错误恢复、限频、重连和生命周期', { timeout: 20000 }, async (t) => {
  const fixture = await fixtureFor(t)
  const emissions = []
  const adapter = createStreamAdapter(config('mqtt', fixture.mqttDevice, 'device'), fixture.secret, { onSample: (key) => emissions.push({ key, at: Date.now() }) })
  t.after(() => adapter.close())
  adapter.start()
  await waitFor(() => fixture.counters.subscriptions === 1)
  await fixture.publishMqtt('devices/A/telemetry', record())
  const sample = await adapter.waitFor('A')
  assert.equal(sample.quality, 'live')
  assert.equal(sample.single, true)
  assert.equal(mapRecord(sample, binding('source'), 'source').value, 24.1)
  assert.equal(adapter.current('B').quality, 'loading')
  await fixture.publishMqtt('devices/A/telemetry', '{bad')
  await waitFor(() => adapter.current('A').quality === 'error')
  await fixture.publishMqtt('devices/A/telemetry', record(0))
  await waitFor(() => adapter.current('A').json?.metrics.temperature === 0)
  assert.equal(mapRecord(adapter.current('A'), binding('source'), 'source').value, 0)
  await fixture.publishMqtt('devices/A/telemetry', { time: new Date().toISOString(), metrics: {} })
  await waitFor(() => adapter.current('A').quality === 'live' && !Object.hasOwn(adapter.current('A').json.metrics, 'temperature'))
  assert.equal(mapRecord(adapter.current('A'), binding('source'), 'source').quality, 'no_data')

  const started = Date.now()
  const before = emissions.length
  for (let index = 0; index < 20; index++) {
    await fixture.publishMqtt('devices/A/telemetry', record(index))
    await delay(30)
  }
  await waitFor(() => adapter.current('A').json?.metrics.temperature === 19)
  await delay(250)
  const window = emissions.slice(before).filter((entry) => entry.key === 'A' && entry.at - started <= 1000)
  assert.ok(window.length <= 5, '单设备每秒最多 5 次合并后更新，实际 ' + window.length)
  assert.equal(adapter.current('A').json.metrics.temperature, 19, '限频保留最新值')

  await fixture.publishMqtt('devices/A/telemetry', record(41.8))
  await waitFor(() => adapter.current('A').json?.metrics.temperature === 41.8)
  const attempts = fixture.counters.mqttAttempts
  fixture.drop('mqtt')
  await waitFor(() => fixture.counters.mqttAttempts > attempts && fixture.counters.subscriptions >= 2)
  await fixture.publishMqtt('devices/A/telemetry', record(42.1))
  await waitFor(() => adapter.current('A').json?.metrics.temperature === 42.1)
  adapter.close()
  const closedAttempts = fixture.counters.mqttAttempts
  await delay(150)
  assert.equal(fixture.counters.mqttAttempts, closedAttempts, 'close 后不得重连')
  assert.ok(!JSON.stringify(adapter.state()).includes(fixture.secret))
  const denied = createStreamAdapter(config('mqtt', fixture.mqttDevice, 'device'), 'wrong-test-secret')
  t.after(() => denied.close())
  denied.start()
  await waitFor(() => denied.current('A').quality === 'unauthorized')
  const deniedAttempts = fixture.counters.mqttAttempts
  await delay(180)
  assert.equal(fixture.counters.mqttAttempts, deniedAttempts, 'MQTT 未授权不得高频重试')
  denied.close()
  assert.ok(!JSON.stringify(denied.state()).includes('wrong-test-secret'))
  console.log('MQTT 实际合并更新', window.length, '次/秒，重连尝试', fixture.counters.mqttAttempts)
})

for (const protocol of ['sse', 'ws']) {
  test(`P1-02 ${protocol.toUpperCase()} 真实连接、更新、错误、重连与关闭`, { timeout: 15000 }, async (t) => {
    const fixture = await fixtureFor(t)
    const adapter = createStreamAdapter(config(protocol, fixture[protocol]), fixture.secret)
    const send = protocol === 'sse' ? fixture.sendSse : fixture.sendWs
    t.after(() => adapter.close())
    adapter.start()
    await waitFor(() => fixture.counters[protocol + 'Clients'] === 1)
    send({ items: [record()] })
    await waitFor(() => adapter.current().quality === 'live')
    assert.equal(adapter.current().single, false)
    send('{bad')
    await waitFor(() => adapter.current().quality === 'error')
    send({ items: [record(0)] })
    await waitFor(() => adapter.current().json?.items[0].metrics.temperature === 0)
    fixture.drop(protocol)
    await waitFor(() => fixture.counters[protocol + 'Attempts'] >= 2 && fixture.counters[protocol + 'Clients'] === 1)
    send({ items: [record(38.2)] })
    await waitFor(() => adapter.current().json?.items[0].metrics.temperature === 38.2)
    adapter.close()
    const attempts = fixture.counters[protocol + 'Attempts']
    await delay(150)
    assert.equal(fixture.counters[protocol + 'Attempts'], attempts)
    assert.ok(!JSON.stringify(adapter.state()).includes(fixture.secret))

    const denied = createStreamAdapter(config(protocol, fixture[protocol]), 'wrong-test-secret')
    t.after(() => denied.close())
    denied.start()
    await waitFor(() => denied.current().quality === 'unauthorized')
    const unauthorizedAttempts = fixture.counters[protocol + 'Attempts']
    await delay(180)
    assert.equal(fixture.counters[protocol + 'Attempts'], unauthorizedAttempts, '401 不得高频重试')
    denied.close()
  })
}

test('P1-02 未批准私网目标在发包前拒绝且诊断不含密钥', async (t) => {
  const fixture = await fixtureFor(t)
  const adapter = createStreamAdapter({ ...config('sse', fixture.sse), addresses: [] }, fixture.secret)
  t.after(() => adapter.close())
  adapter.start()
  await waitFor(() => adapter.current().quality === 'error')
  assert.equal(fixture.counters.sseAttempts, 0)
  assert.match(adapter.current().reason, /批准|解析/)
  assert.ok(!JSON.stringify(adapter.state()).includes(fixture.secret))
  adapter.close()
})
