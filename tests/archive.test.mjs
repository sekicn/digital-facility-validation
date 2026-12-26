import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { S3Client } from '@aws-sdk/client-s3'
import { createPostgresArchive, createS3Archive, createReleaseArchive, createArchiveFromEnv } from '../apps/server/archive.mjs'
import { startS3Fixture } from '../apps/test-api/s3-fixture.mjs'

test('P1-05 PostgreSQL/S3 发布归档真实读写、幂等和不可变冲突', async (t) => {
  const db = new PGlite()
  const s3 = await startS3Fixture()
  t.after(async () => {
    await db.close()
    await s3.close()
  })
  const secretAccessKey = randomUUID()
  const client = new S3Client({ endpoint: s3.url, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'local-test', secretAccessKey } })
  const postgres = createPostgresArchive({ query: (text, params) => db.query(text, params) })
  const objects = createS3Archive({ client, bucket: 'archive', prefix: 'space-workshop' })
  const archive = createReleaseArchive({ postgres, objects })
  const id = randomUUID(), asset = randomUUID(), data = Buffer.from([0, 1, 2, 3, 4, 255])
  const manifest = { sceneId: randomUUID(), sceneVersionId: 'snapshot-v1', name: '归档场景', revision: 3, nodes: [], cards: {}, defaultCamera: { eye: [6, 5, 8], target: [0, 1, 0] } }
  await archive.save({ id, manifest, models: [{ id: asset, data }] })
  assert.equal((await postgres.read(id)).name, '归档场景')
  assert.deepEqual(await objects.readModel(id, asset), data)
  await archive.save({ id, manifest, models: [{ id: asset, data }] })
  assert.equal(s3.objects.size, 1)
  await assert.rejects(archive.save({ id, manifest: { ...manifest, name: '被篡改版本' }, models: [{ id, data }] }), /不可变|冲突/)
  await assert.rejects(archive.save({ id, manifest, models: [{ id: asset, data: Buffer.from([9, 9, 9]) }] }), /不可变|冲突/)
  for (const url of s3.requests) assert.ok(!url.includes(secretAccessKey))
  assert.equal(createArchiveFromEnv({}), null)
  assert.throws(() => createArchiveFromEnv({ ARCHIVE_POSTGRES_URL: 'postgres://127.0.0.1/test' }), /同时配置/)
  console.log('P1-05 PostgreSQL JSONB、S3 PUT/GET、重复幂等和不可变冲突通过')
})
