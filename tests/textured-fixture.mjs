import {crc32,deflateSync} from 'node:zlib'
import {zipSync} from 'fflate'

function chunk(name,data){
 const head=Buffer.alloc(8),end=Buffer.alloc(4)
 head.writeUInt32BE(data.length)
 head.write(name,4)
 end.writeUInt32BE(crc32(Buffer.concat([head.subarray(4),data])))
 return Buffer.concat([head,data,end])
}

export function texturedFiles(uri='diffuse.png'){
 const header=Buffer.alloc(13)
 header.writeUInt32BE(2)
 header.writeUInt32BE(2,4)
 header[8]=8
 header[9]=2
 const png=Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',header),
  chunk('IDAT',deflateSync(Buffer.from([0,237,74,44,46,94,205,0,52,190,135,250,218,73]))),
  chunk('IEND',Buffer.alloc(0)),
 ])
 const floats=Float32Array.from([-1,0,0,1,0,0,1,2,0,-1,2,0,0,1,1,1,1,0,0,0])
 const geometry=Buffer.concat([Buffer.from(floats.buffer),Buffer.from(Uint16Array.from([0,1,2,2,3,0]).buffer)])
 const gltf={
  asset:{version:'2.0'}, buffers:[{uri:'mesh.bin',byteLength:geometry.length}],
  bufferViews:[{buffer:0,byteOffset:0,byteLength:48,target:34962},{buffer:0,byteOffset:48,byteLength:32,target:34962},{buffer:0,byteOffset:80,byteLength:12,target:34963}],
  accessors:[
   {bufferView:0,componentType:5126,count:4,type:'VEC3',min:[-1,0,0],max:[1,2,0]},
   {bufferView:1,componentType:5126,count:4,type:'VEC2'},
   {bufferView:2,componentType:5123,count:6,type:'SCALAR'},
  ],
  materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],
  textures:[{source:0}],images:[{uri}],
  meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:2,material:0}]}],
  nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
 }
 return {'demo/model.gltf':Buffer.from(JSON.stringify(gltf)),'demo/mesh.bin':geometry,'demo/diffuse.png':png}
}

export const texturedZip=()=>Buffer.from(zipSync(texturedFiles()))
