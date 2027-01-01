function fail(code, message) {
  throw Object.assign(Error(message), { publicCode: code })
}
function eventTime(value, field) {
  if (typeof value !== 'string') fail(502, '上游活动事件契约无效：' + field)
  const time = Date.parse(value)
  if (!Number.isFinite(time)) fail(502, '上游活动事件契约无效：' + field)
  return time
}
function text(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) fail(502, '上游活动事件契约无效：' + field)
  return value
}

export function mergeAlertEvents(input, devices, now = Date.now()) {
  if (!Array.isArray(input)) fail(502, '上游活动事件契约无效：events')
  if (input.length > 256) fail(502, '上游活动事件契约无效：事件数量超限')
  const events = new Map()
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.deviceId !== 'string') fail(502, '上游活动事件契约无效：deviceId')
    const device = devices[item.deviceId]
    if (!device) continue
    const key = text(item.key, 'key', 128)
    const severity = text(item.severity, 'severity', 16)
    if (!['critical', 'warning', 'info'].includes(severity)) fail(502, '上游活动事件契约无效：severity')
    const state = text(item.state, 'state', 16)
    if (!['active', 'cleared'].includes(state)) fail(502, '上游活动事件契约无效：state')
    const occurred = eventTime(item.occurredAt, 'occurredAt')
    const changed = eventTime(item.changedAt, 'changedAt')
    if (changed < occurred || changed > now + 5000) fail(502, '上游活动事件契约无效：时间顺序')
    const previous = events.get(key)
    if (previous && previous.changed >= changed) continue
    events.set(key, {
      key, deviceRef: device.deviceRef, location: device.location,
      occurredAt: new Date(occurred).toISOString(), changedAt: new Date(changed).toISOString(),
      severity, state, changed,
    })
  }
  return [...events.values()].filter(item => item.state === 'active')
    .sort((a, b) => b.changed - a.changed || a.key.localeCompare(b.key))
    .map(({ changed, ...item }) => item)
}

export async function readAlertEvents({ releaseId, source, readSource, cache }) {
  const key = releaseId + '\0' + source.id
  const state = cache.get(key) ?? { generation: 0, events: [], lastSuccessAt: null }
  state.generation++
  const generation = state.generation
  state.lastAttemptAt = Date.now()
  cache.set(key, state)
  if (cache.size > 512) cache.delete(cache.keys().next().value)
  const approved = readSource(source.id)
  if (approved.quality) {
    return { source: source.publicId, quality: 'unavailable', lastSuccessAt: state.lastSuccessAt, reason: approved.reason, events: [] }
  }
  const sample = await approved.fetch()
  if (generation !== state.generation) fail(409, '事件响应已被更新替代')
  if (sample.quality !== 'live') {
    return { source: source.publicId, quality: 'stale', lastSuccessAt: state.lastSuccessAt, reason: sample.reason || '同步失败', events: state.events }
  }
  if (sample.json?.events === undefined) {
    return { source: source.publicId, quality: 'unavailable', lastSuccessAt: state.lastSuccessAt, reason: '上游未提供活动事件', events: state.events }
  }
  const events = mergeAlertEvents(sample.json.events, source.devices)
  const lastSuccessAt = new Date().toISOString()
  state.events = events
  state.lastSuccessAt = lastSuccessAt
  return { source: source.publicId, quality: 'live', lastSuccessAt, reason: '', events }
}
