function fail(code, message) {
  throw Object.assign(Error(message), { publicCode: code })
}
function time(value, code, label) {
  if (typeof value !== 'string' || value.length > 64 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))
    fail(code, label + '应为带时区的 ISO 8601 时间')
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) fail(code, label + '无效')
  return parsed
}
function publicRef(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/.test(value)) fail(400, label + '无效')
  return value
}

export function parseWorkHistoryQuery(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) fail(400, '历史查询参数无效')
  const keys = ['device', 'metric', 'from', 'to', 'timeZone', 'intervalSeconds', 'aggregation']
  if (Object.keys(query).some(key => !keys.includes(key)) || keys.some(key => query[key] === undefined))
    fail(400, '历史查询需要设备、测点、时间窗、时区、粒度和聚合方式')
  const device = publicRef(query.device, '公开设备引用')
  const metric = publicRef(query.metric, '公开测点引用')
  const fromMs = time(query.from, 400, '开始时间')
  const toMs = time(query.to, 400, '结束时间')
  if (toMs <= fromMs || toMs - fromMs > 7 * 86400000) fail(400, '历史时间窗必须为正且不超过 7 天')
  if (typeof query.timeZone !== 'string' || query.timeZone.length > 64 || /[\x00-\x1f]/.test(query.timeZone)) fail(400, '时区无效')
  try { new Intl.DateTimeFormat('en-US', { timeZone: query.timeZone }).format() } catch { fail(400, '时区无效') }
  if (typeof query.intervalSeconds !== 'string' || !/^\d+$/.test(query.intervalSeconds)) fail(400, '粒度应以秒表示')
  const intervalSeconds = Number(query.intervalSeconds)
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 60 || intervalSeconds > 86400) fail(400, '粒度范围为 60–86400 秒')
  if (!['avg', 'min', 'max', 'last'].includes(query.aggregation)) fail(400, '聚合方式仅支持 avg、min、max、last')
  if (Math.ceil((toMs - fromMs) / (intervalSeconds * 1000)) > 512) fail(400, '历史查询最多返回 512 个时间桶')
  return {
    device, metric, fromMs, toMs,
    from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(),
    timeZone: query.timeZone, intervalSeconds, aggregation: query.aggregation,
  }
}

export function aggregateWorkHistory({ samples, query, externalDeviceId, fieldPath }) {
  if (!Array.isArray(samples) || samples.length > 10000) fail(502, '上游历史样本数量或契约无效')
  const unique = new Map()
  for (const item of samples) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.deviceId !== 'string' || typeof item.fieldPath !== 'string')
      fail(502, '上游历史样本缺少设备或测点引用')
    if (item.deviceId !== externalDeviceId || item.fieldPath !== fieldPath) continue
    const at = time(item.time, 502, '上游历史样本时间')
    if (at < query.fromMs || at >= query.toMs) continue
    if (typeof item.value !== 'number' || !Number.isFinite(item.value)) fail(502, '上游历史样本值应为有限数值')
    const previous = unique.get(at)
    if (previous && previous.value !== item.value) fail(502, '上游历史样本时间戳冲突')
    if (!previous) unique.set(at, { at, value: item.value })
  }
  const intervalMs = query.intervalSeconds * 1000
  const bucketCount = Math.ceil((query.toMs - query.fromMs) / intervalMs)
  const buckets = Array.from({ length: bucketCount }, () => [])
  for (const item of [...unique.values()].sort((a, b) => a.at - b.at)) {
    buckets[Math.floor((item.at - query.fromMs) / intervalMs)].push(item)
  }
  let completeBuckets = 0
  const points = buckets.map((items, index) => {
    const count = items.length
    if (count) completeBuckets++
    let value = null
    if (count) {
      if (query.aggregation === 'last') value = items[count - 1].value
      else if (query.aggregation === 'min') value = Math.min(...items.map(item => item.value))
      else if (query.aggregation === 'max') value = Math.max(...items.map(item => item.value))
      else {
        value = items.reduce((sum, item) => sum + item.value, 0) / count
        if (!Number.isFinite(value)) fail(502, '上游历史聚合结果无效')
      }
    }
    return {
      start: new Date(query.fromMs + index * intervalMs).toISOString(),
      end: new Date(Math.min(query.toMs, query.fromMs + (index + 1) * intervalMs)).toISOString(),
      value, sampleCount: count,
    }
  })
  return {
    status: unique.size ? 'ok' : 'empty', points, sampleCount: unique.size,
    completeBuckets, completeness: completeBuckets / bucketCount,
  }
}

function emptyHistory(status, quality, lastSuccessAt, reason) {
  return { status, quality, lastSuccessAt, reason, points: [], sampleCount: 0, completeBuckets: 0, completeness: 0 }
}

export async function readWorkHistory({ releaseId, source, readHistory, query, cache }) {
  const key = releaseId + '\0' + source.id
  const state = cache.get(key) ?? { generation: 0, lastSuccessAt: null }
  state.generation++
  const generation = state.generation
  cache.set(key, state)
  if (cache.size > 512) cache.delete(cache.keys().next().value)
  const approved = readHistory(source.id)
  if (approved.quality) return emptyHistory('unavailable', 'unavailable', state.lastSuccessAt, approved.reason || '历史来源不可用')
  const sample = await approved.fetch({
    deviceId: source.externalDeviceId, fieldPath: source.fieldPath,
    from: query.from, to: query.to, timeZone: query.timeZone,
    intervalSeconds: String(query.intervalSeconds), aggregation: query.aggregation,
  })
  if (generation !== state.generation) fail(409, '历史响应已被更新替代')
  if (sample.quality !== 'live') {
    const stale = ['stale', 'offline'].includes(sample.quality)
    return emptyHistory(stale ? 'stale' : 'unavailable', stale ? 'stale' : 'unavailable', state.lastSuccessAt, sample.reason || '历史同步失败')
  }
  if (sample.json?.samples === undefined) return emptyHistory('unavailable', 'unavailable', state.lastSuccessAt, '上游未提供历史样本')
  const result = aggregateWorkHistory({ samples: sample.json.samples, query, externalDeviceId: source.externalDeviceId, fieldPath: source.fieldPath })
  const lastSuccessAt = new Date().toISOString()
  state.lastSuccessAt = lastSuccessAt
  return { ...result, quality: 'live', lastSuccessAt, reason: '' }
}
