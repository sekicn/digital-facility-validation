import { unavailable, type Readings } from '../../packages/data-contract/index.ts'
import { pageScene, type PublicPage } from '../../packages/project-contract/index.ts'
import { createViewerQuery, formatViewerValue } from './viewer-query.ts'
import { workReadings, type WorkManifest } from './work-release.ts'
import { buildInspectionQueue } from './inspection.ts'

export function buildMultiSceneAttention(doc: WorkManifest, values: Readings, pages: PublicPage[]) {
  const locations = new Map((doc.multiScene?.locations ?? []).map(item => [item.deviceRef, item]))
  const nodes: WorkManifest['nodes'] = [...doc.nodes]
  for (const [id, card] of Object.entries(doc.cards)) {
    const represented = nodes.some(node => node.bindingId === id && node.kind !== 'group')
    const hidden = nodes.some(node => node.bindingId === id && node.hidden)
    if (represented || hidden) continue
    nodes.push({
      id: 'directory/' + id, name: card.displayAlias || card.title, bindingId: id, kind: 'model', assetVersionId: null,
      position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1],
    })
  }
  const events = new Map(createViewerQuery({ nodes, cards: doc.cards }).attention(workReadings(values, nodes)).map(event => [event.node.bindingId, event]))
  return Object.entries(doc.cards).map(([id, card]) => {
    const location = locations.get(id)
    const floor = pages.find(item => pageScene(item) === location?.sceneRef)
    const reading = values[id] ?? unavailable('loading')
    const name = card.displayAlias || card.title
    const measurement = reading.value === null ? '—' : formatViewerValue(reading.value, card.precision) + ' ' + card.unit
    return { id, name, card, reading, measurement, location, floor, event: events.get(id) }
  })
}

export function buildMultiSceneInspection(devices: ReturnType<typeof buildMultiSceneAttention>) {
  const events = devices.flatMap(item => item.event ? [{ ...item, node: { id: item.id }, issues: item.event.issues }] : [])
  return buildInspectionQueue(events)
}

export function filterMultiSceneDevices(devices: ReturnType<typeof buildMultiSceneAttention>, filter: string, onlyAttention: boolean) {
  const query = filter.trim().toLowerCase()
  return devices.filter(item => {
    if (onlyAttention && !item.event) return false
    return [item.name, item.id, item.floor?.name].join(' ').toLowerCase().includes(query)
  })
}
