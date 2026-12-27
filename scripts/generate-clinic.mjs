import { writeFileSync } from 'node:fs'
import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer()
    this.onloadend()
  }
}

const colors = {
  ink: 0x172b3a,
  dark: 0x294252,
  steel: 0x8ea5b1,
  white: 0xe5edef,
  porcelain: 0xf4f5ef,
  floor: 0xb8c7c8,
  floorAlt: 0xaebebf,
  service: 0x536a73,
  teal: 0x1a9c9b,
  blue: 0x397b9e,
  ice: 0x9de5dc,
  wood: 0xb89470,
  cloth: 0x368b91,
  amber: 0xe8b45a,
}
const finishes = {
  ceramic: new T.MeshStandardMaterial({
    name: 'ceramic',
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.03,
  }),
  paint: new T.MeshStandardMaterial({
    name: 'powder-coated-paint',
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.1,
  }),
  metal: new T.MeshStandardMaterial({
    name: 'brushed-metal',
    vertexColors: true,
    roughness: 0.3,
    metalness: 0.72,
  }),
  fabric: new T.MeshStandardMaterial({
    name: 'contract-upholstery',
    vertexColors: true,
    roughness: 0.94,
    metalness: 0,
  }),
  wood: new T.MeshStandardMaterial({
    name: 'sealed-timber',
    vertexColors: true,
    roughness: 0.63,
    metalness: 0,
  }),
  glass: new T.MeshStandardMaterial({
    name: 'frosted-glazing',
    vertexColors: true,
    roughness: 0.22,
    metalness: 0.08,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  }),
  light: new T.MeshStandardMaterial({
    name: 'diffuse-light',
    vertexColors: true,
    roughness: 0.5,
    emissive: new T.Color(0x376f70).multiplyScalar(0.65),
  }),
}
let batches
function reset() {
  batches = new Map(Object.values(finishes).map((material) => [material, []]))
}
function part(geometry, color, x, y, z, finish = 'paint') {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  flat.deleteAttribute('uv')
  const tint = new T.Color(color)
  const count = flat.getAttribute('position').count
  const attribute = new T.BufferAttribute(new Float32Array(count * 3), 3)
  for (let i = 0; i < count; i++) attribute.setXYZ(i, tint.r, tint.g, tint.b)
  flat.setAttribute('color', attribute)
  flat.translate(x, y, z)
  batches.get(finishes[finish]).push(flat)
}
function box(color, x, y, z, w, h, d, finish = 'paint', radius = 0) {
  const geometry = radius
    ? new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, w / 2, h / 2, d / 2))
    : new T.BoxGeometry(w, h, d)
  part(geometry, color, x, y, z, finish)
}
function cylinder(color, x, y, z, radius, height, axis = 'y', finish = 'metal', segments = 24) {
  const geometry = new T.CylinderGeometry(radius, radius, height, segments)
  if (axis === 'x') geometry.rotateZ(-Math.PI / 2)
  if (axis === 'z') geometry.rotateX(Math.PI / 2)
  part(geometry, color, x, y, z, finish)
}
function ring(color, x, y, z, radius, tube = 0.025, axis = 'z') {
  const geometry = new T.TorusGeometry(radius, tube, 8, 32)
  if (axis === 'x') geometry.rotateY(Math.PI / 2)
  if (axis === 'y') geometry.rotateX(Math.PI / 2)
  part(geometry, color, x, y, z, 'metal')
}
const glyphs = {
  A: ['01110', '11011', '11011', '11111', '11011', '11011', '11011'],
  C: ['01111', '11000', '11000', '11000', '11000', '11000', '01111'],
  E: ['11111', '11000', '11000', '11110', '11000', '11000', '11111'],
  H: ['11011', '11011', '11011', '11111', '11011', '11011', '11011'],
  I: ['111', '010', '010', '010', '010', '010', '111'],
  Q: ['01110', '11011', '11011', '11011', '11011', '11110', '00111'],
  R: ['11110', '11011', '11011', '11110', '11100', '11010', '11011'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['11011', '11011', '11011', '11011', '11011', '11011', '01110'],
  V: ['11011', '11011', '11011', '11011', '11011', '01010', '00100'],
  W: ['11011', '11011', '11011', '11111', '11111', '11011', '11011'],
  0: ['01110', '11011', '11011', '11011', '11011', '11011', '01110'],
  1: ['010', '110', '010', '010', '010', '010', '111'],
  2: ['01110', '11011', '00011', '00110', '01100', '11000', '11111'],
}
function sign(text, x, y, z, size = 0.07, color = colors.ice) {
  for (const letter of text) {
    const glyph = glyphs[letter]
    if (!glyph) {
      x += size * 3
      continue
    }
    glyph.forEach((row, iy) => {
      for (const [ix, bit] of [...row].entries())
        if (bit === '1')
          box(color, x + ix * size, y + (6 - iy) * size, z, size * 0.84, size * 0.84, 0.018, 'light')
    })
    x += (glyph[0].length + 1) * size
  }
}
function medicalCross(x, y, z, size = 0.5) {
  box(colors.teal, x, y, z, size * 0.3, size, 0.035)
  box(colors.teal, x, y, z + 0.002, size, size * 0.3, 0.035)
}
function railing(x, z, length, along = 'z') {
  const count = Math.ceil(length / 1.5)
  for (let i = 0; i <= count; i++) {
    const offset = -length / 2 + (length * i) / count
    cylinder(
      colors.steel,
      x + (along === 'x' ? offset : 0),
      0.75,
      z + (along === 'z' ? offset : 0),
      0.035,
      1.15,
    )
  }
  for (const y of [0.72, 1.32]) cylinder(colors.steel, x, y, z, 0.035, length, along)
}
function architecture() {
  box(colors.ink, 0, -0.28, 0, 24.4, 0.5, 16.4, 'metal', 0.1)
  box(colors.steel, 0, -0.045, 0, 24.16, 0.06, 16.16, 'metal')
  for (let ix = 0; ix < 12; ix++) {
    for (let iz = 0; iz < 8; iz++) {
      const x = -11 + ix * 2
      const z = -7 + iz * 2
      const service = x > 4
      const corridor = !service && Math.abs(x - 1) < 1.1
      box(
        service ? colors.service : corridor ? 0x9dbbbb : (ix + iz) % 2 ? colors.floor : colors.floorAlt,
        x,
        0.015,
        z,
        1.975,
        0.06,
        1.975,
        'ceramic',
      )
    }
  }
  box(colors.white, 0, 1.83, -7.94, 24, 3.55, 0.2)
  box(colors.white, -11.94, 1.83, 0, 0.2, 3.55, 16)
  box(colors.dark, 0, 0.21, -7.8, 24, 0.24, 0.08)
  box(colors.dark, -11.8, 0.21, 0, 0.08, 0.24, 16)
  for (const x of [-10, -6, -2, 2, 6, 10]) {
    box(colors.steel, x, 1.84, -7.76, 0.16, 3.6, 0.18, 'metal')
    box(colors.ice, x, 3.46, -7.7, 0.08, 0.12, 0.08, 'light')
  }
  for (const z of [-6, -2, 2, 6]) {
    box(colors.steel, -11.76, 1.84, z, 0.18, 3.6, 0.16, 'metal')
    box(colors.blue, -11.78, 2.05, z + 1.65, 0.045, 1.45, 2.6, 'glass')
  }
  for (const [x, number] of [
    [-9.2, '01'],
    [-0.5, '02'],
  ]) {
    box(colors.dark, x, 1.25, -7.77, 1.4, 2.4, 0.1)
    box(colors.blue, x, 1.25, -7.69, 1.25, 2.28, 0.08, 'paint', 0.025)
    box(colors.glass ?? colors.blue, x, 1.73, -7.63, 0.76, 0.76, 0.035, 'glass')
    box(colors.steel, x + 0.43, 1.06, -7.57, 0.05, 0.3, 0.05, 'metal')
    sign(number, x - 0.36, 2.73, -7.68, 0.07)
  }
  medicalCross(-8.2, 2.3, -7.68, 0.58)
  sign('CARE 01', -7.65, 2.05, -7.67, 0.09)
  sign('HVAC', 6.1, 2.5, -7.67, 0.105)
  box(colors.dark, 7.9, 0.14, -0.85, 7.1, 0.22, 12.7, 'ceramic')
  for (const z of [-6.5, -2.5, 1.5, 5]) box(colors.steel, 4.39, 0.21, z, 0.08, 0.12, 3.6, 'metal')
  for (const x of [5.1, 10.8]) box(colors.amber, x, 0.26, -0.8, 0.045, 0.025, 11.8)
  railing(11.45, -0.8, 12.4)
  railing(8.05, 5.35, 6.8, 'x')
  for (let i = 0; i < 3; i++)
    box(colors.service, 8.9, 0.07 + i * 0.065, 6.45 - i * 0.35, 2.1, 0.14 + i * 0.13, 0.36, 'ceramic')
  box(colors.steel, 8.0, 2.92, -0.9, 0.85, 0.58, 12.0, 'metal', 0.035)
  for (const z of [-6.2, -3.9, 0.8, 4.4]) {
    box(colors.dark, 8.0, 2.92, z, 0.94, 0.67, 0.07, 'metal')
    box(colors.steel, 8.0, 2.48, z, 0.64, 0.42, 0.72, 'metal')
    for (let i = 0; i < 5; i++) box(colors.dark, 8.0, 2.22, z - 0.28 + i * 0.14, 0.68, 0.035, 0.055)
  }
  box(colors.dark, 8.0, 3.48, -0.9, 0.12, 0.08, 12.2)
  box(colors.ice, 0, 3.59, -7.84, 23.8, 0.045, 0.06, 'light')
  box(colors.ice, -11.84, 3.59, 0, 0.06, 0.045, 15.8, 'light')
  for (const z of [-4, 1, 5]) {
    box(colors.teal, 1.0, 0.058, z, 0.09, 0.018, 1.25)
    const left = new T.BoxGeometry(0.08, 0.018, 0.58).rotateY(-0.7)
    part(left, colors.teal, 0.8, 0.058, z - 0.48, 'paint')
    const right = new T.BoxGeometry(0.08, 0.018, 0.58).rotateY(0.7)
    part(right, colors.teal, 1.2, 0.058, z - 0.48, 'paint')
  }
  for (const x of [-9, -4, 3]) {
    box(colors.dark, x, 0.28, 7.75, 2.8, 0.05, 0.08)
    box(colors.ice, x, -0.25, 8.205, 2.7, 0.04, 0.025, 'light')
  }
}
function airHandler() {
  box(colors.dark, 0, 0.09, 0, 4.8, 0.18, 2.0, 'metal', 0.04)
  for (const x of [-2.05, 2.05])
    for (const z of [-0.73, 0.73]) box(colors.steel, x, 0.19, z, 0.32, 0.24, 0.32, 'metal')
  for (const [x, width] of [
    [-1.55, 1.48],
    [0, 1.5],
    [1.55, 1.48],
  ]) {
    box(colors.white, x, 1.19, 0, width, 1.9, 1.85, 'paint', 0.035)
    box(colors.porcelain, x, 1.18, 0.952, width - 0.14, 1.65, 0.075, 'paint', 0.025)
    box(colors.steel, x + width / 2 - 0.13, 1.12, 1.01, 0.055, 0.32, 0.055, 'metal')
    box(colors.dark, x, 0.43, 1.003, width - 0.25, 0.035, 0.025)
  }
  for (let i = 0; i < 11; i++) box(colors.dark, -1.55, 0.57 + i * 0.105, 1.01, 1.12, 0.038, 0.055)
  box(colors.dark, -0.12, 1.47, 1.018, 0.72, 0.52, 0.065, 'paint', 0.03)
  box(colors.blue, -0.12, 1.5, 1.06, 0.58, 0.32, 0.025, 'glass', 0.015)
  box(colors.ice, -0.12, 1.5, 1.077, 0.43, 0.035, 0.015, 'light')
  for (const x of [-0.32, -0.12, 0.08])
    cylinder(x === -0.12 ? colors.amber : colors.teal, x, 1.12, 1.06, 0.035, 0.025, 'z')
  cylinder(colors.dark, 1.55, 1.25, 1.015, 0.57, 0.08, 'z')
  ring(colors.steel, 1.55, 1.25, 1.075, 0.54, 0.032)
  ring(colors.steel, 1.55, 1.25, 1.11, 0.38, 0.018)
  cylinder(colors.steel, 1.55, 1.25, 1.115, 0.1, 0.06, 'z')
  for (let i = 0; i < 8; i++) {
    const angle = (Math.PI * i) / 4
    const geometry = new T.BoxGeometry(0.36, 0.075, 0.03).rotateZ(angle + 0.35)
    part(
      geometry,
      colors.steel,
      1.55 + Math.cos(angle) * 0.25,
      1.25 + Math.sin(angle) * 0.25,
      1.1,
      'metal',
    )
  }
  for (const offset of [-0.19, 0, 0.19])
    box(colors.steel, 1.55 + offset, 1.25, 1.145, 0.015, 1.0, 0.018, 'metal')
  sign('AHU', -0.61, 1.76, 1.064, 0.047, colors.ice)
  box(colors.steel, 1.48, 2.22, -0.2, 1.22, 0.3, 1.12, 'metal')
  box(colors.dark, 1.48, 2.385, -0.2, 1.34, 0.055, 1.24, 'metal')
  for (const x of [-1.82, -1.35]) {
    cylinder(colors.blue, x, 0.7, -1.05, 0.12, 0.34, 'z')
    ring(colors.steel, x, 0.7, -1.23, 0.17, 0.024)
  }
}
function seating() {
  box(colors.dark, 0, 0.32, 0, 3.35, 0.11, 0.16, 'metal', 0.025)
  for (const x of [-1.42, 1.42]) {
    box(colors.steel, x, 0.2, 0, 0.12, 0.4, 0.58, 'metal', 0.025)
    box(colors.dark, x, 0.035, 0, 0.4, 0.07, 0.75, 'metal', 0.025)
  }
  for (let i = 0; i < 4; i++) {
    const x = -1.2 + i * 0.8
    box(colors.cloth, x, 0.49, 0.03, 0.72, 0.17, 0.7, 'fabric', 0.075)
    const back = new RoundedBoxGeometry(0.72, 0.59, 0.15, 2, 0.065).rotateX(-0.12)
    part(back, colors.cloth, x, 0.87, -0.29, 'fabric')
    box(colors.steel, x, 0.66, -0.36, 0.06, 0.65, 0.07, 'metal')
    for (const side of [-0.385, 0.385]) {
      box(colors.steel, x + side, 0.69, 0.01, 0.045, 0.045, 0.65, 'metal', 0.015)
      box(colors.steel, x + side, 0.54, -0.2, 0.045, 0.3, 0.045, 'metal')
    }
  }
}
function nurseStation() {
  box(colors.wood, 0, 0.52, 0, 3.9, 1.0, 1.08, 'wood', 0.08)
  box(colors.dark, 0, 0.12, 0.55, 3.65, 0.18, 0.05)
  box(colors.porcelain, 0, 1.055, 0, 4.08, 0.11, 1.22, 'ceramic', 0.045)
  box(colors.teal, 0, 0.82, 0.557, 3.55, 0.1, 0.025)
  box(colors.wood, -1.46, 0.52, -1.05, 0.95, 1.0, 1.45, 'wood', 0.07)
  box(colors.porcelain, -1.46, 1.055, -1.05, 1.08, 0.11, 1.55, 'ceramic', 0.04)
  for (const x of [-0.9, 0.85]) {
    box(colors.dark, x, 1.17, -0.24, 0.1, 0.25, 0.12, 'metal')
    box(colors.dark, x, 1.48, -0.24, 0.83, 0.5, 0.08, 'paint', 0.035)
    box(colors.blue, x, 1.48, -0.189, 0.72, 0.39, 0.025, 'glass', 0.018)
    box(colors.ice, x, 1.48, -0.171, 0.45, 0.028, 0.012, 'light')
  }
  medicalCross(-1.42, 0.53, 0.573, 0.46)
  sign('CARE', -0.58, 0.4, 0.574, 0.068)
}
function environmentTerminal() {
  box(colors.dark, 0, 0.045, 0, 0.82, 0.09, 0.64, 'metal', 0.04)
  box(colors.white, 0, 0.82, 0, 0.64, 1.48, 0.42, 'paint', 0.065)
  box(colors.dark, 0, 1.02, 0.225, 0.52, 0.65, 0.065, 'paint', 0.035)
  box(colors.blue, 0, 1.04, 0.268, 0.43, 0.48, 0.025, 'glass', 0.025)
  box(colors.ice, 0, 1.12, 0.285, 0.3, 0.035, 0.012, 'light')
  box(colors.ice, -0.055, 0.99, 0.285, 0.2, 0.06, 0.012, 'light')
  sign('IAQ', -0.2, 1.28, 0.274, 0.027)
  for (let i = 0; i < 5; i++) box(colors.dark, 0, 0.42 + i * 0.065, 0.222, 0.34, 0.022, 0.025)
  cylinder(colors.teal, 0.19, 1.45, 0.225, 0.035, 0.025, 'z')
  box(colors.steel, 0, 1.6, 0, 0.4, 0.11, 0.3, 'metal', 0.025)
}
async function save(name, build) {
  reset()
  build()
  const model = new T.Group()
  model.name = name
  let triangles = 0
  for (const [material, geometries] of batches) {
    if (!geometries.length) continue
    const geometry = mergeGeometries(geometries)
    const mesh = new T.Mesh(geometry, material)
    mesh.name = name + ' · ' + material.name
    triangles += geometry.getAttribute('position').count / 3
    model.add(mesh)
  }
  const bytes = await new GLTFExporter().parseAsync(model, { binary: true })
  const target = new URL('../packages/test-fixtures/' + name + '.glb', import.meta.url)
  writeFileSync(target, Buffer.from(bytes))
  const size = new T.Box3()
    .setFromObject(model)
    .getSize(new T.Vector3())
    .toArray()
    .map((value) => +value.toFixed(2))
  return { file: 'packages/test-fixtures/' + name + '.glb', bytes: bytes.byteLength, triangles, size }
}
const reports = []
reports.push(await save('门诊楼层建筑', architecture))
reports.push(await save('组合式空调机组', airHandler))
reports.push(await save('候诊联排座椅', seating))
reports.push(await save('护士站台', nurseStation))
reports.push(await save('环境采集器', environmentTerminal))
console.log(
  JSON.stringify(
    { origin: '原创程序化合成测试资产，无外部模型、纹理或客户数据', assets: reports },
    null,
    2,
  ),
)
