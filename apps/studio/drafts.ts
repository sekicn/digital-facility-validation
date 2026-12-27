import type {Scene} from '../../packages/scene-contract'
function access<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>){
 return new Promise<T>((resolve,reject)=>{
  let db:IDBDatabase|undefined,closed=false,settled=false
  const close=(database:IDBDatabase|undefined=db)=>{
   if(!database||closed)return
   closed=true
   try{database.close()}catch{}
  }
  const fail=(error:unknown,database?:IDBDatabase)=>{
   if(!settled){settled=true;close(database);reject(error??Error('浏览器草稿存储操作失败'))}
   else close(database)
  }
  const complete=(value:T)=>{if(settled)return;settled=true;close();resolve(value)}
  const request=indexedDB.open('scene-studio',1)
  request.onupgradeneeded=()=>{
   try{db=request.result;db.createObjectStore('drafts')}catch(error){fail(error)}
  }
  request.onerror=()=>fail(request.error)
  request.onblocked=()=>fail(Error('浏览器草稿存储被其他页面阻塞'))
  request.onsuccess=()=>{
   let transaction:IDBTransaction|undefined
   try{
    db=request.result
    if(settled){close(db);return}
    const active=db.transaction('drafts',mode)
    transaction=active
    const item=run(active.objectStore('drafts'))
    active.oncomplete=()=>{try{complete(item.result)}catch(error){fail(error)}}
    active.onerror=()=>fail(active.error)
    active.onabort=()=>fail(active.error)
   }catch(error){
    if(transaction){try{transaction.abort()}catch{}}
    fail(error)
   }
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
