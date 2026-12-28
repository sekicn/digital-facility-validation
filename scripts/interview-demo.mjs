import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createApp } from '../apps/server/index.mjs'
import { openStore } from '../apps/server/store.mjs'
import { createTemplate } from '../apps/server/templates.mjs'
import { startTest } from '../apps/test-api/index.mjs'

async function publishRoom(dir, endpoint, token) {
  const store = openStore(dir, endpoint)
  try {
    const scene = await createTemplate('room-space', store)
    scene.name = '园区数据中心 · 01 机房'
    scene.bindings = ['机柜 A1-03', '机柜 B1-03'].map((name, index) => {
      const rack = scene.nodes.find(node => node.name === name)
      rack.bindingId = randomUUID()
      return {
        id: rack.bindingId, deviceInstanceId: randomUUID(), sourceVersion: store.source,
        externalDeviceId: index === 0 ? 'A' : 'B', title: name,
        itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time',
        label: '进风温度', fieldPath: '/metrics/temperature', unit: '°C',
        valueType: 'number', precision: 1, threshold: 30, maxAgeSeconds: 12,
      }
    })
    store.save(scene)
    return store.publish(scene.revision, token, Date.now() + 86400000, scene.sceneId)
  } finally {
    store.close()
  }
}

// These routes exist only on the isolated loopback server.
function registerDemo(app, id, token) {
  const html = readFileSync(new URL('../apps/studio/dist/index.html', import.meta.url))
  const prefix = '/api/releases/' + id
  const streams = new Map()
  app.addHook('onRequest', async (req, reply) => {
    if (!/^127\.0\.0\.1:\d+$/.test(req.host)) return reply.code(403).send({ error: '演示仅接受回环地址' })
    if (req.url.split('?')[0] === '/') return reply.redirect('/interview')
    if (req.url !== prefix + '/telemetry') return
    if (req.cookies.drill) return reply.code(503).send({ error: '测试通道暂时中断' })
    const session = req.cookies.studio
    if (!session) return
    const active = streams.get(session) ?? new Set()
    streams.set(session, active)
    active.add(reply.raw)
    reply.raw.once('close', () => {
      active.delete(reply.raw)
      if (!active.size) streams.delete(session)
    })
  })
  app.get('/interview', async (_, reply) => reply.type('text/html; charset=utf-8').send(html))
  app.post('/api/interview/session', async (req, reply) => {
    const result = await app.inject({
      method: 'POST', url: prefix + '/session', headers: { 'x-studio': '1', host: req.host }, payload: { token },
    })
    if (result.statusCode !== 200) return reply.code(result.statusCode).send(result.json())
    reply.header('set-cookie', result.headers['set-cookie'])
    return { id }
  })
  app.post(prefix + '/interrupt', async (req, reply) => {
    const active = streams.get(req.cookies.studio)
    if (!active) return reply.code(409).send({ error: '请等待通道连接后再试' })
    // Stop the real response and let the normal EventSource retry path recover.
    reply.setCookie('drill', '1', { httpOnly: true, sameSite: 'strict', path: prefix + '/telemetry', maxAge: 5 })
    for (const response of active) response.end()
    return { ok: true }
  })
}

export async function startInterview(port = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-interview-'))
  let app, fixture, timer, closing
  function close() {
    return closing ??= shutdown()
  }
  async function shutdown() {
    clearInterval(timer)
    await app?.close()
    if (fixture) await new Promise(resolve => fixture.server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    fixture = await startTest()
    const endpoint = fixture.url + '/devices'
    const token = randomUUID()
    const id = await publishRoom(dir, endpoint, token)
    // Drive only the local REST fixture. The viewer receives its normal mapped SSE readings.
    const samples = [[24.1, 32.6], [24.3, 32.4], [24.2, 32.8], [24.0, 32.5]]
    let index = 0
    async function sample() {
      const temperatures = samples[index++ % samples.length]
      await Promise.all(['A', 'B'].map(async (key, i) => {
        const response = await fetch(fixture.url + '/__test__/devices/' + key, {
          method: 'PUT', body: JSON.stringify({ temperature: temperatures[i] }),
          headers: process.env.TEST_KEY ? { Authorization: 'Bearer ' + process.env.TEST_KEY } : {},
          signal: AbortSignal.timeout(2000),
        })
        await response.body.cancel()
        if (!response.ok) throw Error('无法更新本机测试源')
      }))
    }
    await sample()
    timer = setInterval(() => sample().catch(() => console.warn('本机测试源更新失败')), 4000)
    app = await createApp({
      OWNER_KEY: randomUUID(), STORAGE: dir, TEST_ENDPOINT: endpoint, TEST_KEY: process.env.TEST_KEY, POLL_MS: '2000',
    })
    registerDemo(app, id, token)
    const base = await app.listen({ host: '127.0.0.1', port })
    return { base, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.NODE_ENV = 'test'
  const demo = await startInterview()
  console.log('面试演示 · 本机测试数据', demo.base + '/interview')
  console.log('一键入口', demo.base + '/interview?entry')
  process.once('SIGINT', demo.close)
  process.once('SIGTERM', demo.close)
}
