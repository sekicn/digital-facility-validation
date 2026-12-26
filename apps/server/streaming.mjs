import { connect as mqttConnect } from 'mqtt'
import { WebSocket } from 'ws'
import { streamDestination } from './sources.mjs'

const MAX_MESSAGE = 1048576
const FLUSH_MS = 200
function checkDepth(value, depth = 0) {
  if (depth > 24) throw Error('JSON 层级过深')
  if (value && typeof value === 'object') for (const child of Object.values(value)) checkDepth(child, depth + 1)
}
function httpQuality(status) {
  if ([401, 403].includes(status)) return 'unauthorized'
  if (status === 429 || status >= 500) return 'stale'
  return 'error'
}
function mqttQuality(error) {
  return error?.code === 5 || /not authori[sz]ed|bad user|password/i.test(error?.message ?? '') ? 'unauthorized' : 'offline'
}
function mqttDeviceIndex(endpoint) {
  return decodeURIComponent(new URL(endpoint).pathname).split('/').filter(Boolean).indexOf('{deviceId}')
}
function mqttDevice(topic, index) {
  const id = topic.split('/').filter(Boolean)[index]
  return id && id.length <= 80 && !/[\x00-\x1f/+]#?/.test(id) ? id : undefined
}

export function createStreamAdapter(config, secret, { onSample } = {}) {
  let closed = true
  let session
  let retry
  let generation = 0
  let failures = 0
  let connections = 0
  let sequence = 0
  let lastSuccess = null
  let status = { quality: 'offline', reason: '尚未连接' }
  const samples = new Map()
  const pending = new Map()
  const timers = new Map()
  const lastFlush = new Map()
  const deviceIndex = config.protocol === 'mqtt' && config.mode === 'device' ? mqttDeviceIndex(config.endpoint) : -1

  function current(key = '*') {
    const id = config.mode === 'device' ? key : '*'
    if (status.quality !== 'live') return { ...status, receivedAt: lastSuccess, sourceSequence: null }
    return samples.get(id) ?? { quality: 'loading', reason: '等待首帧', receivedAt: lastSuccess, sourceSequence: null }
  }
  function clearSamples() {
    samples.clear()
    pending.clear()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }
  function setStatus(quality, reason) {
    status = { quality, reason }
    if (quality !== 'live') clearSamples()
  }
  function flush(key) {
    clearTimeout(timers.get(key))
    timers.delete(key)
    const sample = pending.get(key)
    if (!sample || closed) return
    pending.delete(key)
    samples.set(key, sample)
    lastFlush.set(key, Date.now())
    lastSuccess = sample.quality === 'live' ? sample.receivedAt : lastSuccess
    onSample?.(key, sample)
  }
  function ingest(raw, key = '*') {
    if (closed) return
    if (!key || (!pending.has(key) && !samples.has(key) && pending.size + samples.size >= 512)) return
    const receivedAt = new Date().toISOString()
    let sample
    try {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
      if (Buffer.byteLength(text) > MAX_MESSAGE) throw Error('消息超过 1 MiB')
      const json = JSON.parse(text)
      checkDepth(json)
      sample = { quality: 'live', reason: '', json, single: config.mode === 'device', receivedAt, sequence: ++sequence }
    } catch (error) {
      sample = { quality: 'error', reason: error.message === '消息超过 1 MiB' ? error.message : 'JSON 无效', receivedAt, sequence: ++sequence }
    }
    pending.set(key, sample)
    if (timers.has(key)) return
    const wait = Math.max(0, FLUSH_MS - (Date.now() - (lastFlush.get(key) ?? 0)))
    if (!wait) flush(key)
    else timers.set(key, setTimeout(() => flush(key), wait))
  }
  function schedule(quality, reason, permanent = false) {
    if (closed || retry) return
    setStatus(quality, reason)
    const active = session
    session = undefined
    failures++
    const base = config.reconnectBaseMs ?? 1000
    const wait = quality === 'unauthorized' ? 30000 : Math.min(30000, base * 2 ** Math.min(failures, 5)) + Math.random() * Math.min(250, base)
    if (!permanent) retry = setTimeout(() => {
      retry = undefined
      open()
    }, wait)
    active?.close()
  }
  const handlersFor = (id) => ({
    open() {
      if (closed || id !== generation || retry) return
      failures = 0
      connections++
      setStatus('live', '')
    },
    message(raw, topic) {
      if (closed || id !== generation || retry) return
      const key = deviceIndex >= 0 ? mqttDevice(topic, deviceIndex) : '*'
      if (deviceIndex < 0 || key) ingest(raw, key)
    },
    error(quality, reason, permanent = false) {
      if (closed || id !== generation) return
      schedule(quality, reason, permanent)
    },
    close() {
      if (closed || id !== generation) return
      schedule('offline', '连接中断')
    },
  })
  async function open() {
    if (closed) return
    const id = ++generation
    setStatus('loading', '连接中')
    const handlers = handlersFor(id)
    try {
      const next = await (config.protocol === 'mqtt' ? connectMqtt(config, secret, handlers) : config.protocol === 'sse' ? connectSse(config, secret, handlers) : connectWs(config, secret, handlers))
      if (closed || id !== generation || retry) next.close()
      else session = next
    } catch (error) {
      if (closed || id !== generation) return
      schedule(error.policyKind ? 'error' : mqttQuality(error), error.policyKind ? '目标未批准或无法解析' : '无法连接', !!error.policyKind)
    }
  }
  return {
    start() {
      if (!closed) return
      closed = false
      void open()
    },
    close() {
      if (closed) return
      closed = true
      generation++
      clearTimeout(retry)
      retry = undefined
      setStatus('offline', '已关闭')
      session?.close()
      session = undefined
    },
    current,
    async waitFor(key = '*', timeout = 5500) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        const sample = current(key)
        if (sample.quality !== 'loading') return sample
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return current(key)
    },
    state() {
      return { protocol: config.protocol, quality: status.quality, reason: status.reason, active: !closed, connections, failures, devices: samples.size }
    },
  }
}

async function connectMqtt(config, secret, handlers) {
  const target = await streamDestination(config)
  const endpoint = target.originalUrl
  endpoint.pathname = '/'
  const client = mqttConnect(endpoint.href, {
    username: config.username,
    password: secret || undefined,
    lookup: target.lookup,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    clean: true,
    keepalive: 15,
  })
  client.on('connect', () => {
    if (client.stream.remoteAddress !== target.ip) {
      client.end(true)
      handlers.error('error', '目标未批准', true)
      return
    }
    client.subscribe(target.topic, { qos: 0 }, (error) => {
      if (error) handlers.error('error', '订阅失败')
      else handlers.open()
    })
  })
  client.on('message', (topic, payload) => handlers.message(payload, topic))
  client.on('error', (error) => handlers.error(mqttQuality(error), mqttQuality(error) === 'unauthorized' ? '上游未授权' : '无法连接'))
  client.on('close', handlers.close)
  return { close: () => client.end(true) }
}

async function connectSse(config, secret, handlers) {
  const target = await streamDestination(config)
  let response
  const req = target.get(target.url, {
    agent: false,
    lookup: target.lookup,
    headers: { Accept: 'text/event-stream', ...(secret ? { Authorization: 'Bearer ' + secret } : {}) },
  }, (res) => {
    response = res
    const status = res.statusCode ?? 0
    if (res.socket.remoteAddress !== target.ip) {
      res.destroy()
      handlers.error('error', '目标未批准', true)
      return
    }
    if (status !== 200) {
      res.destroy()
      handlers.error(httpQuality(status), 'HTTP ' + status)
      return
    }
    if (!/^text\/event-stream(?:;|$)/i.test(res.headers['content-type'] ?? '')) {
      res.destroy()
      handlers.error('error', '上游不是 SSE')
      return
    }
    req.setTimeout(0)
    handlers.open()
    res.setEncoding('utf8')
    let buffer = ''
    let lines = []
    const dispatch = () => {
      if (lines.length) handlers.message(lines.join('\n'))
      lines = []
    }
    res.on('data', (chunk) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > MAX_MESSAGE * 2) {
        res.destroy()
        handlers.error('error', '消息超过 1 MiB')
        return
      }
      const parts = buffer.split(/\r?\n/)
      buffer = parts.pop() ?? ''
      for (const line of parts) {
        if (!line) dispatch()
        else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart())
      }
    })
    res.on('end', handlers.close)
    res.on('close', handlers.close)
    res.on('error', () => handlers.error('offline', '连接中断'))
  })
  req.setTimeout(5000, () => {
    req.destroy()
    handlers.error('offline', '连接超时')
  })
  req.on('error', () => handlers.error('offline', '无法连接'))
  return { close: () => { req.destroy(); response?.destroy() } }
}

async function connectWs(config, secret, handlers) {
  const target = await streamDestination(config)
  const socket = new WebSocket(config.endpoint, {
    agent: false,
    lookup: target.lookup,
    headers: secret ? { Authorization: 'Bearer ' + secret } : {},
    handshakeTimeout: 5000,
    maxPayload: MAX_MESSAGE,
  })
  socket.on('open', () => {
    if (socket._socket.remoteAddress !== target.ip) {
      socket.terminate()
      handlers.error('error', '目标未批准', true)
    } else handlers.open()
  })
  socket.on('message', (data, binary) => {
    if (binary) handlers.message('{')
    else handlers.message(data)
  })
  socket.on('unexpected-response', (_req, res) => {
    handlers.error(httpQuality(res.statusCode ?? 0), 'HTTP ' + res.statusCode)
    res.destroy()
  })
  socket.on('error', (error) => handlers.error(/401|403/.test(error.message) ? 'unauthorized' : 'offline', '无法连接'))
  socket.on('close', handlers.close)
  return { close: () => socket.terminate() }
}
