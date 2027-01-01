import { createServer } from 'node:http'
import { once } from 'node:events'

const stamp = minute => new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString()
const sample = (minute, value, extra = {}) => ({
  deviceId: 'A', fieldPath: '/metrics/temperature', time: stamp(minute), value, ...extra,
})
export const defaultHistorySamples = () => [
  sample(0, 10), sample(30, 20), sample(30, 20), sample(60, 20), sample(180, 40), sample(300, 99),
  { deviceId: 'private', fieldPath: '/private', time: 'invalid', value: 'private' },
]

export async function startHistorySource() {
  let mode = 'ok'
  let samples = defaultHistorySamples()
  let includeSamples = true
  let delayMs = 0
  const historyCalls = []
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    const send = (status, body) => res.writeHead(status).end(JSON.stringify(body))
    if (req.headers.authorization !== 'Bearer ' + process.env.TEST_KEY) return send(401, {})
    if (req.method === 'PUT' && req.url === '/__test__/history') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const patch = JSON.parse(raw)
      if (patch.mode) mode = patch.mode
      if (patch.samples) samples = patch.samples
      if (patch.includeSamples !== undefined) includeSamples = patch.includeSamples
      if (patch.delayMs !== undefined) delayMs = patch.delayMs
      return send(200, { ok: true })
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    if (['/devices', '/live/devices'].includes(url.pathname)) {
      const items = [
        { id: 'A', time: new Date().toISOString(), metrics: { temperature: 24.1, flowRate: 128 } },
        { id: 'B', time: new Date().toISOString(), metrics: { temperature: 66.9 } },
        { id: 'C', time: new Date().toISOString(), metrics: { tankLevel: 32.4 } },
      ]
      return send(200, { items, privateNote: 'not-for-publishing' })
    }
    if (url.pathname !== '/history') return send(404, {})
    historyCalls.push(Object.fromEntries(url.searchParams))
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs))
    if (mode === 'offline') return req.destroy()
    if (mode === 'limited') return send(429, {})
    if (mode === 'invalid') return send(200, { samples: [{ ...samples[0], value: 'invalid' }] })
    send(200, { ...(includeSamples ? { samples } : {}), privateNote: 'not-for-publishing' })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    server, historyCalls,
    url: 'http://127.0.0.1:' + server.address().port,
    async patch(body) {
      const response = await fetch(this.url + '/__test__/history', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + process.env.TEST_KEY }, body: JSON.stringify(body),
      })
      if (response.status !== 200) throw Error('历史上游更新失败')
    },
  }
}
