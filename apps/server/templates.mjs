import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {initialScene} from '../../packages/scene-contract/index.ts'
import {spaces} from './space-templates.mjs'

const entries={
 room:{name:'小型机房',models:[['服务器机架','机架 A',-1.4],['服务器机架','机架 B',0],['配电柜','配电柜',1.6]]},
 pump:{name:'循环水泵站',models:[['循环泵','循环泵 A',-1.4],['循环泵','循环泵 B',1.4],['供水管','供水管',0,1.5]]},
 ...spaces,
}
export async function createTemplate(key,store){
 if(!Object.hasOwn(entries,key))return
 const {name,models,camera,bookmarks}=entries[key]
 const doc=initialScene()
 if(camera){
  doc.defaultCamera=camera
  doc.environment={grid:false,background:'#0c1625',light:3.2}
  doc.cameraBookmarks=bookmarks.map(([name,view])=>({id:randomUUID(),name,...view}))
 }
 const assets=new Map()
 for(const [file,label,x,z=0,y=0] of models){
  if(!assets.has(file)){
   const filename=file+'.glb'
   const data=await readFile(new URL('./templates/'+filename,import.meta.url))
   assets.set(file,(await store.upload(filename,data)).id)
  }
  doc.nodes.push({
   id:randomUUID(),name:label,assetVersionId:assets.get(file),bindingId:null,
   position:[x,y,z],rotationRadiansXYZ:[0,0,0],scale:[1,1,1],
  })
 }
 return store.makeScene(doc,name)
}
