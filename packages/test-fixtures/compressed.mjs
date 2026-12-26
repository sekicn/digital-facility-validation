import { readFileSync, writeFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { EXTMeshGPUInstancing, EXTMeshoptCompression, KHRDracoMeshCompression, KHRMeshQuantization, KHRTextureBasisu } from '@gltf-transform/extensions'
import { draco, instance, meshopt } from '@gltf-transform/functions'
import { ktx2 } from 'ktx2-encoder/gltf-transform'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import draco3d from 'draco3dgltf'
import sharp from 'sharp'
import { unpackGltf } from '../../apps/server/archives.mjs'
import { texturedZip } from '../../tests/textured-fixture.mjs'

function extensions(bytes) {
  const length = bytes.readUInt32LE(12)
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + length))
  return { used: json.extensionsUsed ?? [], required: json.extensionsRequired ?? [] }
}
export async function generateCompressedFixtures() {
  const source = readFileSync(new URL('./vessel.glb', import.meta.url))
  const dracoIO = new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
  })
  const dracoDocument = await dracoIO.readBinary(source)
  await dracoDocument.transform(draco())
  const dracoBytes = Buffer.from(await dracoIO.writeBinary(dracoDocument))

  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready])
  const meshoptIO = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({
    'meshopt.encoder': MeshoptEncoder,
    'meshopt.decoder': MeshoptDecoder,
  })
  const meshoptDocument = await meshoptIO.readBinary(source)
  await meshoptDocument.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }))
  const meshoptBytes = Buffer.from(await meshoptIO.writeBinary(meshoptDocument))

  const { glb: texturedBytes } = await unpackGltf(texturedZip(), 'demo/model.gltf')
  const texturedIO = new NodeIO().registerExtensions([KHRTextureBasisu])
  const texturedDocument = await texturedIO.readBinary(texturedBytes)
  await texturedDocument.transform(ktx2({
    isUASTC: true,
    generateMipmap: true,
    imageDecoder: async (buffer) => {
      const { data, info } = await sharp(buffer).resize(4, 4, { kernel: 'nearest' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      return { data: new Uint8Array(data), width: info.width, height: info.height }
    },
  }))
  const ktx2Bytes = Buffer.from(await texturedIO.writeBinary(texturedDocument))
  const instancedIO = new NodeIO().registerExtensions([EXTMeshGPUInstancing])
  const instancedDocument = await instancedIO.readBinary(source)
  const scene = instancedDocument.getRoot().getDefaultScene() ?? instancedDocument.getRoot().listScenes()[0]
  const originals = [...scene.listChildren()]
  for (const node of originals) scene.removeChild(node)
  for (let index = 0; index < 8; index++) {
    for (const original of originals) {
      const node = instancedDocument.createNode().setMesh(original.getMesh())
      const translation = original.getTranslation()
      node.setTranslation([translation[0] + index * 2, translation[1], translation[2]])
      node.setRotation(original.getRotation()).setScale(original.getScale())
      scene.addChild(node)
    }
  }
  await instancedDocument.transform(instance())
  const instancedBytes = Buffer.from(await instancedIO.writeBinary(instancedDocument))
  const files = {
    'vessel-draco.glb': dracoBytes,
    'vessel-meshopt.glb': meshoptBytes,
    'vessel-instanced.glb': instancedBytes,
    'textured.glb': texturedBytes,
    'textured-ktx2.glb': ktx2Bytes,
  }
  for (const [name, bytes] of Object.entries(files)) writeFileSync(new URL('./' + name, import.meta.url), bytes)
  return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { bytes: bytes.length, ...extensions(bytes) }]))
}
if (process.argv[1]?.endsWith('compressed.mjs')) {
  console.log(JSON.stringify(await generateCompressedFixtures(), null, 2))
}
