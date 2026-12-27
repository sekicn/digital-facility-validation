import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const digest = (data) => createHash('sha256').update(data).digest('hex')
export function createOfflinePackage({ releaseId, manifest, models, readings, collectedAt, includeViewer = true }) {
  const files = Object.create(null)
  if (includeViewer) {
    const root = fileURLToPath(new URL('../studio/dist/', import.meta.url))
    for (const name of readdirSync(root, { recursive: true })) {
      const path = join(root, name)
      if (statSync(path).isFile()) files[name] = readFileSync(path)
    }
  }
  const json = (value) => Buffer.from(JSON.stringify(value))
  files['release/manifest.json'] = json(manifest)
  files['release/telemetry.json'] = json(readings)
  for (const model of models) files['release/models/' + model.id + '.glb'] = model.data
  files['offline-manifest.json'] = json({ formatVersion: 1, releaseId, collectedAt, realtime: false, note: '静态快照，无实时连接、密钥或访问令牌' })
  files['checksums.json'] = json(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, digest(data)])))
  const bytes = Buffer.from(zipSync(files, { level: 0 }))
  if (bytes.length > 96 * 1024 * 1024) throw Object.assign(Error('离线包超过 96 MiB'), { publicCode: 413 })
  return bytes
}
