import assert from 'node:assert/strict'
import test from 'node:test'
import { canReuseOn, reuseBinding, validReuseIdentity } from '../apps/studio/binding-reuse.ts'

const source = {
  id: 'source-binding', deviceInstanceId: 'source-instance', externalDeviceId: 'A',
  sourceVersion: 'source', itemsPath: '/items', deviceIdPath: '/id',
  sourceTimestampPath: '/time', fieldPath: '/metrics/pressure',
  title: 'Source', label: 'Pressure', unit: 'kPa', valueType: 'number',
  precision: 2, maxAgeSeconds: 30, threshold: 100,
  fields: [{ label: 'Temperature', unit: '°C', fieldPath: '/temperature', valueType: 'number' }],
  rules: [{ op: 'gte', operand: 120, status: 'critical' }],
  links: [{ label: 'Source link', url: 'https://example.com' }], note: 'Source only',
}
const target = { id: 'target', name: 'Target' }

test('only unbound editable objects are eligible, including inherited locks and bindings', () => {
  const nodes = [
    target,
    { id: 'direct', bindingId: 'existing' },
    { id: 'locked', locked: true, kind: 'group' },
    { id: 'child', parentId: 'locked' },
    { id: 'group', kind: 'group' },
    { id: 'inherited', kind: 'hotspot', parentId: 'direct', inherit: true },
  ]
  assert.deepEqual(nodes.filter(node => canReuseOn(node, nodes)), [target])
})

test('identity must be explicitly entered and differ from the source identity', () => {
  for (const input of ['', '  ', ' A ', '<B>', 'X'.repeat(81), 'B\nC']) {
    assert.equal(validReuseIdentity(input, source), false)
  }
  assert.equal(validReuseIdentity(' B ', source), true)
})

test('reuse creates independent identifiers and mappings without source-only context', () => {
  const ids = ['new-binding', 'new-instance']
  const copy = reuseBinding(source, target, ' B ', () => ids.shift())
  assert.deepEqual([copy.id, copy.deviceInstanceId, copy.externalDeviceId, copy.title],
    ['new-binding', 'new-instance', 'B', 'Target'])
  assert.deepEqual(copy.fields, source.fields)
  assert.deepEqual(copy.rules, source.rules)
  assert.equal(copy.sourceVersion, source.sourceVersion)
  assert.equal(copy.fieldPath, source.fieldPath)
  assert.equal(copy.links, undefined)
  assert.equal(copy.note, undefined)
  copy.fields[0].label = 'Updated'
  copy.rules[0].operand = 140
  assert.equal(source.fields[0].label, 'Temperature')
  assert.equal(source.rules[0].operand, 120)
})
