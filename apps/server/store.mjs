import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync,rmSync,statSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { createHash, randomUUID } from 'node:crypto'
import {zipSync} from 'fflate'
import {archive} from './archives.mjs'
import {ancestors} from '../../packages/scene-engine/tree.ts'
import Ajv from 'ajv'
import { schema, initialScene, migrateScene } from '../../packages/scene-contract/index.ts'
import { viewerScene } from '../../packages/scene-contract/visibility.ts'
import {
  checkProjectResources, compileProject, deviceModels, initialCamera, pageScene, parseProjectDocument,
  projectPages, projectScenes, publicNodeId, selectReleasePages,
} from '../../packages/project-contract/index.ts'
import { bindSiteTemplate, createSiteTemplate, parseSiteTemplate, siteTemplateContent, siteTemplateLimit } from '../../packages/project-contract/site-template.ts'
import { refreshReadings } from '../studio/readings.ts'
import { createOfflinePackage } from './offline.mjs'
import { compileWorkInspectionCsv } from './work-inspection-export.mjs'
import { readAlertEvents } from './alert-events.mjs'
import { parseWorkHistoryQuery, readWorkHistory } from './work-history.mjs'

export const hash = (data) => createHash('sha256').update(data).digest('hex')
export function fail(code, message) {
  throw Object.assign(Error(message), { publicCode: code })
}
const validate = new Ajv({ strict: true }).compile(schema)
let checking = false
function inspect(data,zip,entry) {
  if (checking) fail(429, '模型校验中，请稍后重试')
  checking = true
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./validate.mjs', import.meta.url), {
      execArgv: [],
      workerData:{data,zip,entry},
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    })
    const timer = setTimeout(() => {
      worker.terminate()
      reject(Error())
    }, 8000)
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => {
      clearTimeout(timer)
      reject(Error())
    })
  })
    .catch(() => fail(422, '模型校验超时或资源超限'))
    .finally(() => {
      checking = false
    })
}

export function openStore(dir, endpoint, env = process.env) {
  const files = join(dir, 'models')
  mkdirSync(files, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'))
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
  const version = db.prepare('PRAGMA user_version').get().user_version
  const schemaVersion = 17
  if(version>schemaVersion)throw Error('数据库版本不兼容，请升级平台')
  for(let i=version+1;i<=schemaVersion;i++){
   db.exec(readFileSync(new URL('./migrations/'+String(i).padStart(3,'0')+'.sql',import.meta.url),'utf8'))
  }
  const get = (sql, ...params) => db.prepare(sql).get(...params)
  const all = (sql, ...params) => db.prepare(sql).all(...params)
  const run = (sql, ...params) => db.prepare(sql).run(...params)
  const alertEventCache = new Map()
  const historyCache = new Map()
  if (!get('SELECT id FROM drafts')) {
    const scene = initialScene()
    run('INSERT INTO drafts(id,document) VALUES (?,?)', scene.sceneId, JSON.stringify(scene))
  }
  if (endpoint) run('INSERT OR IGNORE INTO sources(id,endpoint) VALUES (?,?)', randomUUID(), endpoint)
  const source = get('SELECT id FROM sources WHERE endpoint=?', endpoint ?? '')?.id
  const draft=(id)=> {
   const row=id?get('SELECT document FROM drafts WHERE id=? AND archived=0 AND deleted=0',id):get('SELECT document FROM drafts WHERE archived=0 AND deleted=0 ORDER BY rowid LIMIT 1')
   if(!row)fail(404,'场景不存在、已归档或已删除')
   return JSON.parse(row.document)
  }
  const scenes=()=>all('SELECT id,document,archived,deleted FROM drafts ORDER BY rowid').map(({id,document,archived,deleted})=>({id,name:JSON.parse(document).name,archived:!!archived,deleted:!!deleted}))
  const docs=()=>[...all('SELECT document FROM drafts'),...all('SELECT document FROM versions')].map(r=>JSON.parse(r.document))
  const referenceCount=id=>new Set(docs().filter(d=>d.nodes.some(n=>n.assetVersionId===id)).map(d=>d.sceneId)).size
  const original=(a)=>join(files,a.original_hash+'.zip')
  const file = (asset) => join(files, asset.hash + '.glb')
  const asset = (id) => get('SELECT * FROM assets WHERE id=?', id)
  const list = () =>
    all('SELECT * FROM assets').map(({ report, ...row }) => ({ ...row, ...JSON.parse(report),references:referenceCount(row.id) }))
  function check(scene) {
    if (!validate(scene)) fail(400, '请检查名称、有限数值、正缩放和 JSON Pointer')
    for(const b of scene.bindings)for(const link of b.links??[]){
     let url
     try{url=new URL(link.url)}catch{fail(400,'详情链接无效')}
     if(!['http:','https:'].includes(url.protocol)||url.username||url.password)fail(400,'详情链接仅允许无用户凭据的 HTTP(S) 地址')
    }
    if (
      new Set(scene.nodes.map((n) => n.id)).size !== scene.nodes.length ||
      new Set(scene.bindings.map((b) => b.id)).size !== scene.bindings.length
    )
      fail(400, '重复标识')
    if (
      scene.bindings.some(
        (b) =>
          !scene.nodes.some((n) => n.bindingId === b.id) ||
          (b.sourceVersion&&!get('SELECT id FROM sources WHERE id=?', b.sourceVersion)),
      )
    )
      fail(400, '设备绑定无效')
    let faces = 0
    for (const n of scene.nodes) {
      let chain
      try{chain=ancestors(n,scene.nodes)}catch(e){fail(400,e.message)}
      if(n.kind==='hotspot' ? !chain[0]?.assetVersionId : chain[0]&&chain[0].kind!=='group')fail(400,'父级类型不正确')
      if(n.kind==='group'&&new Set(n.scale).size!==1)fail(400,'分组仅支持等比缩放')
      if(n.bindingId&&!scene.bindings.some(b=>b.id===n.bindingId))fail(400,'绑定不存在')
      if(n.kind==='group'||n.kind==='hotspot'){
        if(n.assetVersionId)fail(400,'不能为分组或热点指定模型')
        continue
      }
      const row = asset(n.assetVersionId)
      if (!row || !existsSync(file(row))) fail(400, '缺少模型文件')
      faces += JSON.parse(row.report).triangles
      if (n.bindingId && !scene.bindings.some((b) => b.id === n.bindingId)) fail(400, '绑定不存在')
    }
    if (faces > 1500000) fail(400, '场景超过 150 万面')
  }
  function reusedAsset(previous,rootId){
   if(!rootId||previous.asset_root_id===rootId)return {id:previous.id}
   fail(409,'文件属于另一资产，不能作为此资产的新版本')
  }
  async function upload(name,data,entry,rootId){
   if(typeof name!=='string'||!/^([^<>/\\\x00-\x1f]{1,72})\.(glb|zip)$/i.test(name)||!Buffer.isBuffer(data))
    fail(400,'请选择 .glb 或 .zip 文件')
   let logicalRoot=null
   if(rootId){
    const previousRoot=asset(rootId)
    if(!previousRoot)fail(404,'资产不存在')
    logicalRoot=previousRoot.asset_root_id
   }
   const zip=/\.zip$/i.test(name),originalHash=zip?hash(data):null
   const previous=get('SELECT * FROM assets WHERE hash=?',hash(data))
   if(previous)return reusedAsset(previous,logicalRoot)
   const {glb,candidates,error,...report}=await inspect(data,zip,entry)
   if(error)fail(422,error)
   if(candidates)return {candidates}
   const model=glb?Buffer.from(glb):data
   return saveAsset(name,model,report,originalHash,zip?data:null,logicalRoot)
  }
  function saveAsset(name,model,report,originalHash=null,archiveBytes=null,rootId=null,identity=null){
   const digest=hash(model)
   const targetRoot=identity?.rootId??rootId
   const previous=get('SELECT * FROM assets WHERE hash=?',digest)
   if(previous){
    if(identity&&previous.version!==identity.version)fail(409,'资产版本与既有记录冲突')
    return reusedAsset(previous,targetRoot)
   }
   const used=all('SELECT hash,original_hash FROM assets').reduce((sum,a)=>sum+statSync(file(a)).size+(a.original_hash?statSync(original(a)).size:0),0)
   if(used+model.length+(archiveBytes?.length??0)>256*1024*1024)fail(413,'模型卷超过 256 MiB')
   const path=file({hash:digest})
   const zip=originalHash?original({original_hash:originalHash}):null
   const id=identity?.id??randomUUID()
   const logicalRoot=targetRoot??id
   let assetVersion=identity?.version??1
   if(rootId&&!identity)assetVersion=(get('SELECT MAX(version) AS latest FROM assets WHERE asset_root_id=?',rootId)?.latest??0)+1
   const newZip=zip&&!existsSync(zip)
   try{
     putFile(path,model)
     if(newZip)putFile(zip,archiveBytes)
     run('INSERT INTO assets(id,hash,name,bytes,report,uploaded_at,original_hash,asset_root_id,version) VALUES (?,?,?,?,?,?,?,?,?)',id,digest,name,model.length,JSON.stringify(report),Date.now(),originalHash,logicalRoot,assetVersion)
   }catch(e){
     for(const p of [path,newZip?zip:null].filter(Boolean))for(const f of [p,p+'.part'])rmSync(f,{force:true})
     throw e
   }
   return {id}
  }
  function putFile(path,data){
    writeFileSync(path+'.part',data,{mode:0o600,flush:true})
    renameSync(path+'.part',path)
  }
  function assetMeta(id,name,tags){
   if(typeof name!=='string'||name.length>80||!name.trim()||typeof tags!=='string'||tags.length>160)fail(400,'资产名称或标签无效')
   if(!asset(id))fail(404,'资产不存在')
   run('UPDATE assets SET name=?,tags=? WHERE id=?',name.trim(),tags,id)
  }
  function remove(id) {
    const row = asset(id)
    if (!row) fail(404, '模型不存在')
    const refs = docs().filter((s) => s.nodes.some((n) => n.assetVersionId === id))
    if (refs.length)
      fail(
        409,
        '引用受保护：' +
          refs
            .map((s) => s.name + ' r' + s.revision)
            .slice(0, 5)
            .join('、'),
      )
    run('DELETE FROM assets WHERE id=?', id)
    rmSync(file(row),{force:true})
    if(row.original_hash&&!get('SELECT id FROM assets WHERE original_hash=?',row.original_hash))rmSync(original(row),{force:true})
  }
  function save(scene) {
    const current = draft(scene.sceneId)
    if (scene.sceneId !== current.sceneId || scene.revision !== current.revision)
      fail(409, '版本已变化，请保留本页内容并重新核对')
    check(scene)
    for(const b of scene.bindings)syncDevice(b)
    scene.revision++
    run('UPDATE drafts SET document=? WHERE id=?', JSON.stringify(scene), scene.sceneId)
    return scene
  }
  function migrateAsset(root,{scene:id,revision,from,to,nodes}){
   const source=asset(from),target=asset(to)
   if(!source||!target||source.asset_root_id!==root||target.asset_root_id!==root||source.asset_root_id!==target.asset_root_id)fail(409,'只能迁移同一资产根的版本')
   if(from===to)fail(400,'目标版本与来源相同')
   if(!Array.isArray(nodes)||!nodes.length||nodes.length>50||new Set(nodes).size!==nodes.length||nodes.some(id=>typeof id!=='string') )fail(400,'请选择要迁移的草稿对象')
   const scene=draft(id)
   if(scene.revision!==revision)fail(409,'版本已变化，请重新核对')
   const selected=new Set(nodes)
   const candidates=scene.nodes.filter(n=>n.assetVersionId===from&&selected.has(n.id))
   if(candidates.length!==selected.size)fail(400,'只能迁移当前草稿中来自该版本的对象')
   const next=JSON.parse(JSON.stringify(scene))
   for(const node of next.nodes)if(selected.has(node.id))node.assetVersionId=to
   return save(next)
  }
  function copied(scene,name){
    const doc={...scene,sceneId:randomUUID(),revision:0,name}
    check(doc)
    for(const b of doc.bindings)syncDevice(b)
    run('INSERT INTO drafts(id,document) VALUES (?,?)',doc.sceneId,JSON.stringify(doc))
    return doc
  }
  const makeScene=(scene,name)=>copied(scene??initialScene(),name??'新建场景')
  function archiveScene(id,archived){
   const row=get('SELECT archived,deleted FROM drafts WHERE id=?',id)
   if(!row||row.deleted)fail(404,'场景不存在')
   if(archived&&!row.archived&&get('SELECT COUNT(*) AS count FROM drafts WHERE archived=0 AND deleted=0').count<=1)fail(400,'请保留至少一个可编辑场景')
   run('UPDATE drafts SET archived=? WHERE id=?',archived?1:0,id)
  }
  function deleteScene(id){
   const row=get('SELECT archived,deleted FROM drafts WHERE id=?',id)
   if(!row)fail(404,'场景不存在')
   if(row.deleted)return
   if(!row.archived&&get('SELECT COUNT(*) AS count FROM drafts WHERE archived=0 AND deleted=0').count<=1)fail(400,'请保留至少一个可编辑场景')
   run('UPDATE drafts SET deleted=1 WHERE id=?',id)
  }
  function restoreScene(id){
   if(!get('SELECT id FROM drafts WHERE id=?',id))fail(404,'场景不存在')
   run('UPDATE drafts SET deleted=0 WHERE id=?',id)
  }
  const versions=id=>all('SELECT id,name,created FROM versions WHERE scene=? ORDER BY rowid DESC',id)
  function snapshot(s,name){
    if(typeof name!=='string'||!name.trim()||name.length>80)fail(400,'请输入版本名')
    const id=randomUUID()
    run('INSERT INTO versions(id,scene,document,mapping_version,template_version,name,created) VALUES(?,?,?,?,?,?,?)',id,s.sceneId,JSON.stringify(s),randomUUID(),randomUUID(),name,Date.now())
    return id
  }
  function rollback(scene,id,revision){
    const row=get('SELECT document FROM versions WHERE id=? AND scene=?',id,scene)
    if(!row)fail(404,'版本不存在')
    return save({...JSON.parse(row.document),revision})
  }
  function publish(revision, secret, expires,scene,validateSource) {
    const s = draft(scene)
    if (s.revision !== revision) fail(409, '请先同步最新草稿')
    check(s)
    if (
      !s.nodes.length ||
      s.bindings.some(
        (b) =>
          !b.externalDeviceId ||
          !b.fieldPath ||
          (!b.deviceIdPath&&b.sourceVersion&&get('SELECT mode FROM sources WHERE id=?',b.sourceVersion)?.mode!=='device') ||
          !(validateSource?validateSource(b):b.sourceVersion===source),
      )
    )
      fail(400, '场景为空或来源未批准，请检查服务端配置')
    const id=randomUUID()
    db.exec('BEGIN IMMEDIATE')
    try{
      const version=snapshot(s,'发布 r'+revision)
      run('INSERT INTO releases(id,version,digest,expires,revoked,cards) VALUES(?,?,?,?,0,?)', id, version, hash(secret), expires,JSON.stringify(publicCards(s)))
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    return id
  }
  const release = (id) =>
    get(
      'SELECT r.*,v.document FROM releases r JOIN versions v ON r.version=v.id WHERE r.id=? AND revoked=0 AND expires>?',
      id,
      Date.now(),
    )
  const releases = () => all('SELECT id,expires,revoked FROM releases ORDER BY rowid DESC')
  const revoke = (id) => run('UPDATE releases SET revoked=1 WHERE id=?', id)
  function toProject(id){
    const scene=draft(id)
    scene.bindings=scene.bindings.map(b=>({...b,sourceVersion:null}))
    const files=Object.create(null)
    const manifest={packageVersion:1,scene:{schemaVersion:scene.schemaVersion,sceneId:scene.sceneId,revision:scene.revision},assets:[]}
    for(const assetId of new Set(scene.nodes.map(n=>n.assetVersionId).filter(Boolean))){
     const a=asset(assetId)
     const path='assets/'+a.id+'.glb'
     files[path]=readFileSync(file(a))
     manifest.assets.push({id:a.id,rootId:a.asset_root_id,version:a.version,name:a.name,path})
    }
    const json=(name,value)=>files[name]=Buffer.from(JSON.stringify(value))
    json('scene.json',scene)
    json('manifest.json',manifest)
    json('templates/cards.json',scene.bindings.map(({id,title,label,unit,fieldPath,valueType,threshold})=>({id,title,label,unit,fieldPath,valueType,threshold})))
    json('checksums.json',Object.fromEntries(Object.entries(files).map(([name,data])=>[name,hash(data)])))
    if(Object.values(files).reduce((sum,f)=>sum+f.byteLength,0)>64*1024*1024)fail(413,'项目包超过 64 MiB')
    return Buffer.from(zipSync(files,{level:0}))
  }
  function planAssetLineages(prepared){
   const groups=new Map(),hashRoots=new Map()
   for(const item of prepared.values()){
    if(!groups.has(item.rootId))groups.set(item.rootId,[])
    groups.get(item.rootId).push(item)
    const otherRoot=hashRoots.get(item.digest)
    if(otherRoot&&otherRoot!==item.rootId)fail(422,'同一文件不能属于包内多个资产根')
    hashRoots.set(item.digest,item.rootId)
   }
   const mapping=new Map(),creations=[],rootSources=new Map(),occupiedRoots=new Map()
   for(const [sourceRoot,items] of groups){
    const found=new Map()
    for(const item of items){
     const row=get('SELECT * FROM assets WHERE hash=?',item.digest)
     if(row)found.set(item.id,row)
    }
    let targetRoot
    if(found.size){
     targetRoot=found.values().next().value.asset_root_id
     for(const row of found.values())if(row.asset_root_id!==targetRoot)fail(409,'项目包资产根与现有资产根冲突')
     if(targetRoot!==sourceRoot&&get('SELECT id FROM assets WHERE asset_root_id=? LIMIT 1',sourceRoot))fail(409,'项目包根同时匹配多个现有资产根，导入冲突')
    }else targetRoot=get('SELECT id FROM assets WHERE asset_root_id=? LIMIT 1',sourceRoot)?sourceRoot:randomUUID()
    if(rootSources.has(targetRoot)&&rootSources.get(targetRoot)!==sourceRoot)fail(409,'多个项目根不能合并到同一现有资产根')
    rootSources.set(targetRoot,sourceRoot)
    let occupied=occupiedRoots.get(targetRoot)
    if(!occupied){
     occupied=new Set(all('SELECT version FROM assets WHERE asset_root_id=?',targetRoot).map(row=>row.version))
     occupiedRoots.set(targetRoot,occupied)
    }
    const allocate=()=>{
     let version=1
     while(occupied.has(version))version++
     occupied.add(version)
     return version
    }
    const plannedHashes=new Map()
    for(const item of items){
     const previous=found.get(item.id)
     if(previous){
      mapping.set(item.id,previous.id)
      plannedHashes.set(item.digest,previous.id)
      continue
     }
     const duplicate=plannedHashes.get(item.digest)
     if(duplicate){mapping.set(item.id,duplicate);continue}
     const id=randomUUID()
     const version=occupied.has(item.version)?allocate():item.version
     occupied.add(version)
     mapping.set(item.id,id)
     plannedHashes.set(item.digest,id)
     creations.push({id,rootId:targetRoot,version,name:item.name,data:item.data,report:item.report,digest:item.digest})
    }
   }
   return {mapping,creations}
  }
  async function fromProject(bytes){
    let files,manifest,scene
    try{
     files=await archive(bytes)
     const obj=name=>JSON.parse(files.get(name))
     manifest=obj('manifest.json')
     const checksums=obj('checksums.json')
     for(const [name,data] of files)if(name!=='checksums.json'&&hash(data)!==checksums[name])throw Error('项目包摘要无效')
     if(manifest?.packageVersion>1)throw Error('项目包版本较新，请升级平台')
     if(Object.keys(checksums).length!==files.size-1 || manifest?.packageVersion!==1||!Array.isArray(manifest.assets)||manifest.assets.length>80)throw Error('项目包版本或清单无效；当前仅支持 v1，无旧版来源')
     scene=migrateScene(obj('scene.json'))
     if(!validate(scene))throw Error('Scene v1 校验失败')
    }catch(e){fail(422,e.message.slice(0,120))}
    const prepared=new Map(),lineages=new Set()
    const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
    for(const entry of manifest.assets){
     if(!entry||typeof entry!=='object'||Array.isArray(entry))fail(422,'资产清单或版本元数据无效')
     const {id,rootId=id,version=1,name,path}=entry
     if(typeof id!=='string'||typeof rootId!=='string'||!uuid.test(id)||!uuid.test(rootId)||!Number.isInteger(version)||version<1||typeof path!=='string'||path!=='assets/'+id+'.glb'||typeof name!=='string'||!name.trim()||name.length>80)fail(422,'资产清单或版本元数据无效')
     const lineage=rootId+'/'+version
     if(prepared.has(id)||lineages.has(lineage))fail(422,'包内资产 ID 或 rootId/version 重复')
     const data=files.get(path)
     if(!data)fail(422,'资产清单或版本元数据无效')
     lineages.add(lineage)
     const report=await inspect(data,false)
     if(report.error)fail(422,report.error)
     prepared.set(id,{id,name,data,report,rootId,version,digest:hash(data)})
    }
    for(const n of scene.nodes)if(n.assetVersionId&&!prepared.has(n.assetVersionId))fail(422,'项目包缺少资产')
    const {mapping:assetMapping,creations}=planAssetLineages(prepared)
    const nodeIds=new Set(),bindingIds=new Set(),deviceInstanceIds=new Set()
    for(const doc of docs()){
     for(const n of doc.nodes)nodeIds.add(n.id)
     for(const b of doc.bindings){bindingIds.add(b.id);deviceInstanceIds.add(b.deviceInstanceId)}
    }
    const reassign=(id,used,mapping)=>{
     if(mapping.has(id))return mapping.get(id)
     const replacement=used.has(id)?randomUUID():id
     used.add(replacement)
     mapping.set(id,replacement)
     return replacement
    }
    const nodeMapping=new Map(),bindingMapping=new Map(),deviceMapping=new Map()
    for(const n of scene.nodes)reassign(n.id,nodeIds,nodeMapping)
    for(const b of scene.bindings){
     reassign(b.id,bindingIds,bindingMapping)
     reassign(b.deviceInstanceId,deviceInstanceIds,deviceMapping)
    }
    for(const n of scene.nodes){
     n.id=nodeMapping.get(n.id)
     if(n.parentId)n.parentId=nodeMapping.get(n.parentId)
     if(n.bindingId)n.bindingId=bindingMapping.get(n.bindingId)
    }
    for(const b of scene.bindings){
     b.id=bindingMapping.get(b.id)
     b.deviceInstanceId=deviceMapping.get(b.deviceInstanceId)
     b.sourceVersion=null
    }
    const created=[]
    db.exec('BEGIN IMMEDIATE')
    try{
     for(const {id,rootId,version,name,data,report,digest} of creations){
      saveAsset(name,data,report,null,null,null,{id,rootId,version})
      created.push(file({hash:digest}))
     }
     for(const n of scene.nodes)if(n.assetVersionId)n.assetVersionId=assetMapping.get(n.assetVersionId)
     const result=copied(scene,(scene.name+' · 导入').slice(0,80))
     db.exec('COMMIT')
     return result
    }catch(e){
     db.exec('ROLLBACK')
     for(const p of created)rmSync(p,{force:true})
     throw e
    }
  }
  const device=id=>{
   const row=get('SELECT * FROM device_instances WHERE id=?',id)
   return row&&{id:row.id,profileId:row.profile_id,dataSourceId:row.data_source_id,externalDeviceId:row.external_device_id,displayAlias:row.display_alias,binding:JSON.parse(row.binding)}
  }
  const devices=()=>all('SELECT id FROM device_instances ORDER BY rowid').map(row=>device(row.id))
  const deviceProfiles=()=>all('SELECT * FROM device_profiles ORDER BY name').map(row=>({
   id:row.id,name:row.name,...JSON.parse(row.document),detailTemplateVersion:row.detail_template_version,createdAt:row.created_at,
  }))
  function addDeviceProfile(profile){
   const {id,name,fields,rules,detailTemplateVersion,links=[]}=profile
   run('INSERT INTO device_profiles(id,name,document,detail_template_version,created_at) VALUES(?,?,?,?,?)',
    id,name,JSON.stringify({fields,rules,links}),detailTemplateVersion,Date.now())
   return {id}
  }
  function addDevice(instance){
   const {id,profileId,dataSourceId,externalDeviceId,displayAlias,binding}=instance
   run('INSERT INTO device_instances(id,profile_id,data_source_id,external_device_id,display_alias,binding) VALUES(?,?,?,?,?,?)',
    id,profileId,dataSourceId,externalDeviceId,displayAlias,JSON.stringify(binding))
   return {id}
  }
  function syncDevice(b,update=true){
   const existing=device(b.deviceInstanceId)
   if(existing){
    if(update)run('UPDATE device_instances SET data_source_id=?,external_device_id=?,binding=? WHERE id=?',b.sourceVersion,b.externalDeviceId,JSON.stringify(b),b.deviceInstanceId)
    return
   }
   const profileId=randomUUID()
   addDeviceProfile({
    id:profileId,name:b.title+' 档案',detailTemplateVersion:randomUUID(),links:b.links??[],rules:b.rules??[],
    fields:[{key:'value',label:b.label,valueType:b.valueType,unit:b.unit,precision:b.precision},
     ...(b.fields??[]).map((field,index)=>({...field,key:'field-'+(index+1)}))],
   })
   addDevice({id:b.deviceInstanceId,profileId,dataSourceId:b.sourceVersion,externalDeviceId:b.externalDeviceId,displayAlias:b.title,binding:b})
  }
  for(const doc of docs())for(const b of doc.bindings)syncDevice(b,false)
  function publicCards(scene){
   return Object.fromEntries(scene.bindings.map(b=>[b.id,{
    title:b.title,displayAlias:device(b.deviceInstanceId)?.displayAlias??b.title,label:b.label,unit:b.unit,
    precision:b.precision,note:b.note,links:b.links,
    fields:b.fields?.map(({label,unit,precision})=>({label,unit,precision})),
   }]))
  }
  function audit(event,result,target,actor='owner',ip=''){
   run('INSERT INTO audit_logs(event,result,target_digest,created_at,actor,ip_digest) VALUES(?,?,?,?,?,?)',event,result,hash(String(target)),Date.now(),actor,ip?hash(ip):'')
  }
  function workResources() {
    return {
      scenes: Object.fromEntries(scenes().filter(scene => !scene.archived && !scene.deleted).map(scene => [scene.id, scene.id])),
      devices: Object.fromEntries(devices().map(device => [device.id, device.id])),
    }
  }
  function siteDevices(scene) {
    const view = viewerScene(scene)
    const lookup = new Map(view.nodes.map(node => [node.id, node]))
    const modeled = new Set(view.nodes.filter(node => node.assetVersionId).map(node =>
      node.bindingId ?? (node.inherit && lookup.get(node.parentId)?.bindingId)))
    const counts = new Map()
    for (const binding of view.bindings)
      if (modeled.has(binding.id)) counts.set(binding.deviceInstanceId, (counts.get(binding.deviceInstanceId) ?? 0) + 1)
    return view.bindings.filter(binding => modeled.has(binding.id) && counts.get(binding.deviceInstanceId) === 1 &&
      binding.sourceVersion && binding.fieldPath && device(binding.deviceInstanceId))
  }
  function siteScene(id) {
    if (typeof id !== 'string' || !Object.hasOwn(workResources().scenes, id)) fail(400, '目标场景不存在或不可用')
    return draft(id)
  }
  function siteTemplateTargets(id) {
    return siteDevices(siteScene(id)).map(binding => ({
      id: binding.deviceInstanceId,
      name: binding.title,
      fields: [
        { id: 'value', label: binding.label, unit: binding.unit },
        ...(binding.fields ?? []).flatMap((field, index) =>
          field.fieldPath ? [{ id: 'field-' + index, label: field.label, unit: field.unit }] : []),
      ],
    }))
  }
  function exportSiteTemplate(id, owner) {
    const { document } = readWork(id, owner)
    const scene = siteScene(document.page.widgets.find(widget => widget.sceneRef)?.sceneRef)
    try {
      const source = document.siteTemplate
      const devices = source ? source.bindings.map(binding => ({ deviceRef: binding.deviceRef, metrics: binding.fields.length })) :
        siteDevices(scene).map(binding => ({
          deviceRef: binding.deviceInstanceId,
          metrics: 1 + (binding.fields ?? []).filter(field => field.fieldPath).length,
        }))
      const template = createSiteTemplate(document, devices, source?.bookmarks ?? scene.cameraBookmarks ?? [])
      const file = { ...template, checksum: hash(siteTemplateContent(template)) }
      const bytes = JSON.stringify(file)
      if (Buffer.byteLength(bytes) > siteTemplateLimit) fail(413, '跨站作品包超过 64 KiB')
      parseSiteTemplate(JSON.parse(bytes))
      return file
    } catch (error) {
      if (error.publicCode) throw error
      fail(400, '无法导出跨站作品包：' + error.message)
    }
  }
  function importSiteTemplate(input, owner) {
    if (!input || Array.isArray(input) || typeof input !== 'object' ||
        Object.keys(input).some(key => !['scene', 'template', 'mapping', 'confirmed'].includes(key)) || input.confirmed !== true)
      fail(400, '请核对目标场景与绑定并确认创建新作品')
    const scene = siteScene(input.scene)
    let document
    try {
      if (Buffer.byteLength(JSON.stringify(input.template ?? null)) > siteTemplateLimit)
        fail(413, '跨站作品包超过 64 KiB')
      const template = parseSiteTemplate(input.template)
      const content = siteTemplateContent(template)
      if (hash(content) !== template.checksum) throw Error('校验值不符，包可能已被改动')
      document = bindSiteTemplate(template, scene.sceneId, input.mapping)
    } catch (error) {
      if (error.publicCode) throw error
      fail(400, '无法导入跨站作品包：' + error.message)
    }
    return createWork(document, owner)
  }
  function workScenes(document) {
    return new Map(projectScenes(document).map(id => [id, viewerScene(siteScene(id))]))
  }
  function allowNewMode(document, previous) {
    if (document.multiScene && !previous?.multiScene && env.WORK_MULTISCENE === '0')
      fail(400, '新建多场景作品已关闭')
  }
  function validWorkDocument(input) {
    try {
      const document = parseProjectDocument(input)
      const resources = workResources()
      if (document.multiScene) {
        resources.sources = workScenes(document)
      } else if (document.page.template || document.additionalPages || document.page.initialBookmarkId) {
        const scene = document.page.widgets.find(widget => widget.sceneRef).sceneRef
        if (!Object.hasOwn(resources.scenes, scene)) fail(400, '作品场景不可用')
        const draftScene = draft(scene)
        for (const page of projectPages(document)) initialCamera(page, document.siteTemplate?.bookmarks ?? draftScene.cameraBookmarks)
        resources.devices = Object.fromEntries(viewerScene(draftScene).bindings.map(binding =>
          [binding.deviceInstanceId, binding.deviceInstanceId]))
        if (document.siteTemplate) {
          const candidates = new Map(siteDevices(draftScene).map(binding => [binding.deviceInstanceId, binding]))
          for (const mapping of document.siteTemplate.bindings) {
            const binding = candidates.get(mapping.deviceRef)
            if (!binding) fail(400, '目标场景中找不到已配置来源、可见模型和主指标的授权设备')
            if (mapping.fields.slice(1).some(field => !binding.fields?.[Number(field.slice(6))]?.fieldPath))
              fail(400, '绑定指标不属于目标设备或尚未配置')
          }
        }
      }
      checkProjectResources(document, resources)
      return document
    } catch (error) {
      if (error.publicCode) throw error
      fail(400, '作品文档或资源引用无效：' + error.message)
    }
  }
  function createWork(input, owner) {
    const document = validWorkDocument(input)
    allowNewMode(document)
    if (document.revision !== undefined && document.revision !== 0) fail(400, '新作品 revision 必须为 0')
    const id = randomUUID()
    const stored = { ...document, revision: 0 }
    run('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)', id, owner, 0, JSON.stringify(stored), Date.now())
    return { id, document: stored }
  }
  function sharedPages(scene, owner) {
    return all('SELECT document FROM works WHERE owner=? ORDER BY updated DESC', owner).flatMap(row => {
      const doc = JSON.parse(row.document)
      if (!doc.additionalPages) return []
      return projectPages(doc).filter(page => pageScene(page) === scene).map(page => page.name ?? page.id)
    })
  }
  function listWorks(scene, owner) {
    return all('SELECT id,document FROM works WHERE owner=? ORDER BY updated DESC', owner).flatMap(row => {
      const { page, additionalPages, revision } = JSON.parse(row.document)
      const sceneRef = page.widgets.find(widget => widget.sceneRef)?.sceneRef
      const pageNames = additionalPages && [page, ...additionalPages].filter(item => pageScene(item) === sceneRef).map(item => item.name ?? item.id)
      return sceneRef && (!scene || sceneRef === scene) ? [{ id: row.id, page: page.id, sceneRef, revision, ...(pageNames && { pageNames }) }] : []
    })
  }
  function readWork(id, owner) {
    const row = get('SELECT id,document FROM works WHERE id=? AND owner=?', id, owner)
    if (!row) fail(404, '作品不存在')
    return { id: row.id, document: JSON.parse(row.document) }
  }
  function saveWork(id, expected, input, owner) {
    if (!Number.isInteger(expected) || expected < 0 || input?.revision !== expected) fail(400, '作品 revision 不匹配')
    const document = validWorkDocument(input)
    const next = { ...document, revision: expected + 1 }
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = get('SELECT revision,document FROM works WHERE id=? AND owner=?', id, owner)
      if (!current) fail(404, '作品不存在')
      allowNewMode(document, JSON.parse(current.document))
      if (current.revision !== expected) fail(409, '作品版本已变化，请重新读取')
      const result = run('UPDATE works SET revision=?,document=?,updated=? WHERE id=? AND owner=? AND revision=?', expected + 1, JSON.stringify(next), Date.now(), id, owner, expected)
      if (result.changes !== 1) fail(409, '作品版本已变化，请重新读取')
      db.exec('COMMIT')
      return { id, document: next }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function validWorkAudience(audience) {
    if (!audience || typeof audience !== 'object' || Array.isArray(audience) || Object.keys(audience).some(key => !['scenes', 'devices', 'fields', 'offline', 'inspectionExport', 'alertEvents', 'history'].includes(key)))
      fail(400, '受众映射无效')
    const resources = workResources()
    const publicIds = new Set()
    const result = {}
    for (const kind of ['scenes', 'devices']) {
      const input = audience[kind]
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 64) fail(400, '受众映射无效')
      result[kind] = {}
      for (const [internal, publicId] of Object.entries(input)) {
        if (!Object.hasOwn(resources[kind], internal)) fail(400, '受众包含未批准资源')
        if (typeof publicId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/.test(publicId) || publicId === internal)
          fail(400, '公开引用必须为不同稳定 ID')
        if (publicIds.has(publicId)) fail(400, '公开引用不得重复')
        publicIds.add(publicId)
        result[kind][internal] = publicId
      }
    }
    if (audience.fields !== undefined) {
      if (!audience.fields || typeof audience.fields !== 'object' || Array.isArray(audience.fields)) fail(400, '字段授权无效')
      result.fields = {}
      for (const [deviceId, fields] of Object.entries(audience.fields)) {
        if (!Object.hasOwn(result.devices, deviceId) || !Array.isArray(fields) || fields.length < 1 || fields.length > 13)
          fail(400, '字段授权必须属于受众设备且为 1–13 项')
        const seen = new Set()
        for (const field of fields) {
          if (field !== 'value' && !/^field-(?:[0-9]|1[01])$/.test(field)) fail(400, '字段授权只允许 value 或 field-0…field-11')
          if (seen.has(field)) fail(400, '字段授权不得重复')
          seen.add(field)
        }
        result.fields[deviceId] = [...seen]
      }
    }
    if (audience.offline !== undefined && typeof audience.offline !== 'boolean') fail(400, '离线授权必须为布尔值')
    result.offline = audience.offline === true
    if (audience.inspectionExport !== undefined && typeof audience.inspectionExport !== 'boolean') fail(400, '巡检导出授权必须为布尔值')
    result.inspectionExport = audience.inspectionExport === true
    if (audience.alertEvents !== undefined && typeof audience.alertEvents !== 'boolean') fail(400, '上游活动事件授权必须为布尔值')
    result.alertEvents = audience.alertEvents === true
    if (audience.history !== undefined && typeof audience.history !== 'boolean') fail(400, '历史测点授权必须为布尔值')
    result.history = audience.history === true
    return result
  }
  function publishWork(workId, owner, expected, digest, expires, audience, entryPageId, pageIds) {
    if (!Number.isInteger(expected) || expected < 0) fail(400, '作品 revision 不匹配')
    const current = readWork(workId, owner)
    if (current.document.revision !== expected) fail(409, '作品版本已变化，请重新读取')
    const access = validWorkAudience(audience)
    const id = randomUUID()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = get('SELECT revision,document FROM works WHERE id=? AND owner=?', workId, owner)
      if (!row) fail(404, '作品不存在')
      if (row.revision !== expected) fail(409, '作品版本已变化，请重新读取')
      const document = validWorkDocument(JSON.parse(row.document))
      if ((document.page.template || document.additionalPages || document.multiScene) && (!access.fields || !Object.keys(access.fields).length ||
          Object.keys(access.devices).some(device => !Object.hasOwn(access.fields, device))))
        fail(400, '请为每台受众设备授权有效字段')
      if (document.siteTemplate) {
        const mapped = new Map(document.siteTemplate.bindings.map(({ deviceRef, fields }) => [deviceRef, fields]))
        for (const device of Object.keys(access.devices)) {
          if (JSON.stringify(access.fields[device]) !== JSON.stringify(mapped.get(device)))
            fail(400, '跨站作品仅可发布已映射的设备和指标')
        }
      }
      let publicDocument
      let selected
      try {
        selected = selectReleasePages(document, entryPageId, pageIds)
        if (access.inspectionExport && !selected.multiScene) fail(400, '仅多场景作品可授予巡检导出')
        if (access.alertEvents && !selected.multiScene) fail(400, '仅多场景作品可读取上游活动事件')
        if (access.history && !selected.multiScene) fail(400, '仅多场景作品可读取历史测点')
        if (selected.multiScene) {
          if (access.offline) fail(400, '多场景作品暂不支持离线导出')
          access.sources = workScenes(selected)
          if (Object.keys(access.scenes).some(id => !access.sources.has(id)))
            fail(400, '场景必须由所选页面引用')
        }
        const viewport = selected.page.widgets.find(widget => widget.sceneRef)
        const bookmarks = selected.page.terminalLoop?.enabled || projectPages(selected).some(page => page.initialBookmarkId) ?
          document.siteTemplate?.bookmarks ?? draft(viewport.sceneRef).cameraBookmarks : undefined
        publicDocument = compileProject(selected, access, bookmarks)
      } catch (error) {
        fail(400, '受众清单无效：' + error.message)
      }
      run('INSERT INTO work_releases(id,work,owner,revision,document,digest,expires,revoked,created) VALUES (?,?,?,?,?,?,?,0,?)',
        id, workId, owner, expected, JSON.stringify(publicDocument), digest, expires, Date.now())
      createWorkRuntime(id, selected, access)
      const aliases = Object.fromEntries(Object.keys(access.devices).map(ref => [ref, device(ref)?.displayAlias]))
      run('INSERT INTO work_release_drafts(release,document,aliases) VALUES (?,?,?)',
        id, row.document, JSON.stringify(aliases))
      const number = get('SELECT count(*) AS n FROM work_releases WHERE work=?', workId).n
      if (access.offline) run('INSERT INTO work_release_offline(release,allowed) VALUES (?,1)', id)
      if (access.inspectionExport) run('INSERT INTO work_release_inspection_export(release,allowed) VALUES (?,1)', id)
      if (access.alertEvents) run('INSERT INTO work_release_alert_events(release,allowed) VALUES (?,1)', id)
      if (access.history) run('INSERT INTO work_release_history(release,allowed) VALUES (?,1)', id)
      db.exec('COMMIT')
      return { id, number, revision: expected, document: publicDocument }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function workHistory(workId, owner) {
    readWork(workId, owner)
    return all(`SELECT r.id,r.revision,r.expires,r.revoked,d.release IS NOT NULL AS restorable,
        json_type(r.document,'$.multiScene') AS multi,
        CASE WHEN json_array_length(r.document,'$.additionalPages')>0
          THEN coalesce(json_extract(r.document,'$.page.name'),json_extract(r.document,'$.page.id')) END AS entry
      FROM work_releases r LEFT JOIN work_release_drafts d ON d.release=r.id
      WHERE r.work=? AND r.owner=? ORDER BY r.rowid`, workId, owner)
      .map(({ entry, multi, ...row }, index) => ({ ...row, number: index + 1,
        ...(multi ? { multiScene:true } : entry && { entry }) })).reverse()
  }
  function restoreWork(workId, owner, releaseId, revision) {
    const row = get(`SELECT d.document FROM work_release_drafts d JOIN work_releases r ON r.id=d.release
      WHERE r.work=? AND r.owner=? AND r.id=?`, workId, owner, releaseId)
    if (!row) fail(404, '找不到此作品的发布草稿快照')
    return saveWork(workId, revision, { ...JSON.parse(row.document), revision }, owner)
  }
  // Check idle streams without loading and parsing the published document on each tick.
  const activeWorkRelease = db.prepare('SELECT 1 FROM work_releases WHERE id=? AND revoked=0 AND expires>?')
  function isWorkReleaseActive(id) {
    return !!activeWorkRelease.get(id, Date.now())
  }
  function workRelease(id) {
    const row = get('SELECT document,digest,expires FROM work_releases WHERE id=? AND revoked=0 AND expires>?', id, Date.now())
    if (!row) fail(403, '作品发布不存在、已过期或已撤销')
    return { digest: row.digest, expires: row.expires, document: JSON.parse(row.document) }
  }
  function workReleaseInspectionExportAllowed(id) {
    const release = workRelease(id)
    return !!release.document.multiScene && !!get('SELECT allowed FROM work_release_inspection_export WHERE release=? AND allowed=1', id)
  }
  async function createWorkInspectionCsv(id, query, snapshot) {
    if (!workReleaseInspectionExportAllowed(id)) fail(403, '此作品发布未授予巡检导出')
    const view = workReleaseSceneView(id)
    const readings = await workReleaseTelemetry(id, snapshot)
    const release = workRelease(id)
    if (!workReleaseInspectionExportAllowed(id)) fail(403, '此作品发布未授予巡检导出')
    return compileWorkInspectionCsv({ document: release.document, view, readings, query })
  }
  function workReleaseAlertEventSources(id) {
    const release = workRelease(id)
    const pages = projectPages(release.document)
    const locations = new Map((release.document.multiScene?.locations ?? []).map(item => [item.deviceRef, {
      sceneRef: item.sceneRef,
      nodeRef: item.nodeRef,
      label: pages.find(page => pageScene(page) === item.sceneRef)?.name ?? item.sceneRef,
    }]))
    const devices = runtimeRows(id, 'device')
    return all('SELECT source AS internal_id,public_id FROM work_release_event_sources WHERE release=? ORDER BY rowid', id).map(source => {
      const authorized = {}
      for (const deviceRow of devices) {
        const sceneRow = get("SELECT version FROM work_release_resources WHERE release=? AND kind='scene' AND internal_id=?", id, deviceRow.parent)
        const scene = JSON.parse(get('SELECT document FROM versions WHERE id=?', sceneRow.version).document)
        const binding = scene.bindings.find(item => item.id === deviceRow.version)
        if (binding?.sourceVersion !== source.internal_id) continue
        authorized[binding.externalDeviceId] = {
          deviceRef: deviceRow.public_id,
          location: locations.get(deviceRow.public_id) ?? { sceneRef: null, nodeRef: null, label: '位置未配置' },
        }
      }
      if (!Object.keys(authorized).length) fail(403, '事件设备映射不可用')
      return { id: source.internal_id, publicId: source.public_id, devices: authorized }
    })
  }
  function workReleaseAlertEventCapability(id, readSource) {
    const release = workRelease(id)
    const granted = !!release.document.multiScene && !!get('SELECT allowed FROM work_release_alert_events WHERE release=? AND allowed=1', id)
    const sources = granted ? all('SELECT source AS internal_id,public_id FROM work_release_event_sources WHERE release=? ORDER BY rowid', id) : []
    const available = sources.length > 0 && sources.every(source => !readSource(source.internal_id).quality)
    return { available }
  }
  async function workReleaseAlertEvents(id, readSource) {
    if (!workReleaseAlertEventCapability(id, readSource).available) fail(403, '此作品发布未授予上游活动事件或来源不可用')
    const sources = workReleaseAlertEventSources(id)
    const results = await Promise.all(sources.map(source => readAlertEvents({ releaseId: id, source, readSource, cache: alertEventCache })))
    workRelease(id)
    if (!get('SELECT allowed FROM work_release_alert_events WHERE release=? AND allowed=1', id)) fail(403, '此作品发布未授予上游活动事件')
    const events = results.flatMap(result => result.events.map(event => ({ ...event, source: result.source })))
    return {
      schema: 'work-alert-events@1',
      sources: results.map(({ events, ...source }) => source),
      deviceCount: new Set(events.map(event => event.deviceRef)).size,
      eventCount: events.length,
      events,
    }
  }
  function workReleaseHistoryAllowed(id) {
    const release = workRelease(id)
    return !!release.document.multiScene && !!get('SELECT allowed FROM work_release_history WHERE release=? AND allowed=1', id)
  }
  function workReleaseHistorySources(id) {
    workRelease(id)
    return all('SELECT source AS internal_id,public_id FROM work_release_history_sources WHERE release=? ORDER BY rowid', id)
      .map(source => ({ id: source.internal_id, publicId: source.public_id }))
  }
  function workReleaseHistoryCapability(id, readHistory) {
    const available = workReleaseHistoryAllowed(id) && workReleaseHistorySources(id).length > 0 &&
      workReleaseHistorySources(id).every(source => !readHistory(source.id).quality)
    return { available }
  }
  function workReleaseHistoryDefinition(id, input) {
    if (!workReleaseHistoryAllowed(id)) fail(403, '此作品发布未授予历史测点')
    const query = parseWorkHistoryQuery(input)
    const device = runtimeRows(id, 'device').find(row => row.public_id === query.device)
    if (!device) fail(403, '设备不属于此发布')
    const field = runtimeRows(id, 'field').find(row => row.parent === device.internal_id && row.public_id === query.metric)
    if (!field) fail(403, '测点不属于此发布设备')
    const sceneRow = get("SELECT version FROM work_release_resources WHERE release=? AND kind='scene' AND internal_id=?", id, device.parent)
    const scene = JSON.parse(get('SELECT document FROM versions WHERE id=?', sceneRow.version).document)
    const binding = scene.bindings.find(item => item.id === device.version)
    if (!binding) fail(403, '设备授权版本不可用')
    const definition = field.internal_id === 'value' ? binding : binding.fields?.[Number(field.internal_id.slice(6))]
    if (!definition) fail(403, '测点授权版本不可用')
    if (definition.valueType !== 'number') fail(400, '历史趋势仅支持数值测点')
    const source = workReleaseHistorySources(id).find(item => item.id === binding.sourceVersion)
    if (!source) fail(403, '测点来源不属于此历史发布')
    return { query, source, externalDeviceId: binding.externalDeviceId, fieldPath: definition.fieldPath, label: definition.label, unit: definition.unit, precision: definition.precision }
  }
  async function workReleaseHistory(id, input, readHistory) {
    const { query, source, externalDeviceId, fieldPath, label, unit, precision } = workReleaseHistoryDefinition(id, input)
    const result = await readWorkHistory({ releaseId: id, source: { ...source, externalDeviceId, fieldPath }, readHistory, query, cache: historyCache })
    workRelease(id)
    if (!workReleaseHistoryAllowed(id)) fail(403, '此作品发布未授予历史测点')
    return {
      schema: 'work-history@1', status: result.status,
      source: { source: source.publicId, quality: result.quality, lastSuccessAt: result.lastSuccessAt, reason: result.reason },
      deviceRef: query.device, metricRef: query.metric, label, unit, precision, valueType: 'number',
      from: query.from, to: query.to, timeZone: query.timeZone, intervalSeconds: query.intervalSeconds, aggregation: query.aggregation,
      points: result.points, sampleCount: result.sampleCount, completeBuckets: result.completeBuckets, completeness: result.completeness,
    }
  }
  function entryManifest(id) {
    const { additionalPages, ...entry } = workRelease(id).document
    return entry
  }
  function revokeWorkRelease(id, owner) {
    for (const key of alertEventCache.keys()) if (key.startsWith(id + '\0')) alertEventCache.delete(key)
    for (const key of historyCache.keys()) if (key.startsWith(id + '\0')) historyCache.delete(key)
    const row = get(`UPDATE work_releases SET revoked=1 WHERE id=? AND owner=?
      RETURNING json_array_length(document,'$.additionalPages') AS extraPages, json_type(document,'$.multiScene') AS multi`, id, owner)
    if (!row) fail(404, '作品发布不存在')
    return { ok: true, realtimeClear: row.extraPages > 0 || !!row.multi }
  }
  function createTerminal(release, owner, label, until, pairDigest) {
    const row = get('SELECT id,expires,document FROM work_releases WHERE id=? AND owner=? AND revoked=0 AND expires>?',release,owner,Date.now())
    if(!row)fail(404,'作品发布不存在或已失效')
    if(JSON.parse(row.document).multiScene)fail(400,'多场景作品暂不支持受管终端')
    if(!Number.isSafeInteger(until)||until<=Date.now()||until>row.expires)fail(400,'终端授权截止时间需在发布有效期内')
    const id = randomUUID()
    const pairExpires = Math.min(Date.now()+300000,until)
    run('INSERT INTO managed_terminals(id,release,owner,label,pair_digest,pair_expires,authorized_until,created) VALUES (?,?,?,?,?,?,?,?)',
      id,release,owner,label,pairDigest,pairExpires,until,Date.now())
    return {id,release,label,authorizedUntil:until,pairExpires}
  }
  function terminals(owner) {
    return all('SELECT t.id,t.release,t.label,t.authorized_until AS authorizedUntil,t.revoked,t.credential_digest IS NOT NULL AS paired,t.pair_expires AS pairExpires FROM managed_terminals t WHERE t.owner=? ORDER BY t.created DESC',owner)
  }
  function terminal(id) {
    const row=get(`SELECT t.id,t.release,t.authorized_until AS authorizedUntil,t.credential_digest AS credentialDigest,r.expires
      FROM managed_terminals t JOIN work_releases r ON r.id=t.release
      WHERE t.id=? AND t.revoked=0 AND r.revoked=0`,id)
    if(!row)fail(403,'终端或发布已撤销')
    if(Math.min(row.authorizedUntil,row.expires)<=Date.now())fail(410,'终端授权已到期')
    return row
  }
  const activeTerminal = db.prepare(`SELECT 1 FROM managed_terminals t JOIN work_releases r ON r.id=t.release
    WHERE t.id=? AND t.revoked=0 AND t.authorized_until>? AND t.credential_digest IS NOT NULL AND r.revoked=0 AND r.expires>?`)
  function isTerminalActive(id) {
    return !!activeTerminal.get(id,Date.now(),Date.now())
  }
  function pairTerminal(id, pairDigest, credentialDigest) {
    const row=terminal(id)
    const result=run(`UPDATE managed_terminals SET credential_digest=?,pair_digest=NULL,pair_expires=NULL
      WHERE id=? AND pair_digest=? AND pair_expires>? AND credential_digest IS NULL AND revoked=0
      AND release IN (SELECT id FROM work_releases WHERE revoked=0 AND expires>?)`,
      credentialDigest,id,pairDigest,Date.now(),Date.now())
    if(result.changes!==1)fail(403,'配对码无效或已使用')
    return {id,expires:row.expires,authorizedUntil:row.authorizedUntil}
  }
  function renewTerminal(id,owner,until) {
    if(!Number.isSafeInteger(until))fail(400,'请指定有效的授权截止时间')
    const result=run(`UPDATE managed_terminals SET authorized_until=? WHERE id=? AND owner=? AND revoked=0
      AND authorized_until>? AND authorized_until<? AND credential_digest IS NOT NULL
      AND release IN (SELECT id FROM work_releases WHERE revoked=0 AND expires>=?)`,until,id,owner,Date.now(),until,until)
    if(result.changes!==1)fail(400,'仅可为有效的已配对终端延长授权，且不能超过发布有效期')
    return {authorizedUntil:until}
  }
  function revokeTerminal(id,owner) {
    const result=run('UPDATE managed_terminals SET revoked=1,pair_digest=NULL,credential_digest=NULL WHERE id=? AND owner=? AND revoked=0',id,owner)
    if(result.changes!==1)fail(404,'终端不存在或已撤销')
    return {ok:true}
  }
  function previewWork(workId, owner, expected) {
    if (!Number.isInteger(expected) || expected < 0) fail(400, '作品 revision 不匹配')
    const current = readWork(workId, owner)
    if (current.document.revision !== expected) fail(409, '作品版本已变化，请重新读取')
    const document = validWorkDocument(current.document)
    const sceneIds = new Set()
    const deviceIds = new Set()
    for (const page of projectPages(document)) {
      for (const widget of page.widgets) {
        if (widget.sceneRef) sceneIds.add(widget.sceneRef)
        if (widget.deviceRef) deviceIds.add(widget.deviceRef)
        for (const ref of widget.deviceRefs ?? []) deviceIds.add(ref)
      }
      for (const rule of page.rules) for (const action of rule.do) if (action.deviceRef) deviceIds.add(action.deviceRef)
    }
    for (const location of document.multiScene?.locations ?? []) deviceIds.add(location.deviceRef)
    const access = {
      sources: document.multiScene && workScenes(document),
      scenes: Object.fromEntries([...sceneIds].sort().map((id, index) => [id, 'preview-scene-' + (index + 1)])),
      devices: Object.fromEntries([...deviceIds].sort().map((id, index) => [id, 'preview-device-' + (index + 1)])),
    }
    return {
      preview: true,
      capabilities: { offline: false, telemetry: false, models: false },
      document: compileProject(document, access, document.siteTemplate?.bookmarks ??
        (projectPages(document).some(page => page.initialBookmarkId) ? draft([...sceneIds][0]).cameraBookmarks : undefined)),
    }
  }
  function copyWork(workId, owner, expected) {
    if (!Number.isInteger(expected) || expected < 0) fail(400, '作品 revision 不匹配')
    const current = readWork(workId, owner)
    if (current.document.revision !== expected) fail(409, '作品版本已变化，请重新读取')
    const id = randomUUID()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = get('SELECT revision,document FROM works WHERE id=? AND owner=?', workId, owner)
      if (!row) fail(404, '作品不存在')
      if (row.revision !== expected) fail(409, '作品版本已变化，请重新读取')
      const source = validWorkDocument(JSON.parse(row.document))
      allowNewMode(source)
      const document = JSON.parse(JSON.stringify(source))
      document.revision = 0
      run('INSERT INTO works(id,owner,revision,document,updated) VALUES (?,?,?,?,?)', id, owner, 0, JSON.stringify(document), Date.now())
      db.exec('COMMIT')
      return { id, document }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function createWorkRuntime(releaseId, document, access) {
    if (!access.fields) return
    const sceneIds = projectScenes(document)
    const assets = new Map()
    const deviceIds = new Set()
    const definitions = new Map()
    let assetCount = 0
    const eventSources = new Map()
    const historySources = new Map()
    function grant(kind, parent, internalId, publicId, version = null) {
      run('INSERT INTO work_release_resources(release,kind,parent,internal_id,public_id,version) VALUES (?,?,?,?,?,?)',
        releaseId, kind, parent, internalId, publicId, version)
    }
    for (const sceneId of sceneIds) {
      const scene = draft(sceneId)
      const version = snapshot(scene, '作品运行数据')
      const view = viewerScene(scene)
      const publicSceneId = access.scenes[sceneId]
      grant('scene', '', sceneId, publicSceneId, version)
      const lookup = new Map(view.nodes.map(node => [node.id, node]))
      const bindingId = node => node.bindingId ?? (node.inherit && node.parentId ? lookup.get(node.parentId)?.bindingId : null)
      const registered = new Set()
      for (const binding of view.bindings) {
        const deviceId = binding.deviceInstanceId
        const publicDeviceId = access.devices[deviceId]
        const fields = access.fields[deviceId]
        if (!publicDeviceId || !fields) continue
        const models = document.multiScene ? deviceModels(view, deviceId) :
          view.nodes.filter(node => bindingId(node) === binding.id && node.assetVersionId)
        if (!models.length && !document.multiScene) continue
        if (document.multiScene) {
          const signature = JSON.stringify([binding.sourceVersion, binding.externalDeviceId,
            ...fields.map(key => key === 'value' ? [binding.fieldPath, binding.unit, binding.valueType] :
              binding.fields?.[Number(key.slice(6))])])
          if (definitions.has(deviceId) && definitions.get(deviceId) !== signature)
            fail(400, '同一设备主键在多个位置的采集或字段定义冲突')
          definitions.set(deviceId, signature)
          if (registered.has(deviceId)) continue
          registered.add(deviceId)
        }
        if (access.alertEvents) {
          if (!binding.sourceVersion || !get('SELECT id FROM sources WHERE id=?', binding.sourceVersion)) fail(400, '上游活动事件来源未批准')
          if (!eventSources.has(binding.sourceVersion)) {
            eventSources.set(binding.sourceVersion, 'source-' + (eventSources.size + 1))
            run('INSERT INTO work_release_event_sources(release,source,public_id) VALUES (?,?,?)', releaseId, binding.sourceVersion, eventSources.get(binding.sourceVersion))
          }
        }
        if (access.history) {
          const historySource = binding.sourceVersion && get('SELECT id,history_endpoint FROM sources WHERE id=?', binding.sourceVersion)
          if (!historySource?.history_endpoint) fail(400, '历史测点来源未明确配置')
          if (!historySources.has(binding.sourceVersion)) {
            historySources.set(binding.sourceVersion, 'source-' + (historySources.size + 1))
            run('INSERT INTO work_release_history_sources(release,source,public_id) VALUES (?,?,?)', releaseId, binding.sourceVersion, historySources.get(binding.sourceVersion))
          }
        }
        const first = !deviceIds.has(deviceId)
        deviceIds.add(deviceId)
        grant('device', sceneId, deviceId, publicDeviceId, binding.id)
        for (const [index, field] of fields.entries()) {
          if (field === 'value') {
            if (!binding.fieldPath) fail(400, '主字段未配置')
          } else {
            const fieldIndex = Number(field.slice(6))
            if (!binding.fields?.[fieldIndex]) fail(400, '授权字段不存在：' + field)
          }
          if (first) grant('field', deviceId, field, 'metric-' + (index + 1), binding.id)
        }
        for (const node of models) {
          if (!assets.has(node.assetVersionId)) {
            const publicAssetId = 'asset-' + (++assetCount)
            assets.set(node.assetVersionId, publicAssetId)
            grant('asset', sceneId, node.assetVersionId, publicAssetId, version)
          }
        }
      }
    }
    for (const deviceId of Object.keys(access.fields)) if (!deviceIds.has(deviceId)) fail(400, '设备没有可见模型或有效字段授权')
  }
  function runtimeRows(releaseId, kind) {
    workRelease(releaseId)
    return all('SELECT * FROM work_release_resources WHERE release=? AND kind=? ORDER BY rowid', releaseId, kind)
  }
  function workReleaseSceneView(releaseId, requested) {
    const multi = workRelease(releaseId).document.multiScene
    const scenes = runtimeRows(releaseId, 'scene').filter(row => requested === undefined || row.public_id === requested)
    if (requested !== undefined && !scenes.length) fail(404, '此场景不可用')
    if (!scenes.length) fail(403, '此发布未登记场景运行授权')
    const devices = runtimeRows(releaseId, 'device')
    const assets = runtimeRows(releaseId, 'asset')
    const fields = runtimeRows(releaseId, 'field')
    const assetRefs = Object.fromEntries(assets.map(row => [row.internal_id, row.public_id]))
    const aliases = JSON.parse(get('SELECT aliases FROM work_release_drafts WHERE release=?', releaseId)?.aliases ?? '{}')
    const cards = {}
    const publicScenes = []
    for (const sceneRow of scenes) {
      const scene = JSON.parse(get('SELECT document FROM versions WHERE id=?', sceneRow.version).document)
      const view = viewerScene(scene)
      const lookup = new Map(view.nodes.map(node => [node.id, node]))
      const bindingId = node => node.bindingId ?? (node.inherit && node.parentId ? lookup.get(node.parentId)?.bindingId : null)
      const publicCardsForScene = publicCards(view)
      const nodes = []
      for (const device of devices.filter(row => row.parent === sceneRow.internal_id)) {
        const binding = view.bindings.find(item => item.id === device.version)
        if (!binding) continue
        const models = multi ? deviceModels(view, device.internal_id) :
          view.nodes.filter(node => bindingId(node) === binding.id && node.assetVersionId)
        for (const [index, node] of models.entries()) {
          nodes.push({
            id: multi ? publicNodeId(sceneRow.public_id, device.public_id, index) : 'node-' + (nodes.length + 1),
            deviceRef: device.public_id,
            assetRef: assetRefs[node.assetVersionId],
            kind: node.kind ?? 'model',
            position: node.position,
            rotationRadiansXYZ: node.rotationRadiansXYZ,
            scale: node.scale,
          })
        }
        const card = publicCardsForScene[binding.id]
        const granted = fields.filter(field => field.parent === device.internal_id)
        const main = granted.find(field => field.internal_id === 'value')
        cards[device.public_id] = {
          title: card?.title ?? device.public_id,
          displayAlias: aliases[device.internal_id] ?? card?.displayAlias ?? device.public_id,
          label: main ? card?.label ?? '' : '',
          unit: main ? card?.unit ?? '' : '',
          precision: main ? card?.precision : undefined,
          valueType: main ? binding.valueType : undefined,
          metricRef: main?.public_id,
          fields: granted.filter(field => field.internal_id !== 'value').map(field => {
            const definition = binding.fields[Number(field.internal_id.slice(6))]
            return { id: field.public_id, label: definition.label, unit: definition.unit, precision: definition.precision, valueType: definition.valueType }
          }),
        }
      }
      publicScenes.push({ id: sceneRow.public_id, nodes, ...(multi && { defaultCamera:scene.defaultCamera }) })
    }
    const used = new Set(publicScenes.flatMap(scene => scene.nodes.map(node => node.assetRef)))
    return { scenes: publicScenes, cards, assets: assets.filter(row => requested === undefined || used.has(row.public_id)).map(row => ({ id: row.public_id })) }
  }
  function workReleaseAsset(releaseId, publicId) {
    workRelease(releaseId)
    const row = get("SELECT internal_id FROM work_release_resources WHERE release=? AND kind='asset' AND public_id=?", releaseId, publicId)
    if (!row) fail(403, '模型不属于此作品发布')
    return row.internal_id
  }
  function publicReading(reading) {
    return {
      quality: reading.quality,
      status: reading.status,
      value: reading.value,
      validUntil: reading.validUntil,
      observedAt: reading.observedAt,
      receivedAt: reading.receivedAt,
      sourceSequence: reading.sourceSequence,
      reason: '',
    }
  }
  function workReleaseTelemetryScene(releaseId) {
    const multi = workRelease(releaseId).document.multiScene
    const deviceRows = runtimeRows(releaseId, 'device')
    if (!deviceRows.length) fail(403, '此发布未登记读数授权')
    const fieldRows = runtimeRows(releaseId, 'field')
    const bindings = []
    const nodes = []
    const permissions = {}
    const seen = new Set()
    for (const device of deviceRows) {
      if (seen.has(device.public_id)) continue
      seen.add(device.public_id)
      const sceneRow = get("SELECT version FROM work_release_resources WHERE release=? AND kind='scene' AND internal_id=?", releaseId, device.parent)
      const scene = JSON.parse(get('SELECT document FROM versions WHERE id=?', sceneRow.version).document)
      const binding = scene.bindings.find(item => item.id === device.version)
      if (!binding) fail(403, '设备授权版本不可用')
      const granted = fieldRows.filter(field => field.parent === device.internal_id)
      const main = granted.find(field => field.internal_id === 'value')
      const additional = granted.filter(field => field.internal_id !== 'value')
      bindings.push({
        ...binding,
        id: multi ? device.public_id : binding.id,
        fieldPath: main ? binding.fieldPath : '',
        label: main ? binding.label : '',
        unit: main ? binding.unit : '',
        rules: [],
        fields: additional.map(field => binding.fields[Number(field.internal_id.slice(6))]),
      })
      nodes.push({ id: device.public_id, bindingId: multi ? device.public_id : binding.id })
      permissions[device.public_id] = {
        metricRef: main?.public_id,
        fields: additional.map(field => ({
          id: field.public_id,
          ...binding.fields[Number(field.internal_id.slice(6))],
        })),
      }
    }
    const sceneRow = get("SELECT version FROM work_release_resources WHERE release=? AND kind='scene' LIMIT 1", releaseId)
    const scene = JSON.parse(get('SELECT document FROM versions WHERE id=?', sceneRow.version).document)
    return { scene: { ...scene, nodes, bindings }, permissions }
  }
  function projectWorkReadings(readings, permissions) {
    return Object.fromEntries(Object.entries(readings).map(([id, reading]) => {
      const permission = permissions[id]
      return [id, {
        ...publicReading(reading),
        ...(permission.metricRef ? { metricRef: permission.metricRef } : {}),
        fields: permission.fields.map((field, index) => ({
          id: field.id,
          label: field.label,
          unit: field.unit,
          precision: field.precision,
          ...publicReading(reading.fields?.[index] ?? { quality: 'no_data', status: 'unknown', value: null }),
        })),
      }]
    }))
  }
  async function workReleaseTelemetry(releaseId, snapshot) {
    const { scene, permissions } = workReleaseTelemetryScene(releaseId)
    return projectWorkReadings(await snapshot(scene), permissions)
  }
  function workReleaseEvent(releaseId, chunk, permissions) {
    workRelease(releaseId)
    return chunk.toString().split('\n').map(line => {
      if (!line.startsWith('data:')) return line
      const readings = JSON.parse(line.slice(5))
      return 'data: ' + JSON.stringify(projectWorkReadings(readings, permissions))
    }).join('\n')
  }
  async function createWorkOffline(releaseId, snapshot) {
    if (workRelease(releaseId).document.multiScene) fail(403, '多场景作品暂不支持离线导出')
    if (!get('SELECT allowed FROM work_release_offline WHERE release=? AND allowed=1', releaseId)) fail(403, '此作品发布未授予离线导出')
    const release = workRelease(releaseId)
    const manifest = {
      format: 'work-offline@1',
      project: entryManifest(releaseId),
      ...(release.document.additionalPages && { notice: '多页面作品的离线包仅包含发布入口页' }),
      scene: workReleaseSceneView(releaseId),
    }
    const models = all("SELECT internal_id,public_id FROM work_release_resources WHERE release=? AND kind='asset' ORDER BY public_id", releaseId)
      .map(row => ({ id: row.public_id, data: readFileSync(file(asset(row.internal_id))) }))
    const readings = refreshReadings(await workReleaseTelemetry(releaseId, snapshot), Date.now(), true)
    return createOfflinePackage({ releaseId, manifest, models, readings, collectedAt: new Date().toISOString(), includeViewer: false })
  }
  return {
    check,source,publicCards,
    createWork,listWorks,sharedPages,readWork,saveWork,publishWork,workHistory,restoreWork,workRelease,isWorkReleaseActive,revokeWorkRelease,previewWork,copyWork,
    exportSiteTemplate,importSiteTemplate,siteTemplateTargets,entryManifest,
    createTerminal,terminals,terminal,isTerminalActive,pairTerminal,renewTerminal,revokeTerminal,
    workReleaseSceneView,workReleaseAsset,workReleaseTelemetry,workReleaseTelemetryScene,workReleaseEvent,createWorkOffline,
    workReleaseInspectionExportAllowed,createWorkInspectionCsv,workReleaseAlertEventCapability,workReleaseAlertEvents,
    workReleaseHistoryAllowed,workReleaseHistoryCapability,workReleaseHistory,
    deviceProfiles,devices,addDeviceProfile,addDevice,
    audit,
    auditLogs(limit=200){
     const count=Number.isInteger(limit)?Math.max(1,Math.min(500,limit)):200
     return all('SELECT event,result,target_digest,created_at,actor,ip_digest FROM audit_logs ORDER BY rowid DESC LIMIT ?',count)
      .map(row=>({event:row.event,result:row.result,targetDigest:row.target_digest,createdAt:row.created_at,actor:row.actor,ipDigest:row.ip_digest}))
    },
    releaseAccess(id,limit=200){
     const count=Number.isInteger(limit)?Math.max(1,Math.min(500,limit)):200
     return all("SELECT event,result,target_digest,created_at,actor,ip_digest FROM audit_logs WHERE target_digest=? AND event IN ('release.session','release.manifest','release.model','release.telemetry.open','release.access') ORDER BY rowid DESC LIMIT ?",hash('release:'+id),count)
      .map(row=>({event:row.event,result:row.result,targetDigest:row.target_digest,createdAt:row.created_at,actor:row.actor,ipDigest:row.ip_digest}))
    },
    presets:()=>all('SELECT * FROM presets ORDER BY name').map(r=>({...r,binding:JSON.parse(r.binding)})),
    preset(name,binding){run('INSERT OR REPLACE INTO presets VALUES (?,?)',name,JSON.stringify(binding))},
    sources:()=>all('SELECT id,label,mode,protocol,period,requires_secret,secret IS NOT NULL AS hasSecret,history_endpoint IS NOT NULL AS hasHistory FROM sources ORDER BY rowid'),
    sourceConfig:id=>get('SELECT * FROM sources WHERE id=?',id),
    addSource({id,endpoint,label,mode,protocol,period,required,historyEndpoint}){
     if(get('SELECT id FROM sources WHERE endpoint=?',endpoint))fail(409,'此资源已登记')
     run('INSERT INTO sources(id,endpoint,label,mode,protocol,period,requires_secret,history_endpoint) VALUES(?,?,?,?,?,?,?,?)',id,endpoint,label,mode,protocol,period,+required,historyEndpoint??null)
    },
    setSecret(id,value){run('UPDATE sources SET secret=? WHERE id=?',value,id)},
    draft,scenes,makeScene,archiveScene,deleteScene,restoreScene,versions,snapshot,rollback,migrateAsset,toProject,fromProject,assetMeta,original,
    save,
    upload,
    list,
    remove,
    file,
    asset,
    publish,
    release,
    releases,
    revoke,
    close: () => db.close(),
  }
}
