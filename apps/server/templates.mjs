import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {initialScene} from '../../packages/scene-contract/index.ts'

const entries={
 room:{name:'小型机房',models:[['服务器机架','机架 A',-1.4],['服务器机架','机架 B',0],['配电柜','配电柜',1.6]]},
 pump:{name:'循环水泵站',models:[['循环泵','循环泵 A',-1.4],['循环泵','循环泵 B',1.4],['供水管','供水管',0,1.5]]},
}
export async function createTemplate(key,store){
 if(!Object.hasOwn(entries,key))return
 const {name,models}=entries[key]
 const doc=initialScene()
 for(const [file,label,x,z=0] of models){
  const filename=file+'.glb'
  const data=await readFile(new URL('./templates/'+filename,import.meta.url))
  const {id}=await store.upload(filename,data)
  doc.nodes.push({
   id:randomUUID(),name:label,assetVersionId:id,bindingId:null,
   position:[x,0,z],rotationRadiansXYZ:[0,0,0],scale:[1,1,1],
  })
 }
 return store.makeScene(doc,name)
}
