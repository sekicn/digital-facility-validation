import test from 'node:test'
import assert from 'node:assert/strict'
import { buildInspectionQueue, inspectionIndex, inspectionPriority } from '../apps/studio/inspection.ts'

function event(id, status = 'unknown', quality = 'live') {
  return {
    node: { id, name: id },
    issues: [{ value: { status, quality } }],
  }
}

test('real severity and data quality determine priority with stable ties', () => {
  const events = [
    event('warning', 'warning'),
    event('error', 'unknown', 'error'),
    event('critical', 'critical'),
    event('stale', 'unknown', 'stale'),
    event('unauthorized', 'unknown', 'unauthorized'),
    event('offline', 'unknown', 'offline'),
    { node: { id: 'empty', name: 'empty' }, issues: [] },
  ]
  const queue = buildInspectionQueue(events)
  assert.deepEqual(queue.map(item => item.node.id), ['critical', 'warning', 'error', 'unauthorized', 'stale', 'offline'])
  assert.ok(inspectionPriority(queue[0].issues[0].value) > inspectionPriority(queue[1].issues[0].value))
  assert.ok(inspectionPriority(queue[1].issues[0].value) > inspectionPriority(queue[2].issues[0].value))
  assert.equal(buildInspectionQueue([{ node: { id: 'empty' }, issues: [] }]).length, 0)
})

test('navigation follows the current object across reorder and clamps at both ends', () => {
  const queue = buildInspectionQueue([event('warning', 'warning'), event('critical', 'critical'), event('error', 'unknown', 'error')])
  assert.deepEqual(queue.map(item => item.node.id), ['critical', 'warning', 'error'])
  assert.equal(inspectionIndex(queue, 'critical', 0, -1), 0)
  assert.equal(inspectionIndex(queue, 'critical', 0, 1), 1)
  assert.equal(inspectionIndex(queue, 'error', 0, 1), 2)
  const reordered = [...queue].reverse()
  assert.equal(inspectionIndex(reordered, 'critical', 0), 2)
})

test('a recovered current object advances to a real remaining alert and an empty queue has no current item', () => {
  const initial = buildInspectionQueue([event('critical', 'critical'), event('warning', 'warning'), event('error', 'unknown', 'error')])
  assert.equal(initial[0].node.id, 'critical')
  const remaining = buildInspectionQueue([initial[1], initial[2]])
  assert.equal(inspectionIndex(remaining, 'critical', 0), 0)
  assert.equal(remaining[inspectionIndex(remaining, 'critical', 0)].node.id, 'warning')
  assert.equal(inspectionIndex(remaining, 'missing', 99), 1)
  assert.deepEqual(buildInspectionQueue([{ node: { id: 'recovered' }, issues: [] }]), [])
  assert.equal(inspectionIndex([], 'critical', 0), -1)
})
