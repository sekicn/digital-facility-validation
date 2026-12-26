import { parentPort, workerData } from 'node:worker_threads'
import validator from 'gltf-validator'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Box3, Vector3, LoadingManager, Matrix4, Quaternion } from 'three'
import {packGlb,unpackGltf} from './archives.mjs'
import {NodeIO,getBounds} from '@gltf-transform/core'
import {EXTMeshGPUInstancing,EXTMeshoptCompression,KHRDracoMeshCompression,KHRMeshQuantization,KHRTextureBasisu} from '@gltf-transform/extensions'
import {MeshoptDecoder} from 'meshoptimizer'
import draco3d from 'draco3dgltf'

const supportedExtensions=new Set(['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_mesh_quantization','KHR_texture_basisu','EXT_mesh_gpu_instancing'])
const decoderReady=Promise.all([draco3d.createDecoderModule(),MeshoptDecoder.ready])
async function inspectCompressed(data,gltf,info,warnings){
 const [dracoDecoder]=await decoderReady
 const io=new NodeIO()
  .registerExtensions([KHRDracoMeshCompression,EXTMeshoptCompression,KHRMeshQuantization,KHRTextureBasisu,EXTMeshGPUInstancing])
  .registerDependencies({'draco3d.decoder':dracoDecoder,'meshopt.decoder':MeshoptDecoder})
 const document=await io.readBinary(data)
 const scene=document.getRoot().getDefaultScene()??document.getRoot().listScenes()[0]
 if(!scene)return {error:'模型缺少有效场景'}
 let triangles=0,meshes=0
 const bounds=new Box3()
 scene.traverse(node=>{
  const mesh=node.getMesh()
  if(!mesh)return
  let base=0
  for(const primitive of mesh.listPrimitives())base+=(primitive.getIndices()?.getCount()??primitive.getAttribute('POSITION')?.getCount()??0)/3
  const batch=node.getExtension('EXT_mesh_gpu_instancing')
  const count=batch?.getAttribute('TRANSLATION')?.getCount()??1
  triangles+=base*count
  meshes+=count
  const local=getBounds(node)
  if(![...local.min,...local.max].every(Number.isFinite))return
  const expand=matrix=>{
   for(const x of [local.min[0],local.max[0]])for(const y of [local.min[1],local.max[1]])for(const z of [local.min[2],local.max[2]])bounds.expandByPoint(new Vector3(x,y,z).applyMatrix4(matrix))
  }
  for(let index=0;index<count;index++){
   const translation=batch?.getAttribute('TRANSLATION')?.getElement(index,[])??[0,0,0]
   const rotation=batch?.getAttribute('ROTATION')?.getElement(index,[])??[0,0,0,1]
   const scale=batch?.getAttribute('SCALE')?.getElement(index,[])??[1,1,1]
   expand(new Matrix4().compose(new Vector3(...translation),new Quaternion(...rotation),new Vector3(...scale)))
  }
 })
 const size=bounds.getSize(new Vector3()).toArray()
 const dimensions=document.getRoot().listTextures().map(texture=>texture.getSize())
 if(!triangles||triangles>200000||meshes>512||![...bounds.min,...bounds.max,...size].every(Number.isFinite)||Math.max(...size)<=0||Math.max(...size)>10000)return {error:'无有效网格、包围盒异常或场景超过预算'}
 if(dimensions.some(([w,h])=>!Number.isFinite(w)||!Number.isFinite(h)||Math.max(w,h)>4096)||dimensions.reduce((total,[w,h])=>total+w*h,0)>32*1024*1024)return {error:'纹理尺寸或总像素预算超限'}
 return {triangles,meshes,size,materials:info.materialCount,uniqueTriangles:info.totalTriangleCount,warnings,textures:dimensions.length,maxTexture:Math.max(0,...dimensions.flat()),animations:gltf.animations?.length??0,bounds:bounds.min.toArray().concat(bounds.max.toArray())}
}

async function inspect(data) {
  const bytes = Buffer.from(data)
  if (
    bytes.length < 32 ||
    bytes.readUInt32LE() !== 0x46546c67 ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length
  )
    return { error: 'GLB 2.0 签名或长度不正确' }
  const length = bytes.readUInt32LE(12)
  if (length > 1024 * 1024 || length + 28 > bytes.length || bytes.readUInt32LE(16) !== 0x4e4f534a)
    return { error: 'JSON 块损坏或超过 1 MiB' }
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + length))
  const extensions=gltf.extensionsUsed??[]
  const validBuffers=[1,2].includes(gltf.buffers?.length)&&gltf.buffers.every(buffer=>buffer.uri===undefined)&&(gltf.buffers.length===1||extensions.includes('EXT_meshopt_compression'))
  if (
    !validBuffers ||
    gltf.skins ||
    extensions.some(extension=>!supportedExtensions.has(extension)) ||
    gltf.extensionsRequired?.some(extension=>!supportedExtensions.has(extension)) ||
    gltf.accessors?.some((a) => a.sparse || a.count > 600000) ||
    gltf.meshes?.some((m) => m.primitives.some((p) => p.targets || (p.mode ?? 4) !== 4))
  )
    return { error: '仅支持自包含三角网格 GLB 和已批准压缩扩展，禁止外链、未知扩展和骨骼' }
  if (
    gltf.nodes?.length > 512 ||
    gltf.accessors?.length > 2048 ||
    /"(?:uri|__proto__)"\s*:/.test(JSON.stringify(gltf))
  )
    return { error: '含外部引用、非法属性或节点过多' }
  const { issues, info } = await validator.validateBytes(data, { format: 'glb', maxIssues: 100 })
  if (issues.numErrors || issues.truncated)
    return { error: 'Khronos 校验未通过：' + (issues.messages[0]?.code || '结构异常') }
  if(gltf.images?.some(i=>!['image/png','image/jpeg','image/ktx2'].includes(i.mimeType)))return {error:'仅接受 PNG / JPEG / KTX2 纹理'}
  if(extensions.length)return inspectCompressed(bytes,gltf,info,issues.numWarnings)
  if (!info.totalTriangleCount || info.totalTriangleCount > 200000 || info.totalVertexCount > 600000)
    return { error: '资产为空或超过 20 万三角面 / 60 万顶点' }
  const textures=info.resources.filter(r=>r.pointer.startsWith('/images/')).map(r=>r.image??{})
  const dimensions=textures.map(t=>[t.width,t.height])
  if(dimensions.some(([w,h])=>!Number.isFinite(w)||!Number.isFinite(h)||Math.max(w,h)>4096)||dimensions.reduce((total,[w,h])=>total+w*h,0)>32*1024*1024)return {error:'纹理尺寸或总像素预算超限'}
  const manager = new LoadingManager()
  manager.setURLModifier(() => {
    throw Error()
  })
  let preview=data
  if(gltf.images?.length){
    // The Node.js loader only needs positions for bounds and mesh counts.
    delete gltf.images
    delete gltf.textures
    delete gltf.samplers
    for(const material of gltf.materials??[]){
      for(const value of [material,material.pbrMetallicRoughness??{}])for(const key of Object.keys(value))if(key.endsWith('Texture'))delete value[key]
    }
    preview=packGlb(gltf,bytes.subarray(length+28))
  }
  const {scene}=await new GLTFLoader(manager).parseAsync(preview.buffer.slice(preview.byteOffset,preview.byteOffset+preview.byteLength),'')
  const size = new Box3().setFromObject(scene).getSize(new Vector3()).toArray()
  let triangles = 0,
    meshes = 0
  scene.traverse((o) => {
    if (!o.isMesh) return
    meshes++
    triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3
  })
  if (
    !triangles ||
    triangles > 200000 ||
    meshes > 512 ||
    !size.every(Number.isFinite) ||
    Math.max(...size) <= 0 ||
    Math.max(...size) > 10000
  )
    return { error: '无有效网格、包围盒异常或场景超过预算' }
  return {
    triangles,
    meshes,
    size,
    materials: info.materialCount,
    uniqueTriangles: info.totalTriangleCount,
    warnings: issues.numWarnings,
    textures:dimensions.length,
    maxTexture:Math.max(0,...dimensions.flat()),
    animations:gltf.animations?.length??0,
    bounds:new Box3().setFromObject(scene).min.toArray().concat(new Box3().setFromObject(scene).max.toArray()),
  }
}
async function validate(){
 const {data,zip,entry}=workerData
 if(!zip)return inspect(data)
 const {glb,candidates}=await unpackGltf(Buffer.from(data),entry)
 if(candidates)return {candidates}
 if(glb.length>12*1024*1024)return {error:'转换后的 GLB 超过 12 MiB'}
 const report=await inspect(glb)
 return report.error?report:{...report,glb}
}
validate().then(value=>parentPort.postMessage(value)).catch(error=>parentPort.postMessage({error:error instanceof SyntaxError?'模型 JSON 无效':error.message?.slice(0,160)||'模型结构损坏或无法解码'}))
