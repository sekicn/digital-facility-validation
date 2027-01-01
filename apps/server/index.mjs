import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import limit from '@fastify/rate-limit'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream, readdirSync, existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import Ajv from 'ajv'
import { viewerScene } from '../../packages/scene-contract/visibility.ts'
import { metricSources } from './metric-sources.mjs'
import { binding } from '../../packages/scene-contract/index.ts'
import { hash, fail, openStore } from './store.mjs'
import {approved,createScheduler} from './telemetry.mjs'
import {createTemplate} from './templates.mjs'
import {createOfflinePackage} from './offline.mjs'
import {createArchiveFromEnv} from './archive.mjs'
import {assetDiff} from './asset-diff.mjs'
import {secretBox,sourcePolicy} from './sources.mjs'

const random = () => randomBytes(32).toString('base64url')
const validBinding = new Ajv().compile(binding)
const validText = (value, max = 80) =>
  typeof value === 'string' && value.length <= max && /^[^<>\x00-\x1f]*\S[^<>\x00-\x1f]*$/.test(value)
function validLinks(links) {
  if (!Array.isArray(links) || links.length > 8) return false
  return links.every((link) => {
    if (!link || Object.keys(link).some((key) => !['label', 'url'].includes(key)) || !validText(link.label) || typeof link.url !== 'string' || link.url.length > 300) return false
    try {
      const url = new URL(link.url)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    } catch { return false }
  })
}
function validProfile(input) {
  if (!input || Object.keys(input).some((key) => !['name', 'fields', 'rules', 'detailTemplateVersion', 'links'].includes(key))) return false
  if (!validText(input.name) || !validText(input.detailTemplateVersion) || !validLinks(input.links ?? []) ||
      !Array.isArray(input.fields) || input.fields.length > 12 || !Array.isArray(input.rules) || input.rules.length > 8) return false
  return input.fields.every((field) => field && Object.keys(field).every((key) => ['key', 'label', 'valueType', 'unit', 'precision'].includes(key)) &&
    validText(field.key) && validText(field.label) && ['number', 'string', 'boolean'].includes(field.valueType) &&
    typeof field.unit === 'string' && field.unit.length <= 18 && !/[<>]/.test(field.unit) &&
    (field.precision === undefined || (Number.isInteger(field.precision) && field.precision >= 0 && field.precision <= 8))) &&
    input.rules.every((rule) => rule && Object.keys(rule).every((key) => ['op', 'operand', 'status'].includes(key)) &&
      ['eq', 'gt', 'gte', 'lt', 'lte'].includes(rule.op) &&
      ['warning', 'critical'].includes(rule.status) && ['number', 'string', 'boolean'].includes(typeof rule.operand))
}
function parseEditors(raw='[]'){
 const editors=JSON.parse(raw)
 if(!Array.isArray(editors)||editors.length>32)throw Error('EDITORS 配置无效')
 const ids=new Set()
 for(const editor of editors){
  if(!editor||typeof editor.id!=='string'||!/^[a-zA-Z0-9_.-]{1,80}$/.test(editor.id)||ids.has(editor.id)||typeof editor.key!=='string'||editor.key.length<20||editor.key.length>2048)throw Error('EDITORS 需要唯一 ID 和至少 20 字符密钥')
  ids.add(editor.id)
 }
 return editors
}
export async function createApp(env = process.env) {
  const owner = env.OWNER_KEY
  const editors = parseEditors(env.EDITORS)
  if (!owner || owner.length < 20) throw Error('请提供至少 20 字符的 OWNER_KEY')
  const url = approved(env.TEST_ENDPOINT)
  const policy=sourcePolicy(env.REST_ALLOWLIST)
  const box=secretBox(env.SOURCE_MASTER_KEY)
  const testPeriod=Number(env.POLL_MS??10000)
  const terminalLeaseMs = Number(env.TERMINAL_SESSION_MS ?? 60000)
  if (!Number.isInteger(terminalLeaseMs) || terminalLeaseMs < 5000 || terminalLeaseMs > 300000)
    throw Error('终端会话有效期应为 5000–300000 ms')
  if(!Number.isInteger(testPeriod)||testPeriod<2000||testPeriod>60000)throw Error('周期应为 2000–60000 ms')
  const store=openStore(env.STORAGE||'.storage',url,env)
  const archive=env.archive??createArchiveFromEnv(env)
  const hub=createScheduler({store,policy,box,testUrl:url,testKey:env.TEST_KEY,testPeriod,audit:store.audit})
  const previews=new Map()
  const app = Fastify({
    bodyLimit: 256 * 1024,
    requestTimeout: 15000,
    forceCloseConnections: process.env.NODE_ENV === 'test',
  })
  const sessions = new Map()
  const terminalSessions = new Map()
  await app.register(cookie)
  await app.register(limit, { max: 240, timeWindow: 60000 })
  app.addContentTypeParser(
    ['model/gltf-binary','application/zip'],
    { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 },
    (_req, buf, done) => done(null, buf),
  )
  app.setErrorHandler((err, req, res) => {
    const code = err.publicCode || err.statusCode || 500
    res.code(code).send({
      error: err.publicCode
        ? err.message
        : code === 413
          ? req.url.startsWith('/api/manage/work-templates') ? '跨站作品导入请求过大（作品包最多 64 KiB）' :
            req.url.startsWith('/api/manage/projects') ? '项目包超过 64 MiB' : '上传超过 12 MiB'
          : code === 429
            ? '操作频繁，请稍后重试'
            : '请求失败，请检查格式或服务状态',
    })
  })
  app.addHook('onRequest', async (req, res) => {
    res.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; img-src 'self' data: blob:; worker-src 'self' blob:",
    })
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      (req.headers['x-studio'] !== '1' ||
        (req.headers.origin && req.headers.origin !== (env.PUBLIC_ORIGIN || 'http://' + req.host)))
    )
      fail(403, '请从同源页面操作')
  })
  app.addHook('preClose', async () => hub.close())
  app.addHook('onClose', async () => {
    store.close()
    await archive?.close?.()
  })
  const cleanup = setInterval(() => {
    for(const [id,s] of sessions)if(s.until<=Date.now())sessions.delete(id)
    for(const [id,s] of terminalSessions)if(s.until<=Date.now())terminalSessions.delete(id)
    for(const [id,p] of previews)if(p.until<=Date.now())previews.delete(id)
  }, 60000)
  cleanup.unref()
  app.addHook('onClose', async () => clearInterval(cleanup))
  function issue(res, scope, subject=scope, area='releases') {
    const session = random()
    const role=scope==='owner'?'owner':scope==='editor'?'editor':'viewer'
    sessions.set(hash(session), { scope, role, subject, until: Date.now() + 1800000 })
    const path = ['owner','editor'].includes(scope) ? '/api/manage' : '/api/' + area + '/' + scope
    res.setCookie('studio', session, {
      httpOnly: true,
      secure: env.PUBLIC_ORIGIN?.startsWith('https:') ?? false,
      sameSite: 'strict',
      path,
      maxAge: 1800,
    })
    return { ok: true }
  }
  function authorize(req, scope) {
    const session = sessions.get(hash(req.cookies.studio || ''))
    const allowed=session&&(scope==='editor'?['owner','editor'].includes(session.role):session.scope===scope)
    if (!allowed || session.until <= Date.now())
      fail(403, '访问已失效或没有权限')
    req.session=session
    return session.until
  }
  function authorizeTerminal(req, id) {
    const session=terminalSessions.get(hash(req.cookies.terminal || ''))
    if(!session||session.id!==id||session.until<=Date.now())fail(403,'终端会话已失效')
    const terminal=store.terminal(id)
    if(!terminal.credentialDigest)fail(403,'终端尚未配对')
    return { ...terminal, session }
  }
  function disconnectTerminal(id) {
    hub.close('terminal:'+id, 'revoked')
    for(const [key,session] of terminalSessions) {
      if(session.id===id) terminalSessions.delete(key)
    }
  }
  const audit=(req,event,result,target)=>store.audit(event,result,target,req.session?.subject??'owner',req.ip)
  const restricted = { config: { rateLimit: { max: 12, timeWindow: 60000 } } }
  // Keep the original owner login endpoint for existing clients.
  app.post('/api/login',restricted,async(req,res)=>{
    const supplied=req.body?.key
    const matches=(key)=>typeof supplied==='string'&&timingSafeEqual(Buffer.from(hash(supplied)),Buffer.from(hash(key)))
    const editor=editors.find(item=>matches(item.key))
    const scope=matches(owner)?'owner':editor?'editor':null
    if(!scope){
     store.audit('login','denied','owner','anonymous',req.ip)
     fail(401,'登录失败')
    }
    const subject=scope==='owner'?'owner':'editor:'+editor.id
    store.audit('login','success',scope,subject,req.ip)
    return issue(res,scope,subject)
  })
  function model(id, res) {
    const asset = store.asset(id)
    if (!asset || !existsSync(store.file(asset))) fail(404, '模型文件缺失')
    return res.type('model/gltf-binary').send(createReadStream(store.file(asset)))
  }
  await app.register(
    async (api) => {
      api.addHook('onRequest', async (req) => {
        authorize(req, 'editor')
      })
      api.get('/workspace', async (req,res) => {
       const draft=store.draft(req.query.scene)
       res.header('ETag','"'+draft.revision+'"')
       const sharedPages=store.sharedPages(draft.sceneId,req.session.subject)
       return {draft,sharedPages,multipage:env.WORK_MULTIPAGE!=='0',multiscene:env.WORK_MULTISCENE!=='0',
        assets:store.list(),source:store.source,sources:store.sources(),presets:store.presets(),deviceProfiles:store.deviceProfiles(),devices:store.devices(),releases:store.releases(),scenes:store.scenes(),versions:store.versions(draft.sceneId),role:req.session.role,actor:req.session.subject}
      })
      api.get('/device-profiles',async()=>store.deviceProfiles())
      api.post('/device-profiles',async req=>{
       if(!validProfile(req.body))fail(400,'设备档案字段、状态规则或链接无效')
       const {name,fields,rules,detailTemplateVersion,links}=req.body
       return store.addDeviceProfile({id:randomUUID(),name,fields,rules,detailTemplateVersion,links})
      })
      api.get('/devices',async()=>store.devices())
      api.post('/devices',async req=>{
       const input=req.body
       if(!input||Object.keys(input).some(key=>!['profileId','dataSourceId','externalDeviceId','displayAlias','binding'].includes(key)))
        fail(400,'设备实例字段无效')
       const {profileId,dataSourceId,externalDeviceId,displayAlias}=input
       const id=randomUUID()
       const binding={...input.binding,deviceInstanceId:id}
       if(!store.deviceProfiles().some(profile=>profile.id===profileId)||
          (dataSourceId!==null&&!store.sourceConfig(dataSourceId))||
          !validText(externalDeviceId)||!validText(displayAlias)||!validBinding(binding)||!validLinks(binding.links??[])||
          binding.sourceVersion!==dataSourceId||binding.externalDeviceId!==externalDeviceId)
        fail(400,'设备实例、来源或非秘密映射快照无效')
       return store.addDevice({id,profileId,dataSourceId,externalDeviceId,displayAlias,binding})
      })
      api.get('/audit-logs',async req=>{authorize(req,'owner');return store.auditLogs(Number(req.query.limit))})
      api.get('/release-access/:id',async req=>{authorize(req,'owner');return store.releaseAccess(req.params.id,Number(req.query.limit))})
      api.get('/scenes',async()=>store.scenes())
      api.get('/works',async req=>store.listWorks(req.query.scene,req.session.subject))
      api.post('/works',async req=>store.createWork(req.body?.document,req.session.subject))
      api.get('/works/:id',async req=>store.readWork(req.params.id,req.session.subject))
      api.get('/works/:id/site-template',async (req,res)=>{
       res.header('Cache-Control','no-store')
       return store.exportSiteTemplate(req.params.id,req.session.subject)
      })
      api.get('/work-templates/targets',async req=>store.siteTemplateTargets(req.query.scene))
      api.post('/work-templates/import',{...restricted,bodyLimit:96*1024},async req=>store.importSiteTemplate(req.body,req.session.subject))
      api.put('/works/:id',async req=>store.saveWork(req.params.id,req.body?.revision,req.body?.document,req.session.subject))
      api.post('/works/:id/previews',async req=>store.previewWork(req.params.id,req.session.subject,req.body?.revision))
      api.post('/works/:id/copies',async req=>store.copyWork(req.params.id,req.session.subject,req.body?.revision))
      api.get('/works/:id/releases',async req=>{
       authorize(req,'owner')
       return store.workHistory(req.params.id,req.session.subject)
      })
      api.post('/works/:id/releases/:release/restore',async req=>{
       authorize(req,'owner')
       return store.restoreWork(req.params.id,req.session.subject,req.params.release,req.body?.revision)
      })
      api.post('/works/:id/releases',restricted,async req=>{
       authorize(req,'owner')
       if(Object.keys(req.body ?? {}).some(key=>!['revision','days','audience','entryPageId','pageIds'].includes(key)))
        fail(400,'仅可发布已保存的作品版本')
       const days=req.body?.days??1
       if(!Number.isInteger(days)||days<1||days>30)fail(400,'有效期为 1–30 天')
       const token=random()
       const published=store.publishWork(req.params.id,req.session.subject,req.body?.revision,hash(token),Date.now()+days*86400000,
         req.body?.audience,req.body?.entryPageId,req.body?.pageIds)
       return {...published,token}
      })
      api.get('/terminals',async req=>{
       authorize(req,'owner')
       return store.terminals(req.session.subject)
      })
      api.post('/terminals',restricted,async req=>{
       authorize(req,'owner')
       if(!req.body||Object.keys(req.body).some(key=>!['release','label','authorizedUntil'].includes(key))||
          !validText(req.body.label)||typeof req.body.release!=='string')fail(400,'请指定有效作品发布、终端名称和授权期限')
       const code=random()
       return {...store.createTerminal(req.body.release,req.session.subject,req.body.label,req.body.authorizedUntil,hash(code)),code}
      })
      api.put('/terminals/:id/authorization',restricted,async req=>{
       authorize(req,'owner')
       if(Object.keys(req.body??{}).some(key=>key!=='authorizedUntil'))fail(400,'仅可调整授权截止时间')
       const result=store.renewTerminal(req.params.id,req.session.subject,req.body?.authorizedUntil)
       hub.close('terminal:'+req.params.id)
       return result
      })
      api.delete('/terminals/:id',async req=>{
       authorize(req,'owner')
       const result=store.revokeTerminal(req.params.id,req.session.subject)
       disconnectTerminal(req.params.id)
       return result
      })
      api.delete('/work-releases/:id',async req=>{
       authorize(req,'owner')
       const {ok,realtimeClear}=store.revokeWorkRelease(req.params.id,req.session.subject)
       hub.close(req.params.id,realtimeClear?'work-revoked':undefined)
       for (const terminal of store.terminals(req.session.subject)) {
         if (terminal.release === req.params.id) disconnectTerminal(terminal.id)
       }
       return {ok}
      })
      api.post('/templates/:key',restricted,async req=>{
       const doc=await createTemplate(req.params.key,store)
       if(!doc)fail(400,'场景模板不存在')
       return doc
      })
      api.post('/scenes',async req=>store.makeScene(req.body?.copy??(req.body?.from?store.draft(req.body.from):null),req.body?.name))
      api.patch('/scenes/:id',async req=>{
       if(typeof req.body?.archived!=='boolean')fail(400,'请选择归档或恢复')
       store.archiveScene(req.params.id,req.body.archived)
       return {ok:true}
      })
      api.delete('/scenes/:id',async req=>{
       store.deleteScene(req.params.id)
       return {ok:true}
      })
      api.post('/scenes/:id/restore',async req=>{
       store.restoreScene(req.params.id)
       return {ok:true}
      })
      api.put('/draft', async (req,res) => {
       if(req.headers['if-match'] && req.headers['if-match']!=='"'+req.body?.revision+'"')fail(409,'保存版本不匹配')
       const draft=store.save(req.body)
       res.header('ETag','"'+draft.revision+'"')
       return draft
      })
      api.post('/versions',async req=>{
       const scene=store.draft(req.body?.scene)
       if(scene.revision!==req.body?.revision)fail(409,'请先同步最新草稿')
       return {id:store.snapshot(scene,req.body.name)}
      })
      api.post('/versions/:id/restore',async req=>store.rollback(req.body?.scene,req.params.id,req.body?.revision))
      api.get('/projects/:id',async(req,res)=>res.type('application/zip').header('Content-Disposition','attachment; filename="scene-project.zip"').send(store.toProject(req.params.id)))
      api.post('/projects',{...restricted,bodyLimit:64*1024*1024},async req=>{
       if(!Buffer.isBuffer(req.body))fail(400,'请选择 ZIP 项目包')
       try{
        const scene=await store.fromProject(req.body)
        audit(req,'project.import','success','scene:'+scene.sceneId)
        return scene
       }catch(error){
        audit(req,'project.import','denied','project')
        throw error
       }
      })
      api.post('/assets', { ...restricted, bodyLimit: 12 * 1024 * 1024 }, async req=>{
       try{
        const result=await store.upload(req.query.name,req.body,req.query.entry)
        audit(req,'asset.upload','success','asset:'+(result.id??req.query.name))
        return result
       }catch(error){
        audit(req,'asset.upload','denied','asset:'+req.query.name)
        throw error
       }
      })
      api.post('/assets/:id/versions', { ...restricted, bodyLimit: 12 * 1024 * 1024 }, async req=>{
       try{
        const result=await store.upload(req.query.name,req.body,req.query.entry,req.params.id)
        audit(req,'asset.upload','success','asset:'+(result.id??req.params.id))
        return result
       }catch(error){
        audit(req,'asset.upload','denied','asset:'+req.params.id)
        throw error
       }
      })
      api.patch('/assets/:id',async req=>{
       store.assetMeta(req.params.id,req.body?.name,req.body?.tags)
       return {ok:true}
      })
      api.get('/assets/:root/diff',async req=>{
       const from=store.asset(req.query.from),to=store.asset(req.query.to)
       if(!from||!to)fail(404,'资产版本不存在')
       if(from.asset_root_id!==req.params.root||to.asset_root_id!==req.params.root||from.asset_root_id!==to.asset_root_id)fail(409,'只能比较同一资产根的版本')
       return assetDiff(from,to)
      })
      api.post('/assets/:root/migrate',restricted,async req=>{
       try{
        const result=store.migrateAsset(req.params.root,req.body??{})
        audit(req,'asset.migrate','success','asset:'+req.params.root)
        return result
       }catch(error){
        audit(req,'asset.migrate','denied','asset:'+req.params.root)
        throw error
       }
      })
      api.get('/assets/:id/original',async(req,res)=>{
       const a=store.asset(req.params.id)
       if(!a?.original_hash)fail(404,'原始 ZIP 不存在')
       return res.header('Content-Disposition','attachment; filename="original.zip"').type('application/zip').send(createReadStream(store.original(a)))
      })
      api.get('/assets/:id', async (req, res) => model(req.params.id, res))
      api.delete('/assets/:id', async (req) => {
        store.remove(req.params.id)
        return { ok: true }
      })
      api.post('/presets',async req=>{
       const {name,binding}=req.body??{}
       if(typeof name!=='string'||!name.trim()||name.length>80||!validBinding(binding))fail(400,'请输入名称并完成档案映射')
       store.preset(name,binding)
       return {ok:true}
      })
      api.post('/sources',restricted,async req=>{
       authorize(req,'owner')
       const {endpoint,mode,label,period,required,protocol='rest',historyEndpoint}=req.body??{}
       if(!['rest','mqtt','sse','ws'].includes(protocol))fail(400,'数据源协议无效')
       if(!policy(endpoint,mode,protocol)){
        audit(req,'ssrf.target','denied','endpoint:'+endpoint)
        audit(req,'source.create','denied','endpoint:'+endpoint)
        fail(403,'数据源目标未在对应协议的部署白名单登记')
       }
       if(historyEndpoint!==undefined){
        if(protocol!=='rest'||typeof historyEndpoint!=='string')fail(400,'仅 REST 来源可配置历史端点')
        if(!policy(historyEndpoint,'collection','rest')){
         audit(req,'ssrf.target','denied','source:history')
         audit(req,'source.create','denied','source:history')
         fail(403,'历史数据源目标未在部署白名单登记')
        }
       }
       if(typeof label!=='string'||!label.trim()||label.length>80||!Number.isInteger(period)||period<2000||period>60000||typeof required!=='boolean')fail(400,'请检查名称和 2000–60000 ms 轮询周期')
       const id=randomUUID()
       store.addSource({endpoint,mode,label,period,required,protocol,id,historyEndpoint})
       audit(req,'source.create','success','source:'+id)
       return {id}
      })
      api.put('/sources/:id/secret',restricted,async(req,res)=>{
       authorize(req,'owner')
       const {id}=req.params
       if(!store.sourceConfig(id)||id===store.source)fail(404,'来源不存在')
       const secret=req.body?.secret
       if(!box)fail(409,'部署尚未配置 SOURCE_MASTER_KEY')
       if(typeof secret!=='string'||!secret.length||secret.length>2048||/[^\x21-\x7e]/.test(secret))fail(400,'请输入有效 Bearer 凭据')
       store.setSecret(id,box.seal(id,secret))
       hub.reset(id)
       audit(req,'source.secret','success','source:'+id)
       return res.code(204).send()
      })
      api.post('/test',restricted,async req=>{
        const b=req.body
        const source=b?.sourceVersion&&store.sourceConfig(b.sourceVersion)
        if(!validBinding(b)||!b.externalDeviceId||!b.fieldPath||!source||(!b.deviceIdPath&&source.mode!=='device'))
          fail(400,'请检查来源、设备键及路径')
        return hub.test(b,req.session?.subject,req.ip)
      })
      api.post('/publish',restricted,async req=>{
       authorize(req,'owner')
        const days=req.body?.days??1
        if(!Number.isInteger(days)||days<1||days>30)fail(400,'有效期为 1–30 天')
        const token=random()
        try{
         const id=store.publish(req.body?.revision,token,Date.now()+days*86400000,req.body?.scene,hub.canRead)
         audit(req,'release.publish','success','release:'+id)
         return {id,token}
        }catch(error){
         audit(req,'release.publish','denied','scene:'+req.body?.scene)
         throw error
        }
      })
      function preview(req){
       const p=previews.get(req.params.id)
       if(!p||p.until<=Date.now()||p.owner!==hash(req.cookies.studio))fail(403,'预览已失效')
       return p
      }
      api.post('/previews',async req=>{
       store.check(req.body)
       for(const [id,p] of previews)if(p.owner===hash(req.cookies.studio)){hub.close(id);previews.delete(id)}
       if(previews.size>=32)fail(429,'预览数量已达上限')
       const id=randomUUID()
       previews.set(id,{doc:viewerScene(req.body),owner:hash(req.cookies.studio),until:Math.min(Date.now()+1800000,authorize(req,'editor'))})
       return {id}
      })
      api.get('/previews/:id/manifest',async req=>manifest(preview(req).doc,null))
      api.get('/previews/:id/models/:asset',async(req,res)=>{
       const p=preview(req)
       if(!p.doc.nodes.some(n=>n.assetVersionId===req.params.asset))fail(403,'模型不属于此预览')
       return model(req.params.asset,res)
      })
      api.get('/previews/:id/telemetry',async(req,res)=>{
       const {doc,until}=preview(req)
       return sse(res,req.params.id,doc,until)
      })
      api.delete('/previews/:id',async(req,res)=>{
       preview(req)
       hub.close(req.params.id)
       previews.delete(req.params.id)
       return res.code(204).send()
      })
      api.post('/releases/:id/offline',restricted,async(req,res)=>{
       authorize(req,'owner')
       const release=store.release(req.params.id)
       if(!release)fail(404,'发布不存在、已过期或已撤销')
       const document=viewerScene(JSON.parse(release.document))
       const readings=await hub.snapshot(document)
       const publicManifest=manifest(document,release.version,release.cards?JSON.parse(release.cards):null)
       const models=[...new Set(document.nodes.map(n=>n.assetVersionId).filter(Boolean))].map(id=>({id,data:readFileSync(store.file(store.asset(id)))}))
       const bytes=createOfflinePackage({releaseId:release.id,manifest:publicManifest,models,readings,collectedAt:new Date().toISOString()})
       await archive?.save({id:release.id,manifest:publicManifest,models})
       audit(req,'release.offline','success','release:'+release.id)
       return res.header('Content-Disposition','attachment; filename="space-workshop-offline.zip"').type('application/zip').send(bytes)
      })
      api.delete('/releases/:id', async (req) => {
        authorize(req,'owner')
        store.revoke(req.params.id)
        hub.close(req.params.id)
        audit(req,'release.revoke','success','release:'+req.params.id)
        return { ok: true }
      })
    },
    { prefix: '/api/manage' },
  )
  function manifest(scene,sceneVersionId,cards){
   const {name,revision,sceneId,nodes,bindings,defaultCamera,cameraBookmarks,environment}=scene
   return {name,revision,sceneId,nodes,defaultCamera,cameraBookmarks,environment,sceneVersionId,
    test:!!store.source&&bindings.some(b=>b.sourceVersion===store.source),
    metricSources:metricSources(bindings),
    cards:cards ? Object.fromEntries(bindings.map(({id}) => [id, cards[id]])) : store.publicCards(scene)}
  }
  function sse(res,id,scene,until){
   res.hijack()
   res.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'})
   hub.open(res.raw,id,scene,until)
  }
  function workSse(res,id,until,streamId=id,isActive=store.isWorkReleaseActive){
   const {scene,permissions}=store.workReleaseTelemetryScene(id)
   res.hijack()
   res.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'})
   const write=res.raw.write.bind(res.raw)
   res.raw.write=(chunk,encoding,callback)=>{
    if(res.raw.destroyed)return false
    try{
     return write(store.workReleaseEvent(id,chunk,permissions),encoding,callback)
    }catch{
     res.raw.end()
     return false
    }
   }
   hub.open(res.raw,streamId,scene,until,isActive)
  }
  function active(id) {
    const release = store.release(id)
    if (!release) fail(403, '发布不存在、已过期或已撤销')
    return release
  }
  app.post('/api/releases/:id/session', restricted, async (req, res) => {
    const { id } = req.params
    const token = req.body?.token
    try{
      if (
        typeof token !== 'string' ||
        !timingSafeEqual(Buffer.from(hash(token)), Buffer.from(active(id).digest))
      )
        fail(403, '分享凭据无效')
      store.audit('release.session','success','release:'+id,'release',req.ip)
      return issue(res, id)
    }catch(error){
      store.audit('release.session','denied','release:'+id,'release',req.ip)
      throw error
    }
  })
  await app.register(
    async (api) => {
      api.addHook('onRequest', async (req) => {
       try{
        authorize(req, req.params.id)
        active(req.params.id)
       }catch(error){
        store.audit('release.access','denied','release:'+req.params.id,'release',req.ip)
        throw error
       }
      })
      api.get('/manifest',async req=>{
       const release=active(req.params.id)
       store.audit('release.manifest','success','release:'+req.params.id,'release',req.ip)
       return manifest(viewerScene(JSON.parse(release.document)),release.version,release.cards?JSON.parse(release.cards):null)
      })
      api.get('/models/:asset', async (req, res) => {
        const scene = viewerScene(JSON.parse(active(req.params.id).document))
        if (!scene.nodes.some((n) => n.assetVersionId === req.params.asset))
          fail(403, '模型不属于此发布')
        const result=model(req.params.asset, res)
        store.audit('release.model','success','release:'+req.params.id,'release',req.ip)
        return result
      })
      api.get('/telemetry', async (req, res) => {
        const release = active(req.params.id)
        const until = Math.min(release.expires, authorize(req, release.id))
        store.audit('release.telemetry.open','success','release:'+req.params.id,'release',req.ip)
        return sse(res,release.id,viewerScene(JSON.parse(release.document)),until)
      })
    },
    { prefix: '/api/releases/:id' },
  )
  app.post('/api/work-releases/:id/session', restricted, async (req, res) => {
    const { id } = req.params
    const token = req.body?.token
    const release = store.workRelease(id)
    if (typeof token !== 'string' || !timingSafeEqual(Buffer.from(hash(token)), Buffer.from(release.digest)))
      fail(403, '分享凭据无效')
    return issue(res, id, id, 'work-releases')
  })
  await app.register(
    async (api) => {
      api.addHook('onRequest', async (req) => {
        authorize(req, req.params.id)
        store.workRelease(req.params.id)
      })
      api.get('/manifest', async req => {
        const document = store.workRelease(req.params.id).document
        const page = req.query.page
        if (page !== undefined && page !== document.page.id && !document.additionalPages?.some(item => item.id === page))
          fail(404, '页面不可用')
        return document
      })
      api.get('/capabilities', async req => ({ inspectionExport: store.workReleaseInspectionExportAllowed(req.params.id) }))
      api.get('/alert-events/capability', async req => store.workReleaseAlertEventCapability(req.params.id, hub.readSource))
      api.get('/alert-events', async req => {
        if (Object.keys(req.query ?? {}).length) fail(400, '活动事件仅允许发布内授权范围')
        const events = await store.workReleaseAlertEvents(req.params.id, hub.readSource)
        authorize(req, req.params.id)
        if (!store.workReleaseAlertEventCapability(req.params.id, hub.readSource).available) fail(403, '事件来源或授权已失效')
        return events
      })
      api.get('/history/capability', async req => store.workReleaseHistoryCapability(req.params.id, hub.readHistory))
      api.get('/history', async req => {
        const history = await store.workReleaseHistory(req.params.id, req.query, hub.readHistory)
        authorize(req, req.params.id)
        if (!store.workReleaseHistoryAllowed(req.params.id)) fail(403, '历史测点授权已失效')
        return history
      })
      api.get('/scene', async req => store.workReleaseSceneView(req.params.id, req.query.scene))
      api.get('/models/:asset', async (req, res) => model(store.workReleaseAsset(req.params.id, req.params.asset), res))
      api.get('/telemetry', async req => store.workReleaseTelemetry(req.params.id, hub.snapshot))
      api.get('/inspection-export.csv', restricted, async (req, res) => {
        if (!store.workReleaseInspectionExportAllowed(req.params.id)) fail(403, '此作品发布未授予巡检导出')
        const csv = await store.createWorkInspectionCsv(req.params.id, req.query, hub.snapshot)
        authorize(req, req.params.id)
        if (!store.workReleaseInspectionExportAllowed(req.params.id)) fail(403, '此作品发布未授予巡检导出')
        return res.header('Content-Disposition', 'attachment; filename="inspection-current.csv"').type('text/csv; charset=utf-8').send(csv)
      })
      api.get('/stream', async (req, res) => {
        const until = Math.min(store.workRelease(req.params.id).expires, authorize(req, req.params.id))
        return workSse(res, req.params.id, until)
      })
      api.post('/offline', restricted, async (req, res) => {
        authorize(req, req.params.id)
        const bytes = await store.createWorkOffline(req.params.id, hub.snapshot)
        return res.header('Content-Disposition', 'attachment; filename="space-workshop-work-offline.zip"').type('application/zip').send(bytes)
      })
    },
    { prefix: '/api/work-releases/:id' },
  )
  // Only the renewal endpoint receives the persistent registration cookie.
  const terminalCookie = { httpOnly:true, sameSite:'strict', secure:env.PUBLIC_ORIGIN?.startsWith('https:') ?? false }
  const terminalPath = id => '/api/terminals/' + id
  app.post('/api/terminals/:id/pair',restricted,async(req,res)=>{
    const code=req.body?.code
    if(typeof code!=='string'||code.length<20||code.length>128)fail(403,'配对码无效')
    const credential=random()
    const terminal=store.pairTerminal(req.params.id,hash(code),hash(credential))
    res.setCookie('registration',credential,{
      ...terminalCookie, path:terminalPath(terminal.id)+'/session', expires:new Date(terminal.expires),
    })
    return {ok:true}
  })
  app.post('/api/terminals/:id/session',async(req,res)=>{
    const { id } = req.params
    let terminal
    try {
      terminal = store.terminal(id)
    } catch (error) {
      if (error.publicCode && /^[a-f0-9-]{36}$/.test(id)) {
        res.clearCookie('registration',{path:terminalPath(id)+'/session'})
        res.clearCookie('terminal',{path:terminalPath(id)})
      }
      throw error
    }
    const credential = req.cookies.registration
    if (!credential || !terminal.credentialDigest ||
        !timingSafeEqual(Buffer.from(hash(credential)),Buffer.from(terminal.credentialDigest)))
      fail(401,'请完成终端配对')
    const serverTime = Date.now()
    const authorizedUntil = Math.min(terminal.authorizedUntil,terminal.expires)
    const until = Math.min(serverTime + terminalLeaseMs,authorizedUntil)
    let token = req.cookies.terminal
    const current = terminalSessions.get(hash(token || ''))
    if (current?.id === id && current.until > serverTime) {
      current.until = until
    } else {
      token = random()
      terminalSessions.set(hash(token),{id,until})
    }
    res.setCookie('terminal',token,{...terminalCookie,path:terminalPath(id),maxAge:Math.ceil((until-serverTime)/1000)})
    return { authorizedUntil, serverTime, sessionUntil:until }
  })
  await app.register(async api=>{
    api.addHook('onRequest',async req=>{ req.terminal=authorizeTerminal(req,req.params.id) })
    api.get('/manifest',async req=>store.entryManifest(req.terminal.release))
    api.get('/scene',async req=>store.workReleaseSceneView(req.terminal.release))
    api.get('/models/:asset',async(req,res)=>model(store.workReleaseAsset(req.terminal.release,req.params.asset),res))
    api.get('/stream',async(req,res)=>{
      const {id,release,authorizedUntil,expires,session}=req.terminal
      const streamId = 'terminal:' + id
      // A previous browser can still have an open socket when its replacement arrives.
      hub.close(streamId, 'replaced')
      return workSse(res,release,Math.min(expires,authorizedUntil),streamId,
        () => session.until > Date.now() && store.isTerminalActive(id))
    })
  },{prefix:'/api/terminals/:id'})
  for (const [folder, prefix] of [
    ['studio', ''],
    ['legacy-room', '/legacy-room'],
  ]) {
    const root = fileURLToPath(new URL('../' + folder + '/dist/', import.meta.url))
    if (!existsSync(root)) continue
    for (const file of readdirSync(root, { recursive: true })) {
      const type = {
        html: 'text/html; charset=utf-8',
        css: 'text/css',
        js: 'text/javascript',
        svg: 'image/svg+xml',
        wasm: 'application/wasm',
        md: 'text/plain; charset=utf-8',
      }[file.split('.').pop()]
      if (type)
        app.get(prefix + '/' + (file === 'index.html' ? '' : file), async (_req, res) => {
          if(file==='basis/ktx2-worker.js')res.header('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-eval' 'wasm-unsafe-eval'")
          return res.type(type).send(createReadStream(join(root, file)))
        })
    }
  }
  return app
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await createApp()
  console.log(
    await app.listen({
      host: process.env.LISTEN_HOST || '127.0.0.1',
      port: Number(process.env.PORT || 8080),
    }),
  )
}
