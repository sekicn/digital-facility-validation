import {Euler, Matrix4, Quaternion, Vector3} from 'three'
import type {Model} from '../scene-contract/index.ts'

export function ancestors(n:Model,nodes:Model[]){
 const chain:Model[]=[]
 while(n.parentId){
  const parent=nodes.find(p=>p.id===n.parentId)
  if(!parent||chain.includes(parent))throw Error('层级循环或父级缺失')
  chain.push(parent)
  n=parent
 }
 return chain
}
export function world(n:Model,nodes:Model[]){
 const matrix=new Matrix4()
 for(const item of [...ancestors(n,nodes).reverse(),n]){
 const rotation=new Quaternion().setFromEuler(new Euler(...item.rotationRadiansXYZ))
 matrix.multiply(new Matrix4().compose(new Vector3(...item.position),rotation,new Vector3(...item.scale)))
 }
 return matrix
}
export function reparent(n:Model,parentId:string|null,nodes:Model[]):Model{
 const parent=nodes.find(p=>p.id===parentId)
 if(parent && (parent.kind!=='group'||parent===n||ancestors(parent,nodes).includes(n)))throw Error('不能移入当前分组或其子分组')
 const local=world(n,nodes)
 if(parent)local.premultiply(world(parent,nodes).invert())
 const p=new Vector3(),q=new Quaternion(),s=new Vector3()
 local.decompose(p,q,s)
 const e=new Euler().setFromQuaternion(q)
 return {...n,parentId,position:p.toArray(),rotationRadiansXYZ:[e.x,e.y,e.z],scale:s.toArray()}
}
export function tree(nodes:Model[],parentId:string|null=null):Model[]{
 return nodes.filter(n=>(n.parentId??null)===parentId).flatMap(n=>[n,...tree(nodes,n.id)])
}
