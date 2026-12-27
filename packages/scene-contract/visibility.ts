import type { Model, Scene } from './index'

export function visibleSceneNodes(nodes: Model[]) {
  const lookup = new Map(nodes.map(node => [node.id, node]))
  return nodes.filter(node => {
    let current: Model | undefined = node
    while (current && !current.hidden) {
      if (!current.parentId) return true
      current = lookup.get(current.parentId)
    }
    return false
  })
}

// Project on read so existing immutable releases use the same visibility as previews.
export function viewerScene(scene: Scene): Scene {
  const nodes = visibleSceneNodes(scene.nodes)
  const used = new Set(nodes.map(node => node.bindingId))
  return { ...scene, nodes, bindings: scene.bindings.filter(binding => used.has(binding.id)) }
}
