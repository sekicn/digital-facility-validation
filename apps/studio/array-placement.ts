import type { Model, Scene } from '../../packages/scene-contract/index.ts'
import { ancestors } from '../../packages/scene-engine/tree.ts'

export interface ArrayPlacementOptions {
  rows: number
  columns: number
  spacingX: number
  spacingZ: number
  currentTriangles?: number
  sourceTriangles?: number
}

export function canArrayOn(source: Model, nodes: Model[]) {
  if (source.kind === 'group' || source.kind === 'hotspot' || !source.assetVersionId || source.locked) return false
  return !ancestors(source, nodes).some(parent => parent.locked)
}

function arrayName(base: string, suffix: string) {
  return base.slice(0, Math.max(1, 80 - suffix.length)) + suffix
}

export function planArrayPlacement(
  scene: Scene,
  sourceId: string,
  options: ArrayPlacementOptions,
  newId: () => string,
): Scene {
  const source = scene.nodes.find(node => node.id === sourceId)
  if (!source || !canArrayOn(source, scene.nodes)) throw Error('请选择带资产、未锁定且祖先无锁的模型')
  const { rows, columns, spacingX, spacingZ } = options
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || columns < 1 || rows > 100 || columns > 100)
    throw Error('行列须为 1–100 的整数')
  const total = rows * columns
  if (total > 100) throw Error('单次阵列最多 100 个位置')
  if (![spacingX, spacingZ].every(value => Number.isFinite(value) && value >= 0.1 && value <= 1000))
    throw Error('X/Z 间距须为 0.1–1000 米')
  const added = total - 1
  if (scene.nodes.length + added > 300) throw Error('场景最多 300 个对象')
  if (options.currentTriangles !== undefined || options.sourceTriangles !== undefined) {
    if (!Number.isFinite(options.currentTriangles) || !Number.isFinite(options.sourceTriangles) ||
        (options.currentTriangles ?? -1) < 0 || (options.sourceTriangles ?? -1) < 0)
      throw Error('模型面数容量数据无效')
    if (options.currentTriangles! + added * options.sourceTriangles! > 1_500_000)
      throw Error('阵列后场景不能超过 150 万三角面')
  }

  const usedNames = new Set(scene.nodes.map(node => node.name))
  const usedIds = new Set(scene.nodes.map(node => node.id))
  const copies: Model[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (!row && !column) continue
      const suffix = ` R${String(row + 1).padStart(2, '0')}C${String(column + 1).padStart(2, '0')}`
      let name = arrayName(source.name, suffix)
      for (let sequence = 2; usedNames.has(name); sequence++) name = arrayName(source.name, `${suffix} ${sequence}`)
      const position: Model['position'] = [
        source.position[0] + column * spacingX,
        source.position[1],
        source.position[2] + row * spacingZ,
      ]
      if (position.some(value => Math.abs(value) > 10000)) throw Error('阵列坐标必须位于 ±10000 米内')
      const id = newId()
      if (usedIds.has(id)) throw Error('新对象 ID 冲突，请重试')
      usedIds.add(id)
      usedNames.add(name)
      copies.push({
        ...source,
        id,
        name,
        position,
        rotationRadiansXYZ: [...source.rotationRadiansXYZ],
        scale: [...source.scale],
        bindingId: null,
        inherit: false,
      })
    }
  }
  return { ...scene, nodes: [...scene.nodes, ...copies] }
}
