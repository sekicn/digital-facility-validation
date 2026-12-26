import { unavailable, type Reading, type Readings } from '../../packages/data-contract/index.ts'

// A snapshot can retain its captured value. An expired stream must discard it.
function refresh(reading: Reading, now: number, snapshot: boolean): Reading {
  const fields = reading.fields?.map((field) => refresh(field, now, snapshot))
  const expired =
    reading.quality === 'live' && reading.validUntil !== undefined && reading.validUntil <= now
  if (snapshot && reading.quality === 'live') {
    return { ...reading, quality: 'stale', status: 'unknown', reason: '离线快照', fields }
  }
  if (expired) {
    return {
      ...unavailable('stale', '已超过读数有效期'),
      receivedAt: reading.receivedAt,
      observedAt: reading.observedAt,
      fields,
    }
  }
  if (fields?.some((field, index) => field !== reading.fields?.[index])) return { ...reading, fields }
  return reading
}
export function refreshReadings(values: Readings, now: number, snapshot = false) {
  let result = values
  for (const [id, value] of Object.entries(values)) {
    const updated = refresh(value, now, snapshot)
    if (updated === value) continue
    if (result === values) result = { ...values }
    result[id] = updated
  }
  return result
}

export function disconnectReadings(values: Readings): Readings {
  return Object.fromEntries(
    Object.entries(values).map(([id, reading]) => [
      id,
      {
        ...unavailable('offline'),
        receivedAt: reading.receivedAt,
        observedAt: reading.observedAt,
      },
    ]),
  )
}
