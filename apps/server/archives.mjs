import {crc32} from 'node:zlib'
import {posix} from 'node:path'
import yauzl from 'yauzl'

export function archive(bytes,{maxFiles=256,maxTotal=64*1024*1024,maxFile=16*1024*1024}={}){
 return new Promise((resolve,reject)=>{
 yauzl.fromBuffer(bytes,{lazyEntries:true,strictFileNames:true},(err,zip)=>{
  if(err)return reject(Error('ZIP 签名或目录损坏'))
  let total=0
  const files=new Map(),names=new Set()
  function fail(message){zip.close();reject(Error(message))}
  zip.on('error',()=>fail('ZIP 读取失败'))
  zip.on('end',()=>resolve(files))
  if(zip.entryCount>maxFiles)return fail('ZIP 条目超限')
  zip.on('entry',entry=>{
   const {fileName:name,compressedSize,uncompressedSize,externalFileAttributes,crc32:crc}=entry
   const directory=name.endsWith('/')
   const cleaned=directory?name.slice(0,-1):name
   const mode=externalFileAttributes>>>16&0o170000
   if(name.length>240||!cleaned||cleaned.split('/').some(p=>!p||p==='.'||p==='..')||/[:?#%\\\x00-\x1f]/.test(name)||names.has(cleaned.toLowerCase())||![0,0o100000,0o040000].includes(mode)||mode===0o040000&&!directory)return fail('ZIP 路径、文件类型或重名不合法')
   names.add(cleaned.toLowerCase())
   if(directory)return uncompressedSize?fail('ZIP 目录包含数据'):zip.readEntry()
   total+=uncompressedSize
   if(total>maxTotal||uncompressedSize>maxFile||uncompressedSize>compressedSize*200+4096||/\.zip$/i.test(name))return fail('ZIP 解压预算超限或包含嵌套压缩包')
   zip.openReadStream(entry,(err,input)=>{
     if(err)return fail('ZIP 无法解压')
     const chunks=[]
     let count=0
     input.on('error',()=>fail('ZIP 解压失败'))
     input.on('data',chunk=>{
       count+=chunk.length
       if(count>uncompressedSize){input.destroy();return fail('ZIP 解压大小不一致')}
       chunks.push(chunk)
     })
     input.on('end',()=>{
       const data=Buffer.concat(chunks)
       if(crc32(data)!==crc)return fail('ZIP 文件校验失败')
       files.set(name,data)
       zip.readEntry()
     })
   })
  })
  zip.readEntry()
 })
 })
}

export function packGlb(doc,bin){
 const json=Buffer.from(JSON.stringify(doc))
 const text=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)])
 const header=Buffer.alloc(20),chunk=Buffer.alloc(8)
 for(const [i,n] of [0x46546c67,2,28+text.length+bin.length,text.length,0x4e4f534a].entries())header.writeUInt32LE(n,i*4)
 chunk.writeUInt32LE(bin.length)
 chunk.writeUInt32LE(0x004e4942,4)
 return Buffer.concat([header,text,chunk,bin])
}
export async function unpackGltf(bytes,entry){
 const files=await archive(bytes)
 const candidates=[...files.keys()].filter(n=>/\.gltf$/i.test(n))
 if(!candidates.length)throw Error('ZIP 找不到 glTF 入口')
 if(!entry&&candidates.length>1)return {candidates}
 const name=entry||candidates[0]
 if(!candidates.includes(name))throw Error('请选择有效的 glTF 入口')
 if(files.get(name).length>1024*1024)throw Error('glTF 描述超过 1 MiB')
 const doc=JSON.parse(files.get(name))
 if(doc.asset?.version!=='2.0'||!doc.buffers?.length)throw Error('仅支持 glTF 2.0')
 function resource(uri,types){
  if(typeof uri!=='string'||!types.test(uri)||uri.split('/').some(p=>!p||p==='.'||p==='..')||/[:?#%\\\x00-\x1f]/.test(uri))throw Error('禁止非包内 URI')
  const path=posix.join(posix.dirname(name),uri)
  const data=files.get(path)
  if(!data)throw Error('缺少依赖：'+path)
  return data
 }
 const parts=[]
 let offset=0
 function append(bytes){
  const start=offset
  const fill=(4-bytes.length%4)%4
  parts.push(bytes,Buffer.alloc(fill))
  offset+=bytes.length+fill
  return start
 }
 const offsets=doc.buffers.map(({uri,byteLength})=>{
 const bytes=resource(uri,/\.bin$/i)
 if(bytes.length!==byteLength)throw Error('缓冲区长度错误')
 return append(bytes)
 })
 const views=doc.bufferViews??=[]
 for(const view of views){
  if(!Number.isInteger(view.buffer)||!doc.buffers[view.buffer]||!Number.isInteger(view.byteLength)||!Number.isInteger(view.byteOffset??0)||(view.byteOffset??0)<0||(view.byteOffset??0)+view.byteLength>doc.buffers[view.buffer].byteLength)throw Error('缓冲区越界')
  view.byteOffset=(view.byteOffset??0)+offsets[view.buffer]
  view.buffer=0
 }
 for(const image of doc.images??[]){
  if(image.uri===undefined)continue
  const data=resource(image.uri,/\.(png|jpe?g)$/i)
  image.mimeType=/\.png$/i.test(image.uri)?'image/png':'image/jpeg'
  delete image.uri
  image.bufferView=views.length
  views.push({buffer:0,byteOffset:append(data),byteLength:data.length})
 }
 doc.bufferViews=views
 doc.buffers=[{byteLength:offset}]
 return {glb:packGlb(doc,Buffer.concat(parts))}
}
