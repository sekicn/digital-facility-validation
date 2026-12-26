import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const digest = (data) => createHash('sha256').update(data).digest('hex')
function conflict() {
  throw Object.assign(Error('发布归档不可变，检测到内容冲突'), { publicCode: 409 })
}

export function createPostgresArchive({ query }) {
  const ready = query(`CREATE TABLE IF NOT EXISTS release_archives (
    id TEXT PRIMARY KEY,
    scene_id TEXT NOT NULL,
    scene_version_id TEXT,
    document JSONB NOT NULL,
    digest TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`)
  return {
    async save({ id, manifest }) {
      await ready
      const document = JSON.stringify(manifest)
      const hash = digest(document)
      await query('BEGIN')
      try {
        await query(`INSERT INTO release_archives(id,scene_id,scene_version_id,document,digest) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`, [id, manifest.sceneId, manifest.sceneVersionId, document, hash])
        const { rows } = await query('SELECT digest FROM release_archives WHERE id=$1', [id])
        if (rows[0]?.digest !== hash) conflict()
        await query('COMMIT')
      } catch (error) {
        await query('ROLLBACK')
        throw error
      }
    },
    async read(id) {
      await ready
      const { rows } = await query('SELECT document FROM release_archives WHERE id=$1', [id])
      if (!rows[0]) return null
      return typeof rows[0].document === 'string' ? JSON.parse(rows[0].document) : rows[0].document
    },
  }
}

export function createS3Archive({ client, bucket, prefix = 'space-workshop' }) {
  const key = (releaseId, assetId) => `${prefix}/${releaseId}/models/${assetId}.glb`
  async function readModel(releaseId, assetId) {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key(releaseId, assetId) }))
    return Buffer.from(await response.Body.transformToByteArray())
  }
  return {
    readModel,
    async save({ id, models }) {
      for (const model of models) {
        let existing
        try {
          existing = await readModel(id, model.id)
        } catch (error) {
          if (error.name !== 'NoSuchKey' && error.$metadata?.httpStatusCode !== 404) throw error
        }
        if (existing) {
          if (!existing.equals(model.data)) conflict()
          continue
        }
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key(id, model.id), Body: model.data, ContentType: 'model/gltf-binary', Metadata: { sha256: digest(model.data) } }))
      }
    },
  }
}

export function createReleaseArchive({ postgres, objects }) {
  return {
    async save(release) {
      await postgres.save(release)
      await objects.save(release)
    },
  }
}

export function createArchiveFromEnv(env) {
  if (!env.ARCHIVE_POSTGRES_URL && !env.ARCHIVE_S3_BUCKET) return null
  if (!env.ARCHIVE_POSTGRES_URL || !env.ARCHIVE_S3_BUCKET) throw Error('发布归档需要同时配置 ARCHIVE_POSTGRES_URL 和 ARCHIVE_S3_BUCKET')
  const pool = new Pool({ connectionString: env.ARCHIVE_POSTGRES_URL, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 })
  const query = pool.query.bind(pool)
  const client = new S3Client({
    region: env.ARCHIVE_S3_REGION || 'us-east-1',
    ...(env.ARCHIVE_S3_ENDPOINT ? { endpoint: env.ARCHIVE_S3_ENDPOINT, forcePathStyle: env.ARCHIVE_S3_FORCE_PATH_STYLE !== 'false' } : {}),
  })
  const archive = createReleaseArchive({
    postgres: createPostgresArchive({ query }),
    objects: createS3Archive({ client, bucket: env.ARCHIVE_S3_BUCKET, prefix: env.ARCHIVE_S3_PREFIX || 'space-workshop' }),
  })
  return { save: archive.save, close: () => pool.end() }
}
