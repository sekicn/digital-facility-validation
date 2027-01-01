import { createServer } from 'node:http'
import { once } from 'node:events'

const activeEvents = () => [
  { key: 'a-1', deviceId: 'A', occurredAt: '2026-12-31T23:50:00.000Z', changedAt: '2026-12-31T23:55:00.000Z', severity: 'critical', state: 'active' },
  { key: 'a-2', deviceId: 'A', occurredAt: '2026-12-31T23:51:00.000Z', changedAt: '2026-12-31T23:56:00.000Z', severity: 'warning', state: 'active' },
  { key: 'b-1', deviceId: 'B', occurredAt: '2026-12-31T23:52:00.000Z', changedAt: '2026-12-31T23:57:00.000Z', severity: 'critical', state: 'active' },
  { key: 'c-1', deviceId: 'C', occurredAt: '2026-12-31T23:53:00.000Z', changedAt: '2026-12-31T23:58:00.000Z', severity: 'warning', state: 'active' },
  { key: 'private-1', deviceId: 'private-device', occurredAt: '2026-12-31T23:54:00.000Z', changedAt: '2026-12-31T23:59:00.000Z', severity: 'critical', state: 'active' },
]

export async function startAlertEventSource() {
  let events = activeEvents()
  let mode = 'ok'
  let includeEvents = true
  let delayMs = 0
  const calls = []
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    const send = (status, body) => res.writeHead(status).end(JSON.stringify(body))
    if (req.headers.authorization !== 'Bearer ' + process.env.TEST_KEY) return send(401, {})
    if (req.method === 'PUT' && req.url === '/__test__/events') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const patch = JSON.parse(raw)
      if (patch.events) events = patch.events
      if (patch.mode) mode = patch.mode
      if (patch.includeEvents !== undefined) includeEvents = patch.includeEvents
      if (patch.delayMs !== undefined) delayMs = patch.delayMs
      return send(200, { ok: true })
    }
    if (req.url !== '/devices') return send(404, {})
    calls.push({ time: Date.now(), mode })
    if (mode === 'limited') return send(429, {})
    if (mode === 'invalid') {
      return send(200, { items: [], events: [{ ...activeEvents()[0], severity: 'unknown' }] })
    }
    const respond = () => {
      if (mode === 'offline') return req.destroy()
      const items = [
        { id: 'A', time: new Date().toISOString(), metrics: { temperature: 24.1, flowRate: 128 } },
        { id: 'B', time: new Date().toISOString(), metrics: { temperature: 66.9 } },
        { id: 'C', time: new Date().toISOString(), metrics: { tankLevel: 32.4 } },
      ]
      send(200, { items, ...(includeEvents ? { events } : {}), privateNote: 'not-for-publishing' })
    }
    if (delayMs) setTimeout(respond, delayMs)
    else respond()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    server, calls,
    url: 'http://127.0.0.1:' + server.address().port,
    async patch(body) {
      const response = await fetch(this.url + '/__test__/events', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + process.env.TEST_KEY }, body: JSON.stringify(body),
      })
      if (response.status !== 200) throw Error('事件上游更新失败')
    },
  }
}
