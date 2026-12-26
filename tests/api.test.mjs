import test from 'node:test'
import assert from 'node:assert/strict'
import { startTest, update } from '../apps/test-api/index.mjs'

test('测试记录接受 0、false，拒绝非数字', () => {
  const d = { metrics: { temperature: 2 }, running: true }
  update(d, { temperature: 0, running: false })
  assert.equal(d.metrics.temperature, 0)
  assert.equal(d.running, false)
  assert.throws(() => update(d, { temperature: '0' }))
})
test('普通 HTTP GET → PUT → GET 集合读回 24.1 → 41.8', async (t) => {
  const { server, url } = await startTest()
  t.after(() => server.close())
  const read = async () => (await (await fetch(url + '/devices')).json()).items[0].metrics.temperature
  assert.equal(await read(), 24.1)
  assert.equal(
    (await fetch(url + '/__test__/devices/A', { method: 'PUT', body: '{"temperature":41.8}' })).status,
    200,
  )
  assert.equal(await read(), 41.8)
  assert.equal((await fetch(url + '/__test__/unauthorized')).status, 401)
})
