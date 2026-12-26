// Original, metre-scale modular scenery. Run with Node 22 after npm ci.
import { writeFileSync } from 'node:fs'
import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer()
    this.onloadend()
  }
}

const ink = 0x101c2b,
  graphite = 0x283950,
  steel = 0x72879e,
  porcelain = 0xc9d9e7
const teal = 0x089fba,
  blue = 0x2261bc,
  copper = 0xe57d33,
  amber = 0xffb02d
const ice = 0xbcfaff,
  aqua = 0x34def5
const supplyPaint = 0xad714d,
  returnPaint = 0x397887,
  motorPaint = 0x315a84,
  motorFins = 0x456e93,
  floorCoating = 0x545e67,
  edgeCoating = 0x3d4755
const metal = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.22 })
const paint = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.64, metalness: 0.04 })
const floor = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 })
const strip = new T.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.72,
  emissive: new T.Color(0x257c97).multiplyScalar(0.35),
})
const batches = new Map([
  [metal, []],
  [paint, []],
  [floor, []],
  [strip, []],
])
const finishes = new Map([
  [supplyPaint, paint], [returnPaint, paint], [motorPaint, paint], [motorFins, paint],
  [floorCoating, floor], [edgeCoating, floor],
  [ice, strip], [aqua, strip],
])

// Bake local transforms into vertex colours and batch geometry by finish.
function part(geometry, color, x, y, z) {
  const material = finishes.get(color) ?? metal
  const tint = new T.Color(color)
  const vertices = geometry.getAttribute('position').count
  const colors = new T.BufferAttribute(new Float32Array(vertices * 3), 3)
  for (let i = 0; i < vertices; i++) colors.setXYZ(i, tint.r, tint.g, tint.b)
  geometry.setAttribute('color', colors)
  geometry.deleteAttribute('uv')
  geometry.translate(x, y, z)
  batches.get(material).push(geometry)
}
function box(color, x, y, z, w, h, d, yaw = 0) {
  part(new T.BoxGeometry(w, h, d).rotateY(yaw), color, x, y, z)
}
function drum(color, x, y, z, r, h, axis = 'y', segments = 16) {
  const geo = new T.CylinderGeometry(r, r, h, segments)
  if (axis === 'x') geo.rotateZ(-Math.PI / 2)
  if (axis === 'z') geo.rotateX(Math.PI / 2)
  part(geo, color, x, y, z)
}
async function save(name) {
  const model = new T.Group()
  for (const [material, pieces] of batches) {
    if (pieces.length) model.add(new T.Mesh(mergeGeometries(pieces), material))
    pieces.length = 0
  }
  const bytes = await new GLTFExporter().parseAsync(model, { binary: true })
  writeFileSync(
    new URL('../apps/server/templates/' + name + '.glb', import.meta.url),
    Buffer.from(bytes),
  )
}

// Stroked architectural wayfinding, in wall-local XY or floor-local XZ.
const glyphs = {
  D: ['00 04 24 33 31 20 00'],
  C: ['34 04 00 30'],
  W: ['04 00 12 20 24'],
  P: ['00 04 34 32 02'],
  0: ['00 04 34 30 00'],
  1: ['13 24 20', '10 30'],
  2: ['04 34 32 02 00 30'],
  3: ['04 34 30 00', '02 32'],
  4: ['04 02 32', '34 30'],
  '/': ['00 24'],
}
function sign(text, x, y, z, size, color, floor = false) {
  for (const letter of text) {
    for (const line of glyphs[letter]) {
      const points = line.split(' ').map((pair) => [Number(pair[0]), Number(pair[1])])
      for (let i = 1; i < points.length; i++) {
        const [a, b] = points[i - 1],
          [c, d] = points[i]
        const beam = new T.BoxGeometry((Math.hypot(c - a, d - b) + 0.4) * size, 0.52 * size, 0.013)
        beam.rotateZ(Math.atan2(d - b, c - a))
        beam.translate(((a + c) * size) / 2, ((b + d) * size) / 2, 0)
        if (floor) beam.rotateX(-Math.PI / 2)
        part(beam, color, x, y, z)
      }
    }
    x += 4.6 * size
  }
}

function hall(pump) {
  // Cutaway plinth, expansion joints and illuminated perimeter reveal.
  box(ink, 0, -0.33, 0, 16.22, 0.48, 10.22)
  box(steel, 0, -0.14, 0, 16.12, 0.04, 10.12)
  box(graphite, 0, -0.055, 0, 16.04, 0.09, 10.04)
  for (let i = -8; i < 8; i++)
    for (let j = -5; j < 5; j++) {
      const boundary = i === -8 || j === -5
      box(
        pump ? (boundary ? edgeCoating : floorCoating) : (boundary ? 0x394b63 : 0x506780),
        i + 0.5,
        -0.012,
        j + 0.5,
        0.986,
        0.024,
        0.986,
      )
    }
  for (const x of [-6, -2, 2, 6]) {
    box(aqua, x, -0.29, 5.117, 3.68, 0.026, 0.016)
    box(ink, x + 0.1, -0.45, 5.117, 2.9, 0.046, 0.018)
  }
  box(aqua, 8.12, -0.29, 0, 0.025, 0.026, 9.66)
  // Back service wall and side return, with recessed bays and column caps.
  box(graphite, 0, 1.83, -4.94, 16, 3.7, 0.22)
  box(graphite, -7.9, 1.83, 0, 0.22, 3.7, 10)
  for (let x = -7; x <= 7; x += 2) {
    box(0x435674, x, 1.83, -4.8, 1.96, 3.6, 0.07)
    box(ink, x, 3.18, -4.746, 1.68, 0.49, 0.07)
    for (let i = 0; i < 4; i++) box(steel, x, 3.02 + i * 0.102, -4.702, 1.58, 0.029, 0.06)
    box(ice, x, 2.76, -4.66, 1.58, 0.052, 0.12)
  }
  for (let z = -4; z <= 4; z += 2) {
    box(0x425571, -7.75, 1.8, z, 0.1, 3.6, 1.95)
    box(ink, -7.67, 1.58, z, 0.08, 1.86, 1.62)
    for (let i = 0; i < 10; i++) box(steel, -7.59, 0.73 + i * 0.18, z, 0.12, 0.045, 1.54)
    box(ice, -7.57, 2.8, z, 0.13, 0.05, 1.63)
  }
  for (let x = -8; x <= 8; x += 4) {
    box(ink, x, 1.9, -4.73, 0.23, 3.8, 0.45)
    box(steel, x, 1.87, -4.48, 0.16, 3.74, 0.07)
    box(aqua, x, 2.99, -4.435, 0.045, 1.16, 0.03)
  }
  for (let z = -3; z <= 5; z += 4) box(steel, -7.71, 1.9, z, 0.46, 3.8, 0.2)
  box(steel, 0, 3.74, -4.82, 16.3, 0.14, 0.53)
  box(steel, -7.81, 3.74, 0, 0.52, 0.14, 10.18)
  box(ink, 0, 1.52, -4.6, 3.52, 2.2, 0.14)
  box(pump ? copper : teal, 0, 1.03, -4.51, 3.48, 0.085, 0.04)
  sign(pump ? 'WP/02' : 'DC/01', -1.33, 1.4, -4.51, 0.125, ice)
  for (const x of [-7.27, 7.27]) box(pump ? amber : teal, x, 0.006, 0.12, 0.046, 0.01, 9.24)
}

function serverRoom() {
  hall(false)
  // Central anti-static aisle, air grilles and equipment tracks.
  box(0x1b4e66, 0, 0.009, 0.25, 2, 0.016, 9.46)
  for (const side of [-1, 1]) {
    box(aqua, side * 0.96, 0.021, 0.2, 0.028, 0.014, 9.46)
    for (const z of [-2, 1.65]) {
      const x = side * 3.51
      box(ink, x, 0.026, z, 4.88, 0.052, 1.44)
      box(steel, x, 0.067, z, 4.81, 0.035, 1.35)
      box(ink, x, 0.012, z + 1.23, 4.75, 0.02, 0.71)
      for (let i = 0; i < 49; i++) box(steel, x - 2.3 + i * 0.096, 0.026, z + 1.23, 0.043, 0.012, 0.65)
      box(teal, x, 0.016, z + 1.68, 4.87, 0.014, 0.05)
    }
    for (const z of [-0.78, 2.86])
      sign(z < 0 ? '02' : '01', side * 6.57 - 0.37, 0.02, z, 0.087, porcelain, true)
    for (const z of [-3.45, 0.38, 4.27])
      for (let i = 0; i < 3; i++)
        box(ice, 0.21 * side, 0.022, z + 0.18 * i, 0.5, 0.012, 0.059, -side * 0.56)
  }
}

function serverRack() {
  box(ink, 0, 1.26, 0, 0.912, 2.51, 1.17)
  box(0x31415a, 0, 1.28, 0, 0.928, 2.42, 1.13)
  for (const x of [-0.438, 0.438]) box(steel, x, 1.29, 0.593, 0.032, 2.41, 0.048)
  box(ink, 0, 2.52, 0, 0.9, 0.04, 1.15)
  for (const z of [-0.28, 0.28]) {
    drum(graphite, 0, 2.549, z, 0.215, 0.025)
    for (let i = -3; i <= 3; i++) box(ink, i * 0.047, 2.565, z, 0.022, 0.01, 0.27)
  }
  for (let i = 0; i < 12; i++) {
    const y = 0.215 + i * 0.179
    box(i % 4 === 0 ? 0x435773 : graphite, 0, y, 0.606, 0.81, 0.144, 0.048)
    for (const x of [-0.26, -0.04, 0.18]) box(ink, x, y, 0.636, 0.185, 0.085, 0.015)
    box(i % 4 === 0 ? aqua : steel, 0.341, y, 0.637, 0.058, 0.042, 0.018)
  }
  box(steel, 0, 2.37, 0.616, 0.79, 0.108, 0.042)
  box(ice, -0.18, 2.37, 0.643, 0.3, 0.04, 0.014)
}
function tray() {
  for (const offset of [-0.19, 0.19]) box(0x46596a, 0, 0, offset, 13.9, 0.13, 0.045)
  for (let i = -24; i <= 24; i++) box(graphite, i * 0.282, -0.039, 0, 0.062, 0.055, 0.39)
  for (const z of [-0.105, 0, 0.105]) drum(z ? 0x356878 : 0x89724c, 0, 0.031, z, 0.044, 13.91, 'x', 8)
  for (const x of [-6.84, -1.24, 1.24, 6.84]) {
    box(graphite, x, -1.56, 0, 0.085, 3.12, 0.22)
    box(steel, x, -0.27, 0, 0.15, 0.33, 0.25)
  }
}
function coolingUnit() {
  box(ink, 0, 1.28, 0, 1.04, 2.56, 1.2)
  box(porcelain, 0, 1.31, 0, 1, 2.44, 1.24)
  box(graphite, 0, 1.23, 0.64, 0.87, 2.08, 0.068)
  for (let i = 0; i < 18; i++) box(steel, 0, 0.29 + i * 0.096, 0.68, 0.79, 0.036, 0.06)
  box(aqua, 0, 2.11, 0.684, 0.52, 0.042, 0.025)
  drum(graphite, 0, 2.585, 0, 0.44, 0.046)
  for (let i = 0; i < 6; i++) box(steel, 0, 2.616, 0, 0.84, 0.025, 0.045, (Math.PI * i) / 6)
}

function pumpHouse() {
  hall(true)
  // Raised service deck, stair treads, railing and pump pad markings.
  box(ink, -5.52, 0.26, -0.23, 3.57, 0.52, 7.65)
  box(steel, -5.52, 0.55, -0.23, 3.6, 0.06, 7.71)
  for (let i = 0; i < 3; i++) {
    box(graphite, -5.5, 0.09 + i * 0.09, 4.38 - i * 0.31, 1.94, 0.18 + i * 0.18, 0.31)
    box(amber, -5.5, 0.18 + i * 0.18, 4.52 - i * 0.31, 1.94, 0.024, 0.034)
  }
  for (const x of [-7.17, -3.89]) {
    for (const z of [-3.91, -2.08, -0.25, 1.58, 3.41]) drum(amber, x, 1.09, z, 0.039, 1.05, 'y', 8)
    for (const y of [1.14, 1.62]) drum(amber, x, y, -0.25, 0.035, 7.4, 'z', 8)
  }
  box(ink, -2.86, 0.009, 0.2, 0.45, 0.016, 8.78)
  for (let i = 0; i < 72; i++) box(steel, -2.86, 0.025, -4 + i * 0.12, 0.41, 0.018, 0.048)
  for (let i = 0; i < 4; i++) {
    const z = -3 + i * 2
    sign('0' + (4 - i), -2.21, 0.02, z + 0.24, 0.103, porcelain, true)
    for (const side of [-1, 1]) box(amber, 0.07, 0.011, z + side * 0.746, 2.8, 0.018, 0.041)
    for (let j = 0; j < 6; j++) box(amber, 1.8 + j * 0.15, 0.013, z, 0.075, 0.017, 0.4, -0.48)
  }
}
function pumpUnit() {
  box(graphite, 0, 0.083, 0, 2.6, 0.166, 1.2)
  box(steel, 0, 0.18, 0, 2.56, 0.05, 1.16)
  box(ink, -0.03, 0.25, 0, 2.22, 0.09, 0.76)
  drum(motorPaint, -0.47, 0.74, 0, 0.428, 1.22, 'x', 24)
  for (let i = 0; i < 14; i++) drum(motorFins, -0.91 + i * 0.071, 0.74, 0, 0.466, 0.031, 'x')
  drum(ink, -1.1, 0.74, 0, 0.386, 0.053, 'x')
  box(motorPaint, -0.46, 1.17, 0, 0.39, 0.24, 0.48)
  box(steel, -0.46, 1.3, 0, 0.42, 0.046, 0.51)
  drum(amber, 0.25, 0.74, 0, 0.228, 0.29, 'x')
  drum(motorPaint, 0.635, 0.74, 0, 0.502, 0.51, 'x', 24)
  drum(steel, 0.635, 1.25, 0, 0.16, 0.35)
  drum(supplyPaint, 0.635, 1.4, 0, 0.243, 0.096)
  drum(steel, 1.02, 0.74, 0, 0.18, 0.26, 'x')
  drum(returnPaint, 1.16, 0.74, 0, 0.26, 0.08, 'x')
}
function manifold() {
  for (const z of [-3, -1, 1, 3]) {
    drum(returnPaint, 2.24, 0.74, z, 0.18, 2.12, 'x')
    drum(supplyPaint, 0.635, 1.73, z, 0.16, 0.56)
    const bend = new T.TorusGeometry(0.38, 0.16, 12, 10, Math.PI / 2).rotateZ(Math.PI / 2)
    part(bend, supplyPaint, 1.015, 2.01, z)
    drum(supplyPaint, 3.21, 2.39, z, 0.16, 4.39, 'x')
    for (const [y, x] of [
      [0.74, 2.21],
      [2.39, 4.15],
    ]) {
      for (const dx of [-0.19, 0.19]) drum(steel, x + dx, y, z, 0.265, 0.084, 'x')
      drum(graphite, x, y, z, 0.227, 0.322, 'x')
      drum(steel, x, y + 0.3, z, 0.046, 0.31)
      part(new T.TorusGeometry(0.199, 0.033, 6, 14).rotateX(Math.PI / 2), amber, x, y + 0.47, z)
      box(amber, x, y + 0.47, z, 0.39, 0.037, 0.037)
    }
  }
  for (const [x, y, color] of [
    [3.3, 0.74, returnPaint],
    [5.4, 2.39, supplyPaint],
  ]) {
    drum(color, x, y, -0.41, 0.31, 8.94, 'z', 24)
    for (const z of [-4, -2, 0, 2, 4]) {
      drum(steel, x, y, z, 0.376, 0.12, 'z')
      box(graphite, x, (y - 0.27) / 2, z, 0.25, y - 0.27, 0.23)
      box(steel, x, 0.077, z, 0.73, 0.154, 0.53)
    }
    drum(graphite, x, y, 4.088, 0.291, 0.055, 'z')
  }
}
function tank() {
  drum(graphite, 0, 0.106, 0, 0.94, 0.212)
  drum(porcelain, 0, 1.49, 0, 0.837, 2.57, 'y', 32)
  part(
    new T.SphereGeometry(0.838, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.48, 1),
    porcelain,
    0,
    2.77,
    0,
  )
  for (const y of [0.31, 2.7]) drum(teal, 0, y, 0, 0.862, 0.162, 'y', 24)
  drum(steel, 0, 3.2, 0, 0.21, 0.25)
  drum(blue, 0, 3.36, 0, 0.31, 0.086)
  box(graphite, 0, 1.5, 0.843, 0.39, 1.87, 0.081)
  for (let i = 0; i < 10; i++) box(steel, 0, 0.72 + 0.17 * i, 0.892, 0.32, 0.04, 0.024)
}

serverRoom()
await save('机房建筑')
serverRack()
await save('机列单柜')
tray()
await save('走线桥架')
coolingUnit()
await save('列间空调')
pumpHouse()
await save('泵房建筑')
pumpUnit()
await save('泵组底座与电机')
manifold()
await save('双路管汇')
tank()
await save('立式罐')
