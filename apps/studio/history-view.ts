export interface HistoryMetricOption {
  value: string
  label: string
  unit: string
  precision?: number
}
export interface HistoryField {
  id?: string
  label: string
  unit: string
  precision?: number
  valueType?: 'number' | 'string' | 'boolean'
}
export interface HistoryCard {
  metricRef?: string
  label: string
  unit: string
  precision?: number
  valueType?: 'number' | 'string' | 'boolean'
  fields?: HistoryField[]
}
export function historyMetricOptions(card: HistoryCard): HistoryMetricOption[] {
  return [
    ...(card.metricRef && card.valueType === 'number' ? [{ value: card.metricRef, label: card.label, unit: card.unit, precision: card.precision }] : []),
    ...(card.fields ?? []).flatMap(field => field.id && field.valueType === 'number'
      ? [{ value: field.id, label: field.label, unit: field.unit, precision: field.precision }]
      : []),
  ]
}

export type HistoryRange = '4h' | '24h' | '7d'
export type HistoryAggregation = 'avg' | 'min' | 'max' | 'last'
export function buildHistoryQuery(options: {
  device: string
  metric: string
  range: HistoryRange
  now: number
  timeZone?: string
  intervalSeconds?: string
  aggregation?: HistoryAggregation
}) {
  const durations = { '4h': 4 * 3600000, '24h': 24 * 3600000, '7d': 7 * 86400000 }
  const duration = durations[options.range]
  if (!duration || !Number.isFinite(options.now) || !options.device || !options.metric) throw Error('历史查询范围无效')
  const intervalSeconds = options.intervalSeconds ?? '3600'
  if (!['60', '900', '3600', '86400'].includes(intervalSeconds)) throw Error('历史粒度无效')
  const aggregation = options.aggregation ?? 'avg'
  if (!['avg', 'min', 'max', 'last'].includes(aggregation)) throw Error('历史聚合方式无效')
  const timeZone = options.timeZone ?? 'Asia/Shanghai'
  new Intl.DateTimeFormat('en-US', { timeZone }).format()
  return {
    device: options.device, metric: options.metric,
    from: new Date(options.now - duration).toISOString(), to: new Date(options.now).toISOString(),
    timeZone, intervalSeconds, aggregation,
  }
}

export interface HistoryPoint {
  start: string
  end: string
  value: number | null
  sampleCount: number
}
export interface HistoryBody {
  schema: 'work-history@1'
  status: 'ok' | 'empty' | 'stale' | 'unavailable'
  source: { source: string; quality: 'live' | 'stale' | 'unavailable'; lastSuccessAt: string | null; reason: string }
  deviceRef: string
  metricRef: string
  label: string
  unit: string
  precision?: number
  valueType: 'number'
  from: string
  to: string
  timeZone: string
  intervalSeconds: number
  aggregation: HistoryAggregation
  points: HistoryPoint[]
  sampleCount: number
  completeBuckets: number
  completeness: number
}
export function historySegments(points: HistoryPoint[]) {
  const segments: HistoryPoint[][] = []
  let segment: HistoryPoint[] = []
  for (const point of points) {
    if (typeof point.value === 'number' && Number.isFinite(point.value)) segment.push(point)
    else if (segment.length) {
      segments.push(segment)
      segment = []
    }
  }
  if (segment.length) segments.push(segment)
  return segments
}
export function formatHistoryTime(value: string, timeZone: string) {
  try {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return '时间无效'
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const part = (type: string) => parts.find(item => item.type === type)?.value ?? ''
    return `${part('month')}/${part('day')} ${part('hour')}:${part('minute')}`
  } catch { return '时间无效' }
}
