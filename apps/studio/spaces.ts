import type { Model } from '../../packages/scene-contract'

// Only index nodes whose entire ancestor chain is visible in the Viewer.
export function buildSpaces(visible: Model[]) {
  const nodes = new Map(visible.map(node => [node.id, node]))
  const paths = new Map<string, Model[]>()
  function path(id: string): Model[] {
    const cached = paths.get(id)
    if (cached) return cached
    const node = nodes.get(id)
    if (!node) return []
    const ancestors = node.parentId ? path(node.parentId) : []
    const result = node.kind === 'group' ? [...ancestors, node] : ancestors
    paths.set(id, result)
    return result
  }

  const groups = visible.filter(node => node.kind === 'group')
  const children = new Map<string, Model[]>()
  for (const group of groups) {
    const parent = path(group.id).at(-2)?.id ?? ''
    const siblings = children.get(parent) ?? []
    siblings.push(group)
    children.set(parent, siblings)
  }

  function count(devices: Model[], alerts: ReadonlyMap<string, unknown>) {
    const totals = new Map<string, { total: number; alerts: number }>()
    for (const id of ['', ...groups.map(group => group.id)]) {
      totals.set(id, { total: 0, alerts: 0 })
    }
    for (const device of devices) {
      for (const group of path(device.id)) {
        const entry = totals.get(group.id)!
        entry.total++
        if (alerts.has(device.id)) entry.alerts++
      }
    }
    totals.set('', { total: devices.length, alerts: alerts.size })
    return totals
  }
  return { groups, path, children, count }
}
