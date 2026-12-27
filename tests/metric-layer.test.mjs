import test from 'node:test'
import assert from 'node:assert/strict'
import { metricSources } from '../apps/server/metric-sources.mjs'
import { distribution, metricLayers, missingColor, palette } from '../apps/studio/metric-layer.ts'
import { disconnectReadings, refreshReadings } from '../apps/studio/readings.ts'
import { viewerScene } from '../packages/scene-contract/visibility.ts'

const numeric = { label: '压力', unit: 'MPa', fieldPath: '/sensor1', valueType: 'number' }
const extra = { ...numeric, fieldPath: '/sensor2' }
const bindings = [
  { ...numeric, id: 'a', fields: [extra, { ...numeric, valueType: 'string' }, extra] },
  { ...numeric, id: 'b', fields: [{ ...extra, unit: 'kPa' }, extra] },
  { ...numeric, id: 'c', fieldPath: '/different' },
  { ...numeric, id: 'hidden', fieldPath: '/private' },
]
const scene = viewerScene({
  bindings,
  nodes: bindings.map(({ id }) => ({ id, bindingId: id, hidden: id === 'hidden' })),
})
const manifest = {
  cards: Object.fromEntries(scene.bindings.map(binding => [binding.id, binding])),
  metricSources: metricSources(scene.bindings),
}
const live = value => ({ quality: 'live', value, validUntil: 100 })
const readings = {
  a: { ...live(-2), fields: [live(0), live('text'), live(0)] },
  b: { ...live(8), fields: [live(1000), live(1)] },
  c: live(3),
}
function layers(values, nodes = scene.nodes) {
  return metricLayers(nodes, manifest, node => node.bindingId, node => values[node.id])
}

test('separates unit, primary/extra and mapping, even when field order varies', () => {
  const groups = layers(readings)
  assert.deepEqual(groups.map(group => group.entries.map(entry => entry.reading.value)), [[-2, 8], [0, 1], [1000], [3]])
  assert.equal(new Set(groups.map(group => group.label)).size, 4)
  assert.doesNotMatch(JSON.stringify(manifest.metricSources), /sensor|hidden|private|different/)
  assert.deepEqual(distribution(groups[0]).colors, {a: palette[0], b: palette[4]})
  assert.deepEqual(distribution(groups[1]).counts, [1, 0, 0, 0, 1])
})

test('empty scope, single device and constant values do not invent a range', () => {
  assert.deepEqual(layers(readings, []), [])
  const single = distribution(layers(readings, [scene.nodes[0]])[1])
  assert.equal(single.live, 1)
  assert.equal(single.min, 0)
  assert.equal(single.max, 0)
  assert.equal(single.colors.a, palette[2])
  assert.deepEqual(distribution(layers({ ...readings, b: live(-2) })[0]).counts, [0, 0, 2, 0, 0])
})

test('expiry, disconnect, missing fields and bad readings leave the scale until recovery', () => {
  const key = layers(readings)[1].key
  for (const [values, quality] of [
    [refreshReadings(readings, 101), 'stale'],
    [disconnectReadings(readings), 'offline'],
    [{ a: live(1), b: live(2) }, 'no_data'],
    [{ a: {quality:'error'}, b: {quality:'error'} }, 'error'],
  ]) {
    const group = layers(values, scene.nodes.slice(0, 2))[1]
    assert.equal(group.key, key)
    assert.equal(group.entries[0].reading.quality, quality)
    const scale = distribution(group)
    assert.equal(scale.live, 0)
    assert.equal(scale.min, null)
    assert.equal(scale.max, null)
    assert.equal(scale.colors.a, missingColor)
  }
  assert.equal(distribution(layers(readings)[1]).live, 2)
})
