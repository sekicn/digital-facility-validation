import type {Scene} from '../../packages/scene-contract'
function access<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>){
 return new Promise<T>((resolve,reject)=>{
  const request=indexedDB.open('scene-studio',1)
  request.onupgradeneeded=()=>request.result.createObjectStore('drafts')
  request.onerror=()=>reject(request.error)
  request.onsuccess=()=>{
   const db=request.result,transaction=db.transaction('drafts',mode)
   const item=run(transaction.objectStore('drafts'))
   transaction.oncomplete=()=>{db.close();resolve(item.result)}
   transaction.onabort=()=>{db.close();reject(transaction.error)}
  }
 })
}
const queues=new Map<string,Promise<unknown>>()
function serial<T>(id:string,run:()=>Promise<T>){
 const previous=queues.get(id)??Promise.resolve()
 const result=previous.catch(()=>{}).then(run)
 queues.set(id,result)
 void result.finally(()=>{if(queues.get(id)===result)queues.delete(id)}).catch(()=>{})
 return result
}
export const readDraft=(id:string)=>serial(id,()=>access<Scene|undefined>('readonly',s=>s.get(id)))
export const saveDraft=(scene:Scene)=>serial(scene.sceneId,()=>access('readwrite',s=>s.put(scene,scene.sceneId)))
export const clearDraft=(id:string)=>serial(id,()=>access('readwrite',s=>s.delete(id)))
