import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { Aedes } from 'aedes'
import { WebSocketServer } from 'ws'

const payload = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))

export async function startStreamFixture(options = {}) {
  let secret = options.secret ?? randomUUID()
  const username = options.username ?? 'reader'
  const broker = new Aedes()
  const counters = { mqttAttempts: 0, mqttClients: 0, subscriptions: 0, sseAttempts: 0, sseClients: 0, wsAttempts: 0, wsClients: 0 }
  broker.authenticate = (_client, user, password, done) => {
    counters.mqttAttempts++
    done(null, user === username && password?.toString() === secret)
  }
  broker.on('client', () => counters.mqttClients++)
  broker.on('clientDisconnect', () => counters.mqttClients--)
  broker.on('subscribe', (_subscriptions, client) => {
    if (client) counters.subscriptions++
  })
  await broker.listen()
  const tcp = createTcpServer(broker.handle)
  tcp.listen(0, '127.0.0.1')
  await once(tcp, 'listening')

  const sse = new Set()
  const sockets = new Set()
  const http = createServer((req, res) => {
    if (req.url !== '/sse') {
      res.writeHead(404).end()
      return
    }
    counters.sseAttempts++
    if (req.headers.authorization !== 'Bearer ' + secret) {
      res.writeHead(401, { 'content-type': 'text/plain' }).end('unauthorized')
      return
    }
    counters.sseClients++
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    res.write(': connected\n\n')
    sse.add(res)
    req.on('close', () => {
      sse.delete(res)
      counters.sseClients--
    })
  })
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1048576 })
  wss.on('connection', (socket) => {
    counters.wsClients++
    sockets.add(socket)
    socket.on('close', () => {
      sockets.delete(socket)
      counters.wsClients--
    })
  })
  http.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws') {
      socket.destroy()
      return
    }
    counters.wsAttempts++
    if (req.headers.authorization !== 'Bearer ' + secret) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req))
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const mqttPort = tcp.address().port
  const httpPort = http.address().port
  let sequence = 0
  const data = (value) => typeof value === 'string' ? value : JSON.stringify(value)
  return {
    secret,
    username,
    counters,
    broker,
    rotateSecret(value) { secret = value },
    mqttDevice: `mqtt://127.0.0.1:${mqttPort}/devices/{deviceId}/telemetry`,
    mqttCollection: `mqtt://127.0.0.1:${mqttPort}/devices/all`,
    sse: `http://127.0.0.1:${httpPort}/sse`,
    ws: `ws://127.0.0.1:${httpPort}/ws`,
    async publishMqtt(topic, value) {
      await new Promise((resolve, reject) => broker.publish({ topic, payload: payload(value), qos: 0, retain: false, dup: false, cmd: 'publish' }, (error) => error ? reject(error) : resolve()))
    },
    sendSse(value) {
      for (const res of sse) res.write(`id: ${++sequence}\ndata: ${data(value)}\n\n`)
    },
    sendWs(value) {
      for (const socket of sockets) socket.send(data(value))
    },
    drop(protocol) {
      if (protocol === 'mqtt') for (const client of Object.values(broker.clients)) client.conn.destroy()
      if (protocol === 'sse') for (const res of sse) res.destroy()
      if (protocol === 'ws') for (const socket of sockets) socket.terminate()
    },
    async close() {
      this.drop('mqtt')
      this.drop('sse')
      this.drop('ws')
      for (const res of sse) res.end()
      await new Promise((resolve) => wss.close(resolve))
      http.closeAllConnections()
      await new Promise((resolve) => http.close(resolve))
      await new Promise((resolve) => broker.close(resolve))
      await new Promise((resolve) => tcp.close(resolve))
    },
  }
}
