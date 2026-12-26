function summary(asset) {
  return {
    id: asset.id,
    name: asset.name,
    version: asset.version,
    hash: asset.hash,
    bytes: asset.bytes,
    triangles: asset.triangles,
    meshes: asset.meshes,
    materials: asset.materials,
    textures: asset.textures ?? 0,
    maxTexture: asset.maxTexture ?? 0,
    animations: asset.animations ?? 0,
    size: asset.size,
    bounds: asset.bounds,
  }
}
export function assetDiff(fromRaw, toRaw) {
  const parse = (asset) => ({ ...asset, ...(typeof asset.report === 'string' ? JSON.parse(asset.report) : asset.report ?? {}) })
  const from = parse(fromRaw), to = parse(toRaw)
  const changes = ['bytes', 'triangles', 'meshes', 'materials', 'textures', 'maxTexture', 'animations'].map((key) => ({
    key,
    from: from[key] ?? 0,
    to: to[key] ?? 0,
    delta: (to[key] ?? 0) - (from[key] ?? 0),
  }))
  changes.push({ key: 'hash', from: from.hash, to: to.hash, delta: null })
  changes.push({ key: 'size', from: from.size, to: to.size, delta: null })
  changes.push({ key: 'bounds', from: from.bounds, to: to.bounds, delta: null })
  return { from: summary(from), to: summary(to), changes, migrationAllowed: from.id !== to.id }
}
