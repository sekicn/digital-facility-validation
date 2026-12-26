import { BufferAttribute, BufferGeometry, Group, InstancedMesh, LOD, Mesh } from 'three'
import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'

export interface LabelCandidate {
  id: string
  attention: boolean
  distance: number
}

export function selectDenseLabels(candidates: LabelCandidate[], selected: string, limit = 24) {
  if (candidates.length <= limit) return new Set(candidates.map((candidate) => candidate.id))
  const visible = new Set<string>()
  const add = (id: string) => { if (visible.size < limit) visible.add(id) }
  add(selected)
  for (const candidate of candidates) if (candidate.attention) add(candidate.id)
  const remaining = candidates
    .filter((candidate) => !visible.has(candidate.id))
    .sort((a, b) => a.distance - b.distance)
  for (const candidate of remaining) add(candidate.id)
  return visible
}

export async function buildDistanceLod(source: BufferGeometry): Promise<BufferGeometry | null> {
  const sourcePosition = source.attributes.position
  if (sourcePosition.count < 600 || sourcePosition.normalized || !(sourcePosition.array instanceof Float32Array) || source.morphAttributes.position?.length) return null
  const sourceGeometry = source.index ? source : mergeVertices(source)
  const position = sourceGeometry.attributes.position
  if (!sourceGeometry.index || !(position.array instanceof Float32Array)) return null
  await MeshoptSimplifier.ready
  const indices = new Uint32Array(sourceGeometry.index.array)
  const target = Math.floor(indices.length * 0.5 / 3) * 3
  try {
    const [reduced, error] = MeshoptSimplifier.simplify(indices, position.array, position.itemSize, target, 0.08, ['LockBorder'])
    if (reduced.length < 3 || reduced.length >= indices.length * 0.8 || reduced.some((index) => index >= position.count)) return null
    const geometry = sourceGeometry.clone()
    geometry.setIndex(new BufferAttribute(reduced, 1))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    geometry.userData.lodError = error
    return geometry
  } catch {
    return null
  }
}

export async function applyDistanceLod(root: Group, enabled: boolean) {
  if (!enabled) return { root, lod: 0 }
  const meshes: Mesh[] = []
  root.traverse((object) => {
    if (object instanceof Mesh && !(object instanceof InstancedMesh)) meshes.push(object)
  })
  let lod = 0
  for (const mesh of meshes) {
    if (!mesh.parent) continue
    const geometry = await buildDistanceLod(mesh.geometry)
    if (!geometry) continue
    const parent = mesh.parent
    const position = mesh.position.clone()
    const quaternion = mesh.quaternion.clone()
    const scale = mesh.scale.clone()
    const level = new LOD()
    level.name = mesh.name
    level.position.copy(position)
    level.quaternion.copy(quaternion)
    level.scale.copy(scale)
    parent.add(level)
    level.addLevel(mesh, 0)
    mesh.position.set(0, 0, 0)
    mesh.quaternion.identity()
    mesh.scale.set(1, 1, 1)
    const reduced = new Mesh(geometry, mesh.material)
    reduced.castShadow = mesh.castShadow
    reduced.receiveShadow = mesh.receiveShadow
    level.addLevel(reduced, 25)
    lod++
  }
  root.userData.lodCount = lod
  return { root, lod }
}
