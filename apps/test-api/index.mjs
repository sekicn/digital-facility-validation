import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export function update(device, patch) {
  if (!Number.isFinite(patch.temperature === undefined ? device.metrics.temperature : patch.temperature))
    throw Error('invalid')
  if (patch.temperature !== undefined) device.metrics.temperature = patch.temperature
  for (const key of ['dischargePressure', 'flowRate', 'tankLevel']) {
    if (patch[key] === undefined) continue
    if (!Number.isFinite(patch[key])) throw Error('invalid')
    device.metrics[key] = patch[key]
  }
  if (typeof patch.running === 'boolean') device.running = patch.running
  device.time = new Date().toISOString()
}

export async function startTest(port = 0) {
  if (process.env.NODE_ENV !== 'test') throw Error('仅限测试环境')
  let mode = 'ok'
  const calls = []
  const devices = ['A', 'B', 'C'].map((id, i) => ({
    id,
    time: new Date().toISOString(),
    metrics: {
      temperature: 24.1 + i,
      ...(id === 'C'
        ? { tankLevel: 62 }
        : { dischargePressure: 0.42 + i * 0.03, flowRate: 128 + i * 4 }),
    },
    running: false,
  }))
  const withoutMetric = (key) =>
    devices.map((device) => ({
      ...device,
      metrics: Object.fromEntries(Object.entries(device.metrics).filter(([name]) => name !== key)),
    }))
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    const send = (status, data = {}) => res.writeHead(status).end(JSON.stringify(data))
    if (process.env.TEST_KEY && req.headers.authorization !== 'Bearer ' + process.env.TEST_KEY)
      return send(401)
    const device = devices.find((d) => req.url.endsWith('/' + d.id))
    if (req.method === 'PUT' && device && req.url === '/__test__/devices/' + device.id) {
      try {
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 2048) return send(413)
        }
        const patch = JSON.parse(raw)
        update(device, patch)
        mode = patch.mode ?? 'ok'
        return send(200, device)
      } catch {
        return send(400)
      }
    }
    if (req.method !== 'GET') return send(405)
    if (device && req.url === '/devices/' + device.id) return send(200, device)
    if (req.url !== '/devices' && !req.url.startsWith('/__test__/')) return send(404)
    calls.push(Date.now())
    const variant = req.url === '/devices' ? mode : req.url.slice(10)
    switch (variant) {
      case 'unauthorized':
        return send(401)
      case 'limited':
        res.setHeader('Retry-After', '3')
        return send(429)
      case 'flaky':
        return send(500)
      case 'slow':
        return setTimeout(() => send(200), 6500).unref()
      case 'invalid-json':
        return res.end('{')
      case 'redirect':
        res.setHeader('Location', '/devices/A')
        return send(302)
      case 'large':
        return send(200, 'x'.repeat(1048576))
      case 'missing-field':
        return send(200, { items: devices.map((d) => ({ id: d.id, time: d.time })) })
      case 'missing-pressure':
        return send(200, { items: withoutMetric('dischargePressure') })
      case 'missing-flow':
        return send(200, { items: withoutMetric('flowRate') })
      case 'missing-level':
        return send(200, { items: withoutMetric('tankLevel') })
      default:
        return send(200, { items: devices, privateNote: 'not-for-publishing' })
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return { server, calls, url: 'http://127.0.0.1:' + server.address().port }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log('测试服务', (await startTest(8787)).url)
