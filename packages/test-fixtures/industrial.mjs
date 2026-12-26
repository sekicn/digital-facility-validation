import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { writeFileSync } from 'node:fs'
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer()
    this.onloadend()
  }
}
const blue = 0x3371ac,
  white = 0xe1e8ef,
  dark = 0x35445b,
  steel = 0x8a9cab,
  orange = 0xf19d36
let root
const materials = new Map()
function mesh(geometry, color, x, y, z) {
  if (!materials.has(color)) materials.set(color, new T.MeshStandardMaterial({ color }))
  const o = new T.Mesh(geometry, materials.get(color))
  o.position.set(x, y, z)
  root.add(o)
  return o
}
function box(color, x, y, z, w, h, d) {
  mesh(new T.BoxGeometry(w, h, d), color, x, y, z)
}
function tube(color, x, y, z, r, h, axis = 'y') {
  const o = mesh(new T.CylinderGeometry(r, r, h, 32), color, x, y, z)
  if (axis === 'x') o.rotation.z = Math.PI / 2
  if (axis === 'z') o.rotation.x = Math.PI / 2
}
const designs = {
  循环泵() {
    box(dark, 0, 0.065, 0, 2.1, 0.13, 0.8)
    box(steel, 0, 0.2, 0, 1.65, 0.17, 0.53)
    tube(blue, -0.38, 0.57, 0, 0.38, 1.15, 'x')
    for (let i = 0; i < 12; i++) tube(blue, -0.84 + i * 0.078, 0.57, 0, 0.42, 0.036, 'x')
    tube(dark, -0.96, 0.57, 0, 0.36, 0.08, 'x')
    box(blue, -0.38, 0.97, 0, 0.38, 0.19, 0.42)
    tube(orange, 0.29, 0.57, 0, 0.2, 0.25, 'x')
    tube(blue, 0.61, 0.57, 0, 0.45, 0.39, 'x')
    tube(steel, 0.61, 1, 0, 0.145, 0.46)
    tube(blue, 0.61, 1.22, 0, 0.24, 0.08)
    tube(steel, 0.91, 0.57, 0, 0.16, 0.3, 'x')
    tube(blue, 1.06, 0.57, 0, 0.23, 0.09, 'x')
  },
  稳压罐() {
    tube(steel, 0, 0.09, 0, 0.81, 0.18)
    tube(white, 0, 1.48, 0, 0.73, 2.76)
    for (const h of [0.25, 2.69]) tube(blue, 0, h, 0, 0.75, 0.13)
    tube(steel, 0, 2.88, 0, 0.43, 0.08)
    tube(blue, 0, 3, 0, 0.18, 0.2)
    tube(steel, 0, 3.1, 0, 0.26, 0.06)
    for (const x of [-0.22, 0.22]) tube(steel, x, 1.5, 0.735, 0.025, 2.1)
    for (let i = 0; i < 8; i++) box(steel, 0, 0.53 + i * 0.27, 0.735, 0.47, 0.035, 0.04)
  },
  配电柜() {
    box(dark, 0, 1.1, 0, 1, 2.2, 0.9)
    box(white, 0, 1.14, 0.47, 0.93, 2.06, 0.06)
    box(dark, 0, 1.62, 0.51, 0.6, 0.38, 0.04)
    box(blue, 0, 1.62, 0.54, 0.48, 0.28, 0.02)
    for (let i = 0; i < 5; i++) box(steel, 0, 0.3 + i * 0.06, 0.51, 0.69, 0.024, 0.03)
    for (let i = 0; i < 3; i++) tube(i ? blue : orange, -0.2 + i * 0.2, 1.22, 0.54, 0.043, 0.08, 'z')
  },
  服务器机架() {
    box(dark, 0, 1.2, 0, 1.14, 2.4, 1.15)
    for (let i = 0; i < 14; i++) {
      box(0x162237, 0, 0.18 + 0.154 * i, 0.6, 1, 0.13, 0.09)
      box(steel, -0.07, 0.18 + 0.154 * i, 0.65, 0.73, 0.02, 0.02)
      box(0x55cdaa, 0.39, 0.18 + 0.154 * i, 0.65, 0.055, 0.045, 0.02)
    }
  },
  供水管() {
    tube(blue, 0, 0.45, 0, 0.13, 5, 'x')
    for (let i = -2; i <= 2; i++) {
      tube(steel, i, 0.45, 0, 0.18, 0.07, 'x')
      box(dark, i, 0.16, 0, 0.12, 0.32, 0.29)
    }
  },
}
for (const [name, build] of Object.entries(designs)) {
  root = new T.Group()
  build()
  const bytes = await new GLTFExporter().parseAsync(root, { binary: true })
  writeFileSync(new URL(name + '.glb', import.meta.url), Buffer.from(bytes))
}
