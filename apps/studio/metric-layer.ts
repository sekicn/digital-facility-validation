import type { Manifest, Model } from '../../packages/scene-contract'
import { unavailable, type Reading } from '../../packages/data-contract/index.ts'

export interface MetricEntry {
  node: Model
  reading: Reading
  precision?: number
}
export interface MetricGroup {
  key: string
  label: string
  unit: string
  entries: MetricEntry[]
}

export function metricFields(card: Manifest['cards'][string], primary: Reading) {
  return [
    { label: card.label, unit: card.unit, precision: card.precision, reading: primary },
    ...(card.fields ?? []).map((field, index) => ({
      ...field,
      reading: primary.fields?.[index] ?? unavailable(primary.quality === 'live' ? 'no_data' : primary.quality),
    })),
  ]
}

export function isLiveMetric(reading: Reading): reading is Reading & { value: number } {
  return reading.quality === 'live' && typeof reading.value === 'number' && Number.isFinite(reading.value)
}

export function metricLayers(
  scoped: Model[],
  manifest: Manifest,
  bindingId: (node: Model) => string | null,
  readingFor: (node: Model) => Reading,
) {
  const groups = new Map<string, MetricGroup>()
  for (const node of scoped) {
    const id = bindingId(node)
    const card = id && manifest.cards[id]
    const sources = id && manifest.metricSources?.[id]
    if (!card || !sources) continue
    const seen = new Set<string>()
    for (const [index, field] of metricFields(card, readingFor(node)).entries()) {
      const source = sources[index]
      if (!source || !field.label) continue
      const role = index === 0 ? '主指标' : '附加字段'
      const key = JSON.stringify([field.label, field.unit, role, source])
      if (seen.has(key)) continue
      seen.add(key)
      const label = [field.label, field.unit, role + ' ' + source].filter(Boolean).join(' · ')
      const group = groups.get(key) ?? { key, label, unit: field.unit, entries: [] }
      const reading = field.reading.quality === 'live' && !isLiveMetric(field.reading)
        ? unavailable('no_data') : field.reading
      group.entries.push({ node, reading, precision: field.precision })
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

export const palette = ['#60a5fa', '#22d3ee', '#5ee6b5', '#facc61', '#fc9066']
export const missingColor = '#98a8ba'

export function distribution(group: MetricGroup) {
  const live = group.entries.flatMap(({ reading }) => isLiveMetric(reading) ? [reading.value] : [])
  const min = live.length ? Math.min(...live) : null
  const max = live.length ? Math.max(...live) : null
  const colors: Record<string, string> = {}
  const counts = palette.map(() => 0)
  for (const { node, reading } of group.entries) {
    if (!isLiveMetric(reading) || min === null || max === null) {
      colors[node.id] = missingColor
      continue
    }
    const fraction = min === max ? 0.5 : (reading.value - min) / (max - min)
    const index = Math.min(palette.length - 1, Math.floor(fraction * palette.length))
    colors[node.id] = palette[index]
    counts[index]++
  }
  return { min, max, colors, counts, live: live.length }
}
