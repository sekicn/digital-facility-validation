import { unavailable, type Readings } from '../../packages/data-contract/index.ts'
import type { Manifest, Model } from '../../packages/scene-contract/index.ts'
import type { ProjectPublicManifest, ProjectRule } from '../../packages/project-contract/index.ts'

interface WorkNode extends Model {
  deviceRef: string
}

export interface WorkManifest extends Manifest {
  workRules?: ProjectRule[]
  workPage?: ProjectPublicManifest['page']
  additionalPages?: ProjectPublicManifest['additionalPages']
  terminalLoop?: ProjectPublicManifest['terminalLoop']
}

interface WorkSceneView {
  scenes: {
    id: string
    nodes: {
      id: string
      deviceRef: string
      assetRef: string
      kind?: Model['kind']
      position: Model['position']
      rotationRadiansXYZ: Model['rotationRadiansXYZ']
      scale: Model['scale']
    }[]
  }[]
  cards: Manifest['cards']
}

export function workManifest(project: ProjectPublicManifest, view: WorkSceneView): WorkManifest {
  const nodes = view.scenes.flatMap(scene => scene.nodes.map(node => ({
    ...node,
    name: view.cards[node.deviceRef]?.displayAlias || view.cards[node.deviceRef]?.title || node.deviceRef,
    assetVersionId: node.assetRef,
    bindingId: node.deviceRef,
  })))
  return {
    name: project.page.id,
    sceneId: view.scenes[0]?.id ?? 'work',
    revision: 0,
    sceneVersionId: null,
    test: false,
    defaultCamera: { eye: [6, 5, 8], target: [0, 1, 0] },
    nodes,
    cards: view.cards,
    workRules: project.page.rules,
    ...(project.terminalLoop && { terminalLoop: project.terminalLoop }),
    ...((project.page.template || project.page.initialCamera || project.additionalPages) && { workPage: project.page }),
    ...(project.additionalPages && { additionalPages: project.additionalPages }),
  }
}

export function workReadings(readings: Readings, nodes: WorkNode[]): Readings {
  return Object.fromEntries(nodes.map(node => [node.id, readings[node.deviceRef] ?? unavailable('loading')]))
}

export function workReleaseAdapter(api: (path: string) => Promise<any>, terminal = false) {
  return {
    async manifest(id: string) {
      const prefix = (terminal ? 'terminals/' : 'work-releases/') + encodeURIComponent(id)
      const [project, view] = await Promise.all([
        api(prefix + '/manifest'),
        api(prefix + '/scene'),
      ])
      return workManifest(project, view)
    },
    stream: (prefix: string) => '/api/' + prefix + 'stream',
    readings: (readings: Readings, doc: WorkManifest) => workReadings(readings, doc.nodes as WorkNode[]),
  }
}
