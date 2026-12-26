import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {zipSync} from 'fflate'
import {createApp} from '../apps/server/index.mjs'
import {startTest} from '../apps/test-api/index.mjs'
import {archive} from '../apps/server/archives.mjs'
import {hash} from '../apps/server/store.mjs'
import {initialScene} from '../packages/scene-contract/index.ts'
import {world,reparent} from '../packages/scene-engine/tree.ts'
import {texturedFiles,texturedZip} from './textured-fixture.mjs'

async function appFixture(t,settings={}){
 const dir=mkdtempSync(join(tmpdir(),'studio-p0-'))
 const key=randomUUID()
 const app=await createApp({OWNER_KEY:key,STORAGE:dir,...settings})
 t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})})
 const login=await app.inject({method:'POST',url:'/api/login',headers:{'x-studio':'1'},payload:{key}})
 assert.equal(login.statusCode,200)
 const cookie=login.cookies[0].name+'='+login.cookies[0].value
 const send=(method,url,payload,headers={})=>app.inject({method,url:'/api/manage/'+url,payload,headers:{cookie,'x-studio':'1',...headers}})
 const workspace=async()=> (await send('GET','workspace')).json()
 return {app,dir,send,workspace}
}

function node(assetVersionId,name){
 return {id:randomUUID(),assetVersionId,name,bindingId:null,position:[0,0,0],rotationRadiansXYZ:[0,0,0],scale:[1,1,1]}
}
function binding(sourceVersion){
 return {id:randomUUID(),deviceInstanceId:randomUUID(),sourceVersion,externalDeviceId:'A',itemsPath:'/records',deviceIdPath:'/code',fieldPath:'/measure/temp',sourceTimestampPath:'',title:'用电',label:'读数',unit:'kW',threshold:35,valueType:'number',maxAgeSeconds:300}
}
async function versionedProject(t){
 const f=await appFixture(t)
 const v1=(await f.send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})).json().id
 const v2=(await f.send('POST','assets/'+v1+'/versions?name='+encodeURIComponent('循环泵.glb'),readFileSync('packages/test-fixtures/循环泵.glb'),{'content-type':'model/gltf-binary'})).json().id
 const {draft}=await f.workspace()
 draft.nodes=[node(v1,'根版本一'),node(v2,'根版本二')]
 const saved=await f.send('PUT','draft',draft)
 assert.equal(saved.statusCode,200,saved.body)
 const exported=await f.send('GET','projects/'+draft.sceneId)
 assert.equal(exported.statusCode,200,exported.body)
 return {bytes:exported.rawPayload,v1,v2}
}
function editProject(files,edit){
 const changed=new Map(files)
 edit(changed)
 const checksums=Object.fromEntries([...changed].filter(([name])=>name!=='checksums.json').map(([name,data])=>[name,hash(data)]))
 changed.set('checksums.json',Buffer.from(JSON.stringify(checksums)))
 return Buffer.from(zipSync(Object.fromEntries(changed)))
}
function importProject(f,bytes){
 return f.send('POST','projects',bytes,{'content-type':'application/zip'})
}

test('AC-02/16/17 带纹理 ZIP、入口选择、原文件、校验和与空目录导入',async t=>{
 const a=await appFixture(t)
 const upload=(name,payload)=>a.send('POST','assets?name='+encodeURIComponent(name),payload,{'content-type':'application/zip'})
 const zip=texturedZip()
 for(const uri of ['../diffuse.png','https://example.invalid/diffuse.png'])assert.equal((await upload('rejected.zip',Buffer.from(zipSync(texturedFiles(uri))))).statusCode,422)
 assert.deepEqual(readdirSync(join(a.dir,'models')),[])
 const multiple=texturedFiles()
 multiple['demo/second.gltf']=multiple['demo/model.gltf']
 const choice=await upload('entries.zip',Buffer.from(zipSync(multiple)))
 assert.deepEqual(choice.json().candidates,['demo/model.gltf','demo/second.gltf'])
 const stored=await upload('textured.zip',zip)
 assert.equal(stored.statusCode,200,stored.body)
 const id=stored.json().id
 const old=await a.workspace()
 assert.equal(old.assets[0].maxTexture,2)
 assert.equal(old.assets[0].textures,1)
 assert.equal(old.assets[0].triangles,2)
 assert.equal(old.assets[0].original_hash,hash(zip))
 assert.deepEqual((await a.send('GET','assets/'+id+'/original')).rawPayload,zip)
 const draft=old.draft
 draft.nodes=[node(id,'贴图牌')]
 const b=binding(null)
 draft.nodes[0].bindingId=b.id
 draft.bindings=[b]
 assert.equal((await a.send('PUT','draft',draft)).statusCode,200)
 const exported=await a.send('GET','projects/'+draft.sceneId)
 assert.equal(exported.statusCode,200)
 const files=await archive(exported.rawPayload)
 const checksums=JSON.parse(files.get('checksums.json'))
 for(const [path,digest] of Object.entries(checksums))assert.equal(hash(files.get(path)),digest)
 assert.equal(files.size,5)
 const bApp=await appFixture(t)
 const imported=await bApp.send('POST','projects',exported.rawPayload,{'content-type':'application/zip'})
 assert.equal(imported.statusCode,200,imported.body)
 const copy=imported.json()
 assert.notEqual(copy.sceneId,draft.sceneId)
 assert.notEqual(copy.nodes[0].assetVersionId,id)
 assert.deepEqual({...copy.nodes[0],assetVersionId:id},draft.nodes[0])
 assert.equal(copy.bindings[0].sourceVersion,null)
 assert.equal((await bApp.send('POST','publish',{revision:0,scene:copy.sceneId})).statusCode,400)
 console.log('ZIP',zip.length,'bytes · 原始/GLB 摘要匹配、纹理 2×2、导入绑定待配置')
})

test('AC-05/07 层级重挂、分组等比缩放和热点局部坐标',async t=>{
 const f=await appFixture(t)
 const a=await f.send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})
 const asset=a.json().id
 const {draft}=await f.workspace()
 const n={...node(asset,'模型'),position:[1,2,3],scale:[0.5,1,2]}
 const group={...node(null,'组'),kind:'group',position:[2,0,0],rotationRadiansXYZ:[0,0.7,0],scale:[2,2,2]}
 const hotspot={...node(null,'点位'),kind:'hotspot',position:[0.3,1,0],parentId:n.id,inherit:true}
 const nodes=[n,group,hotspot]
 const near=(a,b)=>Math.max(...a.elements.map((v,i)=>Math.abs(v-b.elements[i])))<1e-9
 const initial=world(n,nodes)
 Object.assign(n,reparent(n,group.id,nodes))
 assert.ok(near(initial,world(n,nodes)))
 group.position[0]+=7
 group.rotationRadiansXYZ[1]+=0.3
 const moved=world(n,nodes)
 const pin=world(hotspot,nodes)
 Object.assign(n,reparent(n,null,nodes))
 assert.ok(near(world(n,nodes),moved))
 assert.ok(near(world(hotspot,nodes),pin))
 draft.nodes=nodes
 assert.equal((await f.send('PUT','draft',draft)).statusCode,200)
 assert.deepEqual((await f.workspace()).draft.nodes[2].position,[0.3,1,0])
 group.parentId=group.id
 assert.equal((await f.send('PUT','draft',{...draft,revision:1})).statusCode,400)
})

test('REST 正式登记、单设备和集合真实 GET、脱敏、密文轮换及发布阻断',async t=>{
 const secret=randomUUID(),replacement=randomUUID(),privateField=randomUUID()
 let expected=secret, requests=0
 const upstream=createServer((req,res)=>{
  requests++
  const permitted=req.headers.authorization==='Bearer '+expected
  res.writeHead(permitted?200:401,{'content-type':'application/json'})
  const device={code:'A',measure:{temp:0,available:false},internal:privateField}
  res.end(JSON.stringify(req.url==='/records'?{records:[device]}:device))
 }).listen(0,'127.0.0.1')
 await once(upstream,'listening')
 t.after(()=>upstream.close())
 const base='http://127.0.0.1:'+upstream.address().port
 const rules=[{endpoint:base+'/records',mode:'collection',addresses:['127.0.0.1']},{endpoint:base+'/item/{deviceId}',mode:'device',addresses:['127.0.0.1']}]
 const {send,dir}=await appFixture(t,{REST_ALLOWLIST:JSON.stringify(rules),SOURCE_MASTER_KEY:randomBytes(32).toString('base64')})
 const add=(endpoint,mode)=>send('POST','sources',{endpoint,mode,label:'试验来源',period:2000,required:true})
 assert.equal((await add('http://169.254.169.254/metadata','collection')).statusCode,403)
 assert.equal(requests,0)
 const collection=(await add(rules[0].endpoint,'collection')).json().id
 const single=(await add(rules[1].endpoint,'device')).json().id
 const seal=(id,key)=>send('PUT','sources/'+id+'/secret',{secret:key})
 const map=(id,override={})=>send('POST','test',{...binding(id),...override})
 const uploaded=await send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})
 assert.equal(uploaded.statusCode,200)
 const secured=(await send('GET','workspace')).json().draft
 const securedBinding=binding(collection)
 secured.nodes=[{...node(uploaded.json().id,'密钥发布'),bindingId:securedBinding.id}]
 secured.bindings=[securedBinding]
 const securedDraft=await send('PUT','draft',secured)
 assert.equal(securedDraft.statusCode,200,securedDraft.body)
 const publish=()=>send('POST','publish',{revision:securedDraft.json().revision,scene:secured.sceneId})
 assert.equal((await publish()).statusCode,400,'requires_secret 缺密钥必须阻断发布')
 assert.equal((await map(single)).json().quality,'unauthorized')
 assert.equal((await seal(single,secret)).statusCode,204)
 assert.equal((await seal(collection,secret)).statusCode,204)
 assert.equal((await publish()).statusCode,200,'配置密钥后允许发布')
 const first=await map(single,{deviceIdPath:''})
 assert.equal(first.json().value,0,first.body)
 const batch=await map(collection,{fields:[{label:'可用',fieldPath:'/measure/available',unit:'',valueType:'boolean'}]})
 assert.equal(batch.json().fields[0].value,false,batch.body)
 assert.equal(batch.json().diagnostics.httpStatus,200)
 assert.equal(requests,2)
 const work=await send('GET','workspace')
 for(const prohibited of [secret,privateField,base])for(const response of [first,batch,work])assert.ok(!response.body.includes(prohibited))
 for(const file of readdirSync(dir).filter(f=>f.startsWith('workspace.sqlite')))assert.ok(!readFileSync(join(dir,file)).includes(secret))
 expected=replacement
 assert.equal((await seal(single,replacement)).statusCode,204)
 await new Promise(resolve=>setTimeout(resolve,2050))
 assert.equal((await map(single)).json().quality,'live')
 assert.equal(requests,3)
 console.log('实际请求数',requests,'· 单设备/集合 · 0/false · 正式密文轮换')
})

test('AC-01/02/04 资产新版本不可变、同哈希去重且命名版本与发布继续保护旧引用',async t=>{
 const upstream=await startTest()
 t.after(()=>upstream.server.close())
 const f=await appFixture(t,{TEST_ENDPOINT:upstream.url+'/devices',TEST_KEY:randomUUID()})
 const first=readFileSync('packages/test-fixtures/vessel.glb')
 const second=readFileSync('packages/test-fixtures/循环泵.glb')
 const upload=(name,data)=>f.send('POST','assets?name='+encodeURIComponent(name),data,{'content-type':'model/gltf-binary'})
 const v1=(await upload('vessel.glb',first)).json().id
 let {draft,source}=await f.workspace()
 const b=binding(source)
 draft.nodes=[{...node(v1,'旧版本实例'),bindingId:b.id}]
 draft.bindings=[b]
 let saved=await f.send('PUT','draft',draft)
 assert.equal(saved.statusCode,200,saved.body)
 draft=saved.json()
 assert.equal((await f.send('POST','versions',{scene:draft.sceneId,revision:draft.revision,name:'旧资产命名版本'})).statusCode,200)
 const published=await f.send('POST','publish',{scene:draft.sceneId,revision:draft.revision})
 assert.equal(published.statusCode,200,published.body)
 const {id:releaseId,token}=published.json()
 const version=await f.send('POST','assets/'+v1+'/versions?name='+encodeURIComponent('循环泵.glb'),second,{'content-type':'model/gltf-binary'})
 assert.equal(version.statusCode,200,version.body)
 const v2=version.json().id
 assert.notEqual(v2,v1)
 let work=await f.workspace()
 assert.equal(work.draft.nodes[0].assetVersionId,v1,'上传新版本不得改写既有草稿')
 const oldAsset=work.assets.find(a=>a.id===v1),newAsset=work.assets.find(a=>a.id===v2)
 assert.equal(oldAsset.asset_root_id,v1)
 assert.equal(oldAsset.version,1)
 assert.equal(newAsset.asset_root_id,v1)
 assert.equal(newAsset.version,2)
 assert.deepEqual((await f.send('GET','assets/'+v2)).rawPayload,second)
 const repeated=await f.send('POST','assets/'+v1+'/versions?name='+encodeURIComponent('循环泵.glb'),second,{'content-type':'model/gltf-binary'})
 assert.equal(repeated.json().id,v2,'相同内容仍按哈希去重')
 assert.equal((await f.workspace()).assets.length,2)
 const session=await f.app.inject({method:'POST',url:'/api/releases/'+releaseId+'/session',headers:{'x-studio':'1'},payload:{token}})
 assert.equal(session.statusCode,200)
 const manifest=await f.app.inject({method:'GET',url:'/api/releases/'+releaseId+'/manifest',headers:{'x-studio':'1',cookie:session.cookies[0].name+'='+session.cookies[0].value}})
 assert.equal(manifest.statusCode,200,manifest.body)
 assert.equal(manifest.json().nodes[0].assetVersionId,v1,'发布快照不得切换到新版本')
 draft.nodes[0].assetVersionId=v2
 saved=await f.send('PUT','draft',draft)
 assert.equal(saved.statusCode,200,saved.body)
 assert.equal((await f.send('DELETE','assets/'+v1)).statusCode,409,'命名版本和发布仍引用旧资产时禁止删除')
 assert.equal((await f.send('POST','assets/'+randomUUID()+'/versions?name=x.glb',first,{'content-type':'model/gltf-binary'})).statusCode,404)
})

test('AC-03/04 场景软删除与归档独立、可恢复且保留一个可编辑场景',async t=>{
 const f=await appFixture(t)
 const uploaded=await f.send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})
 const asset=uploaded.json().id
 const original=(await f.workspace()).draft
 original.nodes=[node(asset,'软删除引用')]
 assert.equal((await f.send('PUT','draft',original)).statusCode,200)
 const spare=(await f.send('POST','scenes',{name:'备用可编辑场景'})).json()
 assert.equal((await f.send('DELETE','scenes/'+original.sceneId)).statusCode,200)
 let work=await f.workspace()
 assert.equal(work.draft.sceneId,spare.sceneId)
 assert.deepEqual(
  work.scenes.find(s=>s.id===original.sceneId),
  {id:original.sceneId,name:original.name,archived:false,deleted:true},
 )
 assert.equal((await f.send('GET','workspace?scene='+original.sceneId)).statusCode,404)
 assert.equal((await f.send('DELETE','assets/'+asset)).statusCode,409,'软删除场景仍必须参与资产引用保护')
 assert.equal((await f.send('DELETE','scenes/'+spare.sceneId)).statusCode,400,'不得删除最后一个可编辑场景')
 assert.equal((await f.send('POST','scenes/'+original.sceneId+'/restore')).statusCode,200)
 assert.equal((await f.send('GET','workspace?scene='+original.sceneId)).statusCode,200)
 assert.equal((await f.send('PATCH','scenes/'+original.sceneId,{archived:true})).statusCode,200)
 assert.equal((await f.send('DELETE','scenes/'+original.sceneId)).statusCode,200)
 work=await f.workspace()
 assert.deepEqual(
  work.scenes.find(s=>s.id===original.sceneId),
  {id:original.sceneId,name:original.name,archived:true,deleted:true},
 )
 assert.equal((await f.send('POST','scenes/'+original.sceneId+'/restore')).statusCode,200)
 assert.equal((await f.send('GET','workspace?scene='+original.sceneId)).statusCode,404,'恢复软删除不得隐式取消归档')
 assert.equal((await f.send('PATCH','scenes/'+original.sceneId,{archived:false})).statusCode,200)
 assert.equal((await f.send('PATCH','scenes/'+spare.sceneId,{archived:true})).statusCode,200)
 assert.equal((await f.send('DELETE','scenes/'+original.sceneId)).statusCode,400,'归档场景不算可编辑备用场景')
})

test('AC-16/17 项目迁移只注册 v1，高版本要求升级且冲突 ID 全图重写',async t=>{
 const f=await appFixture(t)
 const uploaded=await f.send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})
 const asset=uploaded.json().id
 const original=(await f.workspace()).draft
 const b=binding(null)
 const group={...node(null,'导入组'),kind:'group'}
 const model={...node(asset,'导入模型'),parentId:group.id,bindingId:b.id}
 const hotspot={...node(null,'导入热点'),kind:'hotspot',parentId:model.id,inherit:true}
 original.nodes=[group,model,hotspot]
 original.bindings=[b]
 const saved=await f.send('PUT','draft',original)
 assert.equal(saved.statusCode,200,saved.body)
 const exported=await f.send('GET','projects/'+original.sceneId)
 assert.equal(exported.statusCode,200,exported.body)
 const files=await archive(exported.rawPayload)
 const manifest=JSON.parse(files.get('manifest.json'))
 assert.deepEqual(manifest.scene,{schemaVersion:1,sceneId:original.sceneId,revision:1})
 assert.equal(manifest.assets[0].rootId,asset)
 assert.equal(manifest.assets[0].version,1)
 const imported=await f.send('POST','projects',exported.rawPayload,{'content-type':'application/zip'})
 assert.equal(imported.statusCode,200,imported.body)
 const copy=imported.json()
 assert.notEqual(copy.sceneId,original.sceneId)
 const oldIds=new Set(original.nodes.map(n=>n.id))
 assert.equal(copy.nodes.some(n=>oldIds.has(n.id)),false)
 const newGroup=copy.nodes.find(n=>n.kind==='group')
 const newModel=copy.nodes.find(n=>n.name==='导入模型')
 const newHotspot=copy.nodes.find(n=>n.kind==='hotspot')
 assert.equal(newModel.parentId,newGroup.id)
 assert.equal(newHotspot.parentId,newModel.id)
 assert.notEqual(copy.bindings[0].id,original.bindings[0].id)
 assert.equal(newModel.bindingId,copy.bindings[0].id)
 assert.notEqual(copy.bindings[0].deviceInstanceId,original.bindings[0].deviceInstanceId)
 assert.equal(copy.bindings[0].sourceVersion,null)
 assert.equal(newModel.assetVersionId,asset,'同哈希资产可以复用且不属于场景 ID 冲突')
 assert.equal((await f.workspace()).assets.length,1)
 const {migrateScene}=await import('../packages/scene-contract/index.ts')
 assert.equal(typeof migrateScene,'function','必须提供显式 Scene v1 迁移注册入口')
 assert.deepEqual(migrateScene({...copy,sceneId:randomUUID()}).schemaVersion,1)
 assert.throws(()=>migrateScene({schemaVersion:0}),/不支持|旧版|来源/)
 assert.throws(()=>migrateScene({schemaVersion:99}),/升级平台/)
 async function rejected(mutate){
  const changed=new Map(files)
  mutate(changed)
  const checksums=Object.fromEntries([...changed].filter(([name])=>name!=='checksums.json').map(([name,data])=>[name,hash(data)]))
  changed.set('checksums.json',Buffer.from(JSON.stringify(checksums)))
  const bytes=Buffer.from(zipSync(Object.fromEntries(changed)))
  return f.send('POST','projects',bytes,{'content-type':'application/zip'})
 }
 const highPackage=await rejected(changed=>changed.set('manifest.json',Buffer.from(JSON.stringify({...manifest,packageVersion:2}))))
 assert.equal(highPackage.statusCode,422)
 assert.match(highPackage.body,/升级平台/)
 const highScene=await rejected(changed=>changed.set('scene.json',Buffer.from(JSON.stringify({...original,schemaVersion:99}))))
 assert.equal(highScene.statusCode,422)
 assert.match(highScene.body,/升级平台/)
})

test('AC-01 跨资产根的 GLB 与 ZIP 版本上传明确冲突且同根去重',async t=>{
 const f=await appFixture(t)
 const vessel=readFileSync('packages/test-fixtures/vessel.glb')
 const pump=readFileSync('packages/test-fixtures/循环泵.glb')
 const upload=(name,data,type='model/gltf-binary')=>f.send('POST','assets?name='+encodeURIComponent(name),data,{'content-type':type})
 const version=(id,name,data,type='model/gltf-binary')=>f.send('POST','assets/'+id+'/versions?name='+encodeURIComponent(name),data,{'content-type':type})
 const a=(await upload('vessel.glb',vessel)).json().id
 const b=(await upload('pump.glb',pump)).json().id
 const crossGlb=await version(a,'pump.glb',pump)
 assert.equal(crossGlb.statusCode,409,crossGlb.body)
 assert.match(crossGlb.body,/文件属于另一资产，不能作为此资产的新版本/)
 assert.equal((await version(a,'vessel.glb',vessel)).json().id,a,'同根同哈希仍直接复用')
 assert.equal((await upload('pump.glb',pump)).json().id,b,'普通资产库上传仍全局按哈希复用')
 const zip=texturedZip()
 const c=(await upload('textured.zip',zip,'application/zip')).json().id
 assert.equal((await f.workspace()).assets.length,3)
 const crossZip=await version(a,'textured.zip',zip,'application/zip')
 assert.equal(crossZip.statusCode,409,crossZip.body)
 assert.match(crossZip.body,/文件属于另一资产，不能作为此资产的新版本/)
 assert.equal((await version(c,'textured.zip',zip,'application/zip')).json().id,c,'ZIP 转换后的同根哈希仍去重')
 assert.equal((await upload('textured.zip',zip,'application/zip')).json().id,c)
 assert.equal((await f.workspace()).assets.length,3,'冲突上传不得新增记录或覆盖旧版本')
})

test('AC-16 全新多版本根在重复导入时保持整根映射和哈希复用',async t=>{
 const source=await versionedProject(t)
 const target=await appFixture(t)
 const first=await importProject(target,source.bytes)
 assert.equal(first.statusCode,200,first.body)
 const copy=first.json()
 const ids=copy.nodes.map(n=>n.assetVersionId)
 assert.equal(new Set(ids).size,2)
 assert.equal(ids.includes(source.v1)||ids.includes(source.v2),false)
 let work=await target.workspace()
 assert.equal(work.assets.length,2)
 const root=work.assets[0].asset_root_id
 assert.notEqual(root,source.v1,'目标中不存在的源根必须整体重写为新根')
 assert.equal(work.assets.every(a=>a.asset_root_id===root),true)
 assert.deepEqual(work.assets.map(a=>a.version).sort((x,y)=>x-y),[1,2])
 const second=await importProject(target,source.bytes)
 assert.equal(second.statusCode,200,second.body)
 assert.deepEqual(second.json().nodes.map(n=>n.assetVersionId),ids,'重复导入应复用第一次整根映射')
 work=await target.workspace()
 assert.equal(work.assets.length,2,'重复导入不得增加资产或版本')
})

test('AC-16 部分已存在且根版本被占用时保留现有根并分配新版本',async t=>{
 const source=await versionedProject(t)
 const target=await appFixture(t)
 const existing=(await target.send('POST','assets?name=vessel.glb',readFileSync('packages/test-fixtures/vessel.glb'),{'content-type':'model/gltf-binary'})).json().id
 const occupied=(await target.send('POST','assets/'+existing+'/versions?name='+encodeURIComponent('稳压罐.glb'),readFileSync('packages/test-fixtures/稳压罐.glb'),{'content-type':'model/gltf-binary'})).json().id
 const first=await importProject(target,source.bytes)
 assert.equal(first.statusCode,200,first.body)
 const copy=first.json()
 assert.equal(copy.nodes[0].assetVersionId,existing)
 const added=copy.nodes[1].assetVersionId
 assert.notEqual(added,occupied)
 let work=await target.workspace()
 const root=work.assets.find(a=>a.id===existing).asset_root_id
 assert.equal(work.assets.find(a=>a.id===occupied).version,2)
 assert.equal(work.assets.find(a=>a.id===added).asset_root_id,root,'部分命中现有根后，新二进制不得另起新根')
 assert.equal(work.assets.find(a=>a.id===added).version,3,'被占用的版本号必须顺延而非拆链')
 const second=await importProject(target,source.bytes)
 assert.equal(second.statusCode,200,second.body)
 assert.deepEqual(second.json().nodes.map(n=>n.assetVersionId),[existing,added])
 work=await target.workspace()
 assert.equal(work.assets.length,3)
})

test('AC-16 跨现有根不兼容的导入返回冲突且数据库文件完整不变',async t=>{
 const source=await versionedProject(t)
 const target=await appFixture(t)
 for(const [name,path] of [['vessel.glb','vessel.glb'],['pump.glb','循环泵.glb']])
  assert.equal((await target.send('POST','assets?name='+name,readFileSync('packages/test-fixtures/'+path),{'content-type':'model/gltf-binary'})).statusCode,200)
 const before=await target.workspace()
 const filesBefore=readdirSync(join(target.dir,'models')).sort()
 const response=await importProject(target,source.bytes)
 assert.equal(response.statusCode,409,response.body)
 assert.match(response.body,/根.*冲突|冲突.*根/)
 const after=await target.workspace()
 assert.deepEqual(after.assets,before.assets)
 assert.deepEqual(after.scenes,before.scenes)
 assert.deepEqual(readdirSync(join(target.dir,'models')).sort(),filesBefore,'冲突导入不得留下部分 GLB')
})

test('AC-16 包内重复 rootId/version 在写入前拒绝',async t=>{
 const source=await versionedProject(t)
 const target=await appFixture(t)
 const files=await archive(source.bytes)
 const bytes=editProject(files,changed=>{
  const manifest=JSON.parse(changed.get('manifest.json'))
  manifest.assets[1].version=manifest.assets[0].version
  changed.set('manifest.json',Buffer.from(JSON.stringify(manifest)))
 })
 const response=await importProject(target,bytes)
 assert.equal(response.statusCode,422,response.body)
 assert.match(response.body,/rootId.*version|根.*版本|重复/)
 assert.equal((await target.workspace()).assets.length,0)
 assert.equal((await target.workspace()).scenes.length,1)
 assert.deepEqual(readdirSync(join(target.dir,'models')),[])
})

test('AC-16 manifest.assets 的 null、数组与错误字段类型统一 422 且不留脏记录',async t=>{
 const source=await versionedProject(t)
 const target=await appFixture(t)
 const files=await archive(source.bytes)
 for(const invalid of [null,[],'invalid',42,{id:null},{id:randomUUID(),rootId:[],version:'1',name:7,path:null}]){
  const bytes=editProject(files,changed=>{
   const manifest=JSON.parse(changed.get('manifest.json'))
   manifest.assets=[invalid]
   changed.set('manifest.json',Buffer.from(JSON.stringify(manifest)))
  })
  const response=await importProject(target,bytes)
  assert.equal(response.statusCode,422,JSON.stringify(invalid)+' 不应返回 500：'+response.body)
  assert.match(response.body,/资产清单|版本元数据/)
  const work=await target.workspace()
  assert.equal(work.assets.length,0)
  assert.equal(work.scenes.length,1)
  assert.deepEqual(readdirSync(join(target.dir,'models')),[])
 }
})
