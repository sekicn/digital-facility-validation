import type { Reading } from '../../packages/data-contract'

export function inspectionPriority(reading: Reading) {
  const severity = reading.status === 'critical' ? 200 : reading.status === 'warning' ? 100 : 0
  const quality = reading.quality === 'live' ? 30
    : ['error', 'unauthorized'].includes(reading.quality) ? 20
    : ['stale', 'offline', 'no_data'].includes(reading.quality) ? 10 : 0
  return severity + quality
}

export function buildInspectionQueue<T extends { node: { id: string }; issues: { value: Reading }[] }>(events: readonly T[]): T[] {
  return events
    .filter(event => event.issues.length > 0)
    .map((event, index) => ({ event, index }))
    .sort((a, b) => inspectionPriority(b.event.issues[0].value) - inspectionPriority(a.event.issues[0].value) || a.index - b.index)
    .map(({ event }) => event)
}

export function inspectionIndex<T extends { node: { id: string } }>(
  queue: readonly T[],
  currentId: string,
  fallback = 0,
  offset = 0,
) {
  if (!queue.length) return -1
  const current = queue.findIndex(event => event.node.id === currentId)
  const base = current >= 0 ? current : Math.min(Math.max(0, fallback), queue.length - 1)
  return Math.min(queue.length - 1, Math.max(0, base + offset))
}
