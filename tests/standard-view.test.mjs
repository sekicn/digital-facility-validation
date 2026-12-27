import test from 'node:test'
import assert from 'node:assert/strict'
import { cameraForStandardView } from '../apps/studio/standard-view.ts'

const cube = { min: [-1, -1, -1], max: [1, 1, 1] }
const close = (actual, expected, epsilon = 1e-9) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`)

test('top view targets the real center and keeps a small Z offset to avoid the polar singularity', () => {
  const view = cameraForStandardView('top', { min: [-2, -1, -3], max: [2, 1, 3] }, 16 / 9, 42)
  assert.deepEqual(view.target, [0, 0, 0])
  assert.equal(view.eye[0], 0)
  assert.ok(view.eye[1] > 1)
  assert.ok(view.eye[2] > 0)
  assert.ok(view.eye[2] / view.eye[1] < 0.01)
  assert.equal(view.fallback, false)
})

test('front, side and isometric views use distinct truthful perspective directions', () => {
  const front = cameraForStandardView('front', cube, 2, 42)
  const side = cameraForStandardView('side', cube, 2, 42)
  const iso = cameraForStandardView('iso', cube, 2, 42)
  assert.equal(front.eye[0], 0)
  assert.equal(front.eye[1], 0)
  assert.ok(front.eye[2] > 1)
  assert.equal(side.eye[1], 0)
  assert.equal(side.eye[2], 0)
  assert.ok(side.eye[0] > 1)
  assert.ok(iso.eye.every(value => value > 0))
  const expected = Math.sqrt(3) / Math.sin(21 * Math.PI / 180) * 1.2
  close(front.eye[2], expected)
})

test('narrow aspect ratios increase the fitting distance and zero-size bounds stay finite', () => {
  const wide = cameraForStandardView('front', cube, 2, 42)
  const narrow = cameraForStandardView('front', cube, 0.5, 42)
  assert.ok(narrow.eye[2] > wide.eye[2])
  const point = cameraForStandardView('iso', { min: [2, 3, 4], max: [2, 3, 4] }, 1, 42)
  assert.deepEqual(point.target, [2, 3, 4])
  assert.ok(point.eye.every(Number.isFinite))
  assert.ok(Math.hypot(...point.eye.map((value, index) => value - point.target[index])) > 0)
})

test('empty scenes use an explicit fallback and invalid camera inputs degrade safely', () => {
  const empty = cameraForStandardView('top', null, 0, NaN)
  assert.equal(empty.fallback, true)
  assert.ok(empty.eye.every(Number.isFinite))
  assert.ok(empty.target.every(Number.isFinite))
  assert.ok(empty.eye[1] > 0)
})

test('invalid bounds and unknown view names are rejected instead of producing NaN cameras', () => {
  for (const bounds of [
    { min: [2, 0, 0], max: [1, 1, 1] },
    { min: [NaN, 0, 0], max: [1, 1, 1] },
    { min: [0, 0, 0], max: [Infinity, 1, 1] },
  ]) assert.throws(() => cameraForStandardView('front', bounds, 1, 42), /范围/)
  assert.throws(() => cameraForStandardView('unknown', cube, 1, 42), /视角/)
})
