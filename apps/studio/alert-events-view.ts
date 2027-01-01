import { formatLedgerTime } from './device-ledger.ts'

type Device = { id: string; name: string }
type AlertEvent = {
  source: string
  key: string
  deviceRef: string
  occurredAt: string
  changedAt: string
  severity: 'critical' | 'warning' | 'info'
  state: string
  location: { sceneRef: string | null; nodeRef: string | null; label: string }
}
type AlertSource = { source: string; quality: 'live' | 'stale' | 'unavailable'; lastSuccessAt: string | null; reason: string }
type AlertEventBody = {
  sources: AlertSource[]
  deviceCount: number
  eventCount: number
  events: AlertEvent[]
}

export function projectAlertEventView(body: AlertEventBody, devices: Device[], query = '') {
  const byId = new Map(devices.map(device => [device.id, device]))
  const events = body.events.map(event => ({ ...event, name: byId.get(event.deviceRef)?.name ?? event.deviceRef }))
  const text = query.trim().toLowerCase()
  const filtered = events.filter(event => [event.name, event.deviceRef, event.key, event.source, event.location.label]
    .some(value => String(value ?? '').toLowerCase().includes(text)))
  const sources = body.sources.map(source => ({ ...source, lastSuccessLabel: formatLedgerTime(source.lastSuccessAt) }))
  const status = sources.some(source => source.quality === 'unavailable') ? 'unavailable' :
    sources.some(source => source.quality === 'stale') ? 'stale' : body.eventCount === 0 ? 'empty' : 'live'
  return { events: filtered, sources, status, eventCount: body.eventCount, deviceCount: body.deviceCount }
}

export function alertSeverityLabel(severity: AlertEvent['severity']) {
  return severity === 'critical' ? '严重' : severity === 'warning' ? '告警' : '提示'
}

export function alertQualityLabel(quality: AlertSource['quality']) {
  return quality === 'live' ? '实时' : quality === 'stale' ? '过期' : '不可用'
}
