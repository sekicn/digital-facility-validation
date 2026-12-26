// Procedural flanged vessel, positions in metres. No external resources.
import { CylinderGeometry, TorusGeometry } from 'three'
import { writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const doc = {
  asset: { version: '2.0', generator: 'scene fixture' },
  scene: 0,
  scenes: [{ nodes: [0, 1, 2] }],
  nodes: [
    { mesh: 0, translation: [0, 1, 0] },
    { mesh: 1, translation: [0, 0.22, 0] },
    { mesh: 1, translation: [0, 1.78, 0] },
  ],
  meshes: [],
  materials: [
    [0.09, 0.45, 0.6, 1],
    [0.85, 0.65, 0.26, 1],
  ].map((baseColorFactor) => ({
    pbrMetallicRoughness: { baseColorFactor, metallicFactor: 0.12, roughnessFactor: 0.5 },
  })),
  bufferViews: [],
  accessors: [],
}
const buffers = []
let size = 0
for (const g of [
  new CylinderGeometry(0.64, 0.64, 2, 32),
  new TorusGeometry(0.64, 0.065, 12, 40).rotateX(Math.PI / 2),
]) {
  const geometry = g.toNonIndexed()
  geometry.computeBoundingBox()
  const attributes = {}
  for (const key of ['position', 'normal']) {
    const { array, count } = geometry.attributes[key]
    attributes[key.toUpperCase()] = doc.accessors.length
    const bounds =
      key === 'position'
        ? { min: geometry.boundingBox.min.toArray(), max: geometry.boundingBox.max.toArray() }
        : {}
    doc.accessors.push({
      componentType: 5126,
      type: 'VEC3',
      bufferView: buffers.length,
      count,
      ...bounds,
    })
    doc.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: array.byteLength, target: 34962 })
    buffers.push(Buffer.from(array.buffer))
    size += array.byteLength
  }
  doc.meshes.push({ primitives: [{ attributes, material: doc.meshes.length }] })
}
doc.buffers = [{ byteLength: size }]
export function pack(json) {
  const raw = JSON.stringify(json)
  const text = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4))
  const words = (...values) => Buffer.from(new Uint32Array(values).buffer)
  return Buffer.concat([
    words(0x46546c67, 2, 28 + text.length + size, text.length, 0x4e4f534a),
    text,
    words(size, 0x004e4942),
    ...buffers,
  ])
}
export const valid = pack(doc)
export const external = pack({
  ...doc,
  buffers: [{ byteLength: size, uri: 'https://invalid.example/file.bin' }],
})
if (process.argv[1]?.endsWith('generate.mjs')) {
  writeFileSync(new URL('./vessel.glb', import.meta.url), valid)
  console.log('vessel.glb', valid.length, createHash('sha256').update(valid).digest('hex'))
}
