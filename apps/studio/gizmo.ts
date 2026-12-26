import { TransformControls } from 'three/addons/controls/TransformControls.js'
import type { Engine } from '../../packages/scene-engine'
import type { Model } from '../../packages/scene-contract'
export type Mode = 'select' | 'translate' | 'rotate' | 'scale'
export function mountGizmo(
  engine: Engine,
  commit: (transform: Pick<Model, 'position' | 'rotationRadiansXYZ' | 'scale'>) => void,
) {
  const gizmo = new TransformControls(engine.camera, engine.canvas)
  gizmo.setSize(0.8)
  engine.scene.add(gizmo.getHelper())
  gizmo.addEventListener('change', engine.draw)
  gizmo.addEventListener('dragging-changed', (e) => {
    engine.controls.enabled = !e.value
  })
  gizmo.addEventListener('mouseUp', () => {
    const o = gizmo.object
    if (!o) return
    o.scale.clampScalar(0.001, 10000)
    o.position.clampScalar(-10000, 10000)
    commit({
      position: o.position.toArray(),
      rotationRadiansXYZ: [o.rotation.x, o.rotation.y, o.rotation.z],
      scale: o.scale.toArray(),
    })
  })
  return {
    select(id: string, mode: Mode, snap: boolean) {
      const root = engine.roots.get(id)
      if (root && mode !== 'select') gizmo.attach(root)
      else gizmo.detach()
      if (mode !== 'select') gizmo.setMode(mode)
      gizmo.setTranslationSnap(snap ? 0.1 : null)
      gizmo.setRotationSnap(snap ? Math.PI / 12 : null)
      gizmo.setScaleSnap(snap ? 0.1 : null)
    },
    dispose() {
      gizmo.detach()
      engine.scene.remove(gizmo.getHelper())
      gizmo.dispose()
    },
  }
}
