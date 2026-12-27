import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

const definitions = [
  { id: 'TEST-AHU-01', metrics: { supplyAirTemperature: 18.4, fanCurrent: 5.2 } },
  { id: 'TEST-AHU-02', metrics: { supplyAirTemperature: 19.1, fanCurrent: 5.8 } },
  { id: 'TEST-IAQ-01', metrics: { carbonDioxide: 685, relativeHumidity: 49.2 } },
  { id: 'TEST-IAQ-02', metrics: { carbonDioxide: 742, relativeHumidity: 52.6 } },
]
const metricNames = new Set(definitions.flatMap((device) => Object.keys(device.metrics)))

export async function startClinicFixture(port = 0) {
  if (process.env.NODE_ENV !== 'test') throw Error('仅限测试环境')
  let mode = 'ok'
  const calls = []
  const devices = definitions.map((device) => ({
    ...device,
    metrics: { ...device.metrics },
    time: new Date().toISOString(),
  }))
  const records = () =>
    devices.map((device) => ({
      ...device,
      metrics: Object.fromEntries(
        Object.entries(device.metrics).filter(
          ([key]) => mode !== 'missing-co2' || key !== 'carbonDioxide',
        ),
      ),
    }))
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Test-Fixture', 'synthetic-outpatient-only')
    const send = (status, data) => res.writeHead(status).end(JSON.stringify(data))
    const id = devices.find((device) => req.url === '/__test__/clinic/devices/' + device.id)?.id
    if (req.method === 'PUT' && id) {
      try {
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 4096) return send(413, { error: 'synthetic payload too large' })
        }
        const patch = JSON.parse(raw)
        for (const [key, value] of Object.entries(patch)) {
          if (key === 'mode') continue
          if (!metricNames.has(key) || typeof value !== 'number' || !Number.isFinite(value))
            return send(400, { error: 'invalid synthetic metric' })
        }
        const device = devices.find((item) => item.id === id)
        for (const [key, value] of Object.entries(patch)) if (key !== 'mode') device.metrics[key] = value
        device.time = new Date().toISOString()
        mode = patch.mode ?? 'ok'
        return send(200, { testData: true, device })
      } catch {
        return send(400, { error: 'invalid synthetic request' })
      }
    }
    if (req.method !== 'GET') return send(405, { error: 'method not allowed' })
    if (req.url !== '/devices') return send(404, { error: 'not found' })
    calls.push(Date.now())
    if (mode === 'outage') {
      res.setHeader('Retry-After', '1')
      return send(503, { testData: true, error: 'synthetic upstream outage' })
    }
    return send(200, {
      testData: true,
      notice: 'SYNTHETIC TEST DATA — NOT CLINICAL OR BUILDING CONTROL DATA',
      items: records(),
      privateNote: 'must-not-be-published',
    })
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return { server, calls, url: 'http://127.0.0.1:' + server.address().port }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log('门诊合成测试服务', (await startClinicFixture(8789)).url + '/devices')
