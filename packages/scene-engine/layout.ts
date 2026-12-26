import { Box3, Vector3 } from 'three'
import type { Model } from '../scene-contract/index.ts'
import { ancestors, world } from './tree.ts'

export type LayoutOperation =
  | { type: 'align'; axis: 0 | 1 | 2; edge: 'min' | 'center' | 'max' }
  | { type: 'distribute'; axis: 0 | 1 | 2 }

const axisName = ['X', 'Y', 'Z'] as const

export function layoutSelection(
  nodes: Model[],
  boxes: ReadonlyMap<string, Box3>,
  operation: LayoutOperation,
): Map<string, Model['position']> {
  const minimum = operation.type === 'distribute' ? 3 : 2
  const selected = nodes.filter((node) => boxes.has(node.id) && node.kind !== 'hotspot')
  for (const node of selected) {
    if ([node, ...ancestors(node, nodes)].some((item) => item.locked))
      throw Error(`对象“${node.name}”或其父级已锁定，请先解锁`)
  }
  const roots = selected.filter((node) => !ancestors(node, nodes).some((parent) => boxes.has(parent.id)))
  if (roots.length !== selected.length) return new Map()
  if (roots.length < minimum || [...boxes.values()].some((box) => box.isEmpty()))
    throw Error(`至少${minimum === 3 ? '三个' : '两个'}对象需要有效包围盒`)
  for (const node of roots) {
    const box = boxes.get(node.id)!
    if (![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite))
      throw Error(`对象“${node.name}”的包围盒无效`)
  }
  const axis = operation.axis
  const centers = new Map(roots.map((node) => [node.id, boxes.get(node.id)!.getCenter(new Vector3()).getComponent(axis)]))
  const targets = new Map<string, number>()
  if (operation.type === 'distribute') {
    const sorted = [...roots].sort((a, b) => centers.get(a.id)! - centers.get(b.id)!)
    const first = centers.get(sorted[0].id)!
    const last = centers.get(sorted.at(-1)!.id)!
    sorted.forEach((node, index) => targets.set(node.id, first + ((last - first) * index) / (sorted.length - 1)))
  } else {
    const min = Math.min(...roots.map((node) => boxes.get(node.id)!.min.getComponent(axis)))
    const max = Math.max(...roots.map((node) => boxes.get(node.id)!.max.getComponent(axis)))
    const target = operation.edge === 'min' ? min : operation.edge === 'max' ? max : (min + max) / 2
    for (const node of roots) {
      const box = boxes.get(node.id)!
      targets.set(node.id, target - (operation.edge === 'center' ? centers.get(node.id)! : box[operation.edge].getComponent(axis)))
    }
  }
  const changes = new Map<string, Model['position']>()
  for (const node of roots) {
    const matrix = world(node, nodes)
    const position = new Vector3().setFromMatrixPosition(matrix)
    const delta = operation.type === 'distribute'
      ? targets.get(node.id)! - centers.get(node.id)!
      : targets.get(node.id)!
    position.setComponent(axis, position.getComponent(axis) + delta)
    if (node.parentId) {
      const parent = nodes.find((item) => item.id === node.parentId)
      if (!parent) throw Error(`对象“${node.name}”缺少父级`)
      position.applyMatrix4(world(parent, nodes).invert())
    }
    if (!position.toArray().every((value) => Number.isFinite(value) && Math.abs(value) <= 10000))
      throw Error(`${axisName[axis]} 轴布局结果超出场景坐标范围`)
    changes.set(node.id, position.toArray())
  }
  return changes
}
