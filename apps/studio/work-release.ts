import { unavailable, type Readings } from '../../packages/data-contract/index.ts'
import type { Manifest, Model } from '../../packages/scene-contract/index.ts'
import type { ProjectPublicManifest, ProjectRule } from '../../packages/project-contract/index.ts'
import { pageScene } from '../../packages/project-contract/index.ts'

export interface WorkManifest extends Manifest {
  workRules?: ProjectRule[]
  workPage?: ProjectPublicManifest['page']
  additionalPages?: ProjectPublicManifest['additionalPages']
  terminalLoop?: ProjectPublicManifest['terminalLoop']
  multiScene?: ProjectPublicManifest['multiScene']
}

export interface WorkSceneView {
  scenes: {
    id: string
    defaultCamera?: Manifest['defaultCamera']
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

export function sceneManifest(page:ProjectPublicManifest['page'], view:WorkSceneView, multiScene?:ProjectPublicManifest['multiScene']): WorkManifest {
  const scenes = multiScene ? view.scenes.filter(scene=>scene.id===pageScene(page)) : view.scenes
  if (multiScene && scenes.length!==1) throw Error('目标场景不可用')
  const nodes = scenes.flatMap(scene => scene.nodes.map(node => ({
    ...node,
    name: view.cards[node.deviceRef]?.displayAlias || view.cards[node.deviceRef]?.title || node.deviceRef,
    assetVersionId: node.assetRef,
    bindingId: node.deviceRef,
  })))
  return {
    name: page.id,
    sceneId: scenes[0]?.id ?? 'work',
    revision: 0,
    sceneVersionId: null,
    test: false,
    defaultCamera: scenes[0]?.defaultCamera ?? { eye: [6, 5, 8], target: [0, 1, 0] },
    nodes,
    cards: view.cards,
    workRules: page.rules,
    ...(multiScene && { multiScene, workPage:page }),
  }
}

export function workManifest(project: ProjectPublicManifest, view: WorkSceneView): WorkManifest {
  return {
    ...sceneManifest(project.page,view,project.multiScene),
    ...(project.terminalLoop && { terminalLoop: project.terminalLoop }),
    ...((project.page.template || project.page.initialCamera || project.additionalPages) && { workPage: project.page }),
    ...(project.additionalPages && { additionalPages: project.additionalPages }),
  }
}

export function workReadings(readings: Readings, nodes: (Model & { deviceRef?:string })[]): Readings {
  return Object.fromEntries(nodes.map(node => [node.id, readings[node.deviceRef ?? node.bindingId ?? ''] ?? unavailable('loading')]))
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
    readings: (readings: Readings, doc: WorkManifest) => doc.multiScene ? readings : workReadings(readings, doc.nodes),
  }
}
