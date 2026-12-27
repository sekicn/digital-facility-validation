import test from 'node:test'
import assert from 'node:assert/strict'
import { classicSelectionIntent, pointerGesture } from '../packages/scene-engine/intent.ts'

test('single click selects once without focusing', () => {
  assert.equal(pointerGesture({ button: 0, distance: 3.99, enabled: true }), 'single')
  assert.deepEqual(classicSelectionIntent({ gesture: 'single', id: 'rack-a', additive: true }), {
    select: { id: 'rack-a', additive: true },
  })
  assert.deepEqual(classicSelectionIntent({ gesture: 'single', id: 'rack-a', autoFocus: false }), {
    select: { id: 'rack-a', additive: false },
  })
})

test('double click produces one focus and no additional selection, including disabled automatic focus', () => {
  assert.deepEqual(classicSelectionIntent({ gesture: 'double', id: 'rack-a' }), { focus: 'rack-a' })
  assert.deepEqual(classicSelectionIntent({ gesture: 'double', id: 'rack-a', autoFocus: false }), {})
})

test('dragging and disabled controls produce neither selection nor focus', () => {
  assert.equal(pointerGesture({ button: 0, distance: 4, enabled: true }), 'drag')
  assert.equal(pointerGesture({ button: 0, distance: 1, enabled: false }), 'disabled')
  assert.deepEqual(classicSelectionIntent({ gesture: 'drag', id: 'rack-a' }), {})
  assert.deepEqual(classicSelectionIntent({ gesture: 'double', id: 'rack-a', enabled: false }), {})
  assert.deepEqual(classicSelectionIntent({ gesture: 'disabled', id: 'rack-a' }), {})
})

test('empty hits and non-primary buttons are ignored', () => {
  assert.equal(pointerGesture({ button: 1, distance: 0, enabled: true }), 'disabled')
  assert.deepEqual(classicSelectionIntent({ gesture: 'single', id: '' }), {})
  assert.deepEqual(classicSelectionIntent({ gesture: 'double', id: '' }), {})
})
