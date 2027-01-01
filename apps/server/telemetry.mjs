import {destination} from './sources.mjs'
import {createStreamAdapter} from './streaming.mjs'
import { unavailable } from '../../packages/data-contract/index.ts'

// Phase 1 only supports an explicitly registered numeric test endpoint.
// No DNS, URL joins, request headers or redirect handling from the browser.
export function approved(url) {
  if (!url) return null
  if (
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/devices$/.test(url) ||
    +url.split(':')[2].split('/')[0] > 65535
  ) {
    console.warn('policy: denied endpoint')
    throw Error('测试来源未批准')
  }
  return url
}
export function pointer(root, path) {
  if (!path) return root
  for (const part of path.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (!root || typeof root !== 'object' || !Object.hasOwn(root, key)) return
    root = root[key]
  }
  return root
}

export function mapRecord(sample,b,source,now=Date.now()){
 const reading=mapField(sample,b,source,now)
 if(b?.fields?.length)reading.fields=b.fields.map(field=>mapField(sample,{...b,...field,rules:[],threshold:Infinity},source,now))
 return reading
}
function mapField(sample, b, source, now) {
  if (!b) return unavailable('unmapped')
  if (!source || source !== b.sourceVersion) return unavailable('unauthorized', '来源未批准')
  if (!sample) return unavailable('loading')
  const { quality, reason, receivedAt, sequence } = sample
  const base = { receivedAt, sourceSequence: sequence }
  const bad = (q, r) => ({ ...unavailable(q, r), ...base })
  if (quality !== 'live') return bad(quality, reason)
  const rows = sample.single?[sample.json]:pointer(sample.json,b.itemsPath)
  if (!Array.isArray(rows)) return bad('no_data', '集合不存在')
  const matches = rows.filter((row) => {
    if(sample.single&&!b.deviceIdPath)return true
    const id = pointer(row, b.deviceIdPath)
    return ['number', 'string'].includes(typeof id) && String(id) === b.externalDeviceId
  })
  if (matches.length !== 1) return bad('no_data', matches.length ? '设备键重复' : '设备不存在')
  const value = pointer(matches[0], b.fieldPath)
  if (value == null) return bad('no_data', '缺少字段')
  if (
    typeof value !== b.valueType ||
    (typeof value === 'string' && value.length > 200) ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    return bad('error', '字段类型不符')
  const observedAt = b.sourceTimestampPath ? pointer(matches[0], b.sourceTimestampPath) : null
  if (
    b.sourceTimestampPath &&
    (typeof observedAt !== 'string' ||
      observedAt.length > 40 ||
      !Number.isFinite(Date.parse(observedAt)))
  )
    return bad('error', '时间应为 ISO 8601')
  const age = now - Date.parse(observedAt ?? receivedAt)
  if (age > b.maxAgeSeconds * 1000 || age < -5000)
    return { ...bad('stale', '数据时间无效或过期'), observedAt }
  const match = matchRule(value,b)
  return {
    ...base,
    quality: 'live',
    validUntil: Date.parse(observedAt ?? receivedAt) + b.maxAgeSeconds * 1000,
    reason: '',
    observedAt,
    value,
    status: match?.status ?? 'normal',
    ...(match && { comparison: { op: match.op, operand: match.operand } }),
  }
}
function matchRule(value,b){
 if(!b.rules?.length){
  if(typeof value==='number'&&Number.isFinite(b.threshold)&&value>=b.threshold)
   return {op:'gte',operand:b.threshold,status:'critical'}
  return
 }
 for(const rule of b.rules){
  const {op,operand}=rule
  if(op==='eq'&&value===operand)return rule
  if(typeof value!=='number'||typeof operand!=='number')continue
  if((op==='gt'&&value>operand)||(op==='gte'&&value>=operand)||(op==='lt'&&value<operand)||(op==='lte'&&value<=operand))return rule
 }
}
function checkDepth(value, depth = 0) {
  if (depth > 24) throw Error()
  if (value && typeof value === 'object')
    for (const child of Object.values(value)) checkDepth(child, depth + 1)
}
export async function fetchCollection(url,key,config,deviceId,query){
 const started=Date.now()
 if(!config)config={endpoint:approved(url),mode:'collection',addresses:['127.0.0.1']}
 let target
 let dnsTimer
 try{
  target=await Promise.race([destination(config,deviceId),new Promise((_,reject)=>{dnsTimer=setTimeout(reject,2500)})])
 }catch(error){
  console.warn('policy: denied REST address')
  config.onPolicyDeny?.(error.policyKind??'dns')
  return {quality:'error',reason:'目标未批准或无法解析',durationMs:Date.now()-started}
 }finally{clearTimeout(dnsTimer)}
  if(query)target.url.search=new URLSearchParams(query).toString()
  return new Promise((resolve) => {
    const finish = (quality, reason, extra = {}) => {
      clearTimeout(timer)
      resolve({quality,reason,durationMs:Date.now()-started,...extra})
    }
    const req=target.get(
      target.url,
      {agent:false,lookup:target.lookup,headers:key?{Authorization:'Bearer '+key}:{}},

      async (res) => {
        const code = res.statusCode
        if (res.socket.remoteAddress !== target.ip || (code >= 300 && code < 400)) {
          console.warn('policy: denied redirect or address')
          config.onPolicyDeny?.(code>=300&&code<400?'redirect':'address')
          res.destroy()
          return finish('error', '目标未批准',{httpStatus:code})
        }
        if (code !== 200) {
          const retry = res.headers['retry-after']
          const wait = Number.isFinite(Number(retry))
            ? Number(retry) * 1000
            : Date.parse(retry) - Date.now()
          res.destroy()
          return finish(
            [401, 403].includes(code) ? 'unauthorized' : code === 429 || code >= 500 ? 'stale' : 'error',
            'HTTP ' + code,
            {wait,httpStatus:code},
          )
        }
        if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] ?? '')) {
          res.destroy()
          return finish('error', '非 JSON 响应',{httpStatus:code})
        }
        try {
          const chunks = []
          let size = 0
          for await (const chunk of res) {
            size += chunk.length
            if(size>1048576){res.destroy();return finish('error','响应超过 1 MiB',{httpStatus:code})}
            chunks.push(chunk)
          }
          const raw = Buffer.concat(chunks).toString('utf8')
          const json = JSON.parse(raw)
          checkDepth(json)
          if (key && JSON.stringify(json).includes(key)) return finish('error', '响应含受保护信息',{httpStatus:code})
          finish('live', '', {json,single:config.mode==='device',httpStatus:code,redactions:key?[key]:[]})
        } catch {
          finish('error', 'JSON 无效',{httpStatus:code})
        }
      },
    )
    const timer = setTimeout(() => {
      finish('stale', '请求超时')
      req.destroy()
    }, Math.max(1,5000-(Date.now()-started)))
    req.on('error', () => finish('offline', '无法连接'))
  })
}

// Shared by all releases and editor connection tests for the single approved source.
export function createHub({url,key,period=10000,source,fetchSample,resolveReading,onOpen,onClose}) {
  if (!Number.isInteger(period) || period < 2000 || period > 60000) throw Error('周期应为 2000–60000 ms')
  const clients = new Set()
  let subscribers=0
  let sequence = 0,
    sample,
    pending,
    timer,
    due = 0,
    failures = 0,
    lastSuccess = null
  function schedule() {
    clearTimeout(timer)
    if ((clients.size||subscribers)&&url) timer = setTimeout(poll, Math.max(0, due - Date.now()))
  }
  async function poll() {
    if (!url) return
    if (pending) return pending
    if (Date.now() < due) {
      schedule()
      return sample
    }
    const request = (fetchSample?fetchSample():fetchCollection(url,key)).then((data) => {
      // A credential change detached this request. Its callers need the replacement sample too.
      if (pending !== request) return poll()
      const now = Date.now()
      failures = data.quality === 'live' ? 0 : failures + 1
      if (!failures) lastSuccess = new Date(now).toISOString()
      const backoff = failures
        ? Math.min(60000, period * 2 ** Math.min(failures, 5)) + Math.random() * 500
        : period
      const delay = Math.max(
        backoff,
        data.quality === 'unauthorized' ? 30000 : 0,
        Math.min(data.wait || 0, 86400000),
      )
      due = now + delay
      sample = { ...data, receivedAt: lastSuccess, sequence: ++sequence }
      pending = null
      schedule()
      return sample
    })
    pending = request
    return request
  }
  function invalidate() {
    const refresh = pending || subscribers || clients.size
    clearTimeout(timer)
    pending = null
    sample = undefined
    due = failures = 0
    lastSuccess = null
    if (refresh) void poll()
  }
  function open(res, release, scene, until, isActive) {
    const bindings = new Map(scene.bindings.map((b) => [b.id, b]))
    const parents=new Map(scene.nodes.map(n=>[n.id,n]))
    const previous = {},
      observed = new Map()
    let id = 0,
      last = Date.now()
    const client = { release, close }
    const disconnect=onOpen?.(scene)
    function close(reason) {
      if (!clients.delete(client)) return
      clearInterval(tick)
      disconnect?.()
      if (!clients.size) clearTimeout(timer)
      if (res.destroyed || res.writableEnded) return
      if (reason === 'work-revoked') {
        res.end('event: work-revoked\ndata: {}\n\n')
      } else if (reason === 'revoked' || reason === 'replaced') {
        res.end('event: terminal-' + reason + '\ndata: {}\n\n')
      } else res.end()
    }
    function push() {
      if (until <= Date.now() || res.writableLength > 131072) return close()
      try {
        if (isActive && !isActive(release)) return close()
      } catch {
        return close()
      }
      const changes = {}
      // Never share authorization across connections or ticks, including denials.
      const sources = new Map()
      for (const n of scene.nodes) {
        const b=bindings.get(n.bindingId??(n.inherit?parents.get(n.parentId)?.bindingId:null))
        let reading=resolveReading?resolveReading(b,sources):mapRecord(sample,b,source)
        if (reading.observedAt) {
          const stamp = Date.parse(reading.observedAt)
          if (stamp < observed.get(n.id)) reading = unavailable('stale', '时间戳乱序')
          else if (reading.quality === 'live') observed.set(n.id, stamp)
        }
        const encoded = JSON.stringify(reading)
        if (previous[n.id] !== encoded) changes[n.id] = reading
        previous[n.id] = encoded
      }
      if (!id || Object.keys(changes).length) {
        const type = id ? 'delta' : 'snapshot'
        res.write('id: ' + ++id + '\nevent: ' + type + '\ndata: ' + JSON.stringify(changes) + '\n\n')
        last = Date.now()
      } else if (Date.now() - last >= 15000) {
        res.write(': heartbeat\n\n')
        last = Date.now()
      }
    }
    const tick = setInterval(push, 250)
    clients.add(client)
    res.once('close', close)
    push()
    if (scene.bindings.length) poll()
  }
  return {
    poll,
    invalidate,
    reading:()=>sample,
    attach(){
     subscribers++
     void poll()
     return ()=>{
      subscribers--
      if(!subscribers&&!clients.size)clearTimeout(timer)
     }
    },
    open,
    close(id, reason) {
      for (const c of clients) if (!id || id === c.release) c.close(reason)
    },
  }
}

function diagnosticSample(sample,b){
 if(sample?.quality!=='live'||!sample?.json)return {text:'',truncated:false}
 const rows=sample.single?[sample.json]:pointer(sample.json,b.itemsPath)
 if(!Array.isArray(rows))return {text:'',truncated:false}
 const matches=rows.filter(row=>{
  if(sample.single&&!b.deviceIdPath)return true
  return String(pointer(row,b.deviceIdPath))===b.externalDeviceId
 })
 if(matches.length!==1)return {text:'',truncated:false}
 const mapped={}
 for(const path of new Set([b.deviceIdPath,b.sourceTimestampPath,b.fieldPath,...(b.fields??[]).map(field=>field.fieldPath)])){
  if(!path)continue
  const value=pointer(matches[0],path)
  if(['string','number','boolean'].includes(typeof value)&&(typeof value!=='number'||Number.isFinite(value)))mapped[path]=value
 }
 let text=JSON.stringify(mapped)
 for(const secret of sample.redactions??[])if(secret)text=text.replaceAll(secret,'[redacted]')
 const bytes=Buffer.from(text)
 if(bytes.length<=4096)return {text,truncated:false}
 const decoder=new TextDecoder('utf-8',{fatal:true})
 for(let size=4096;size>4092;size--){
  try{return {text:decoder.decode(bytes.subarray(0,size)),truncated:true}}catch{}
 }
 return {text:'',truncated:true}
}

export function createScheduler({store,testUrl,testKey,testPeriod,policy,box,audit=()=>{}}){
 const tasks=new Map()
 const waiters=[]
 const busySources=new Set()
 let active=0, closed=false
 function processQueue(){
  if(closed){
   while(waiters.length)waiters.shift().done({quality:'offline',reason:'服务关闭'})
   return
  }
  for(let i=0;i<waiters.length&&active<4;){
   const waiter=waiters[i]
   if(busySources.has(waiter.source)){i++;continue}
   waiters.splice(i,1)
   busySources.add(waiter.source)
   active++
   Promise.resolve().then(waiter.fn).catch(()=>({quality:'error',reason:'请求失败'})).then(value=>{
    active--
    busySources.delete(waiter.source)
    waiter.done(value)
    processQueue()
   })
  }
 }
 const bounded=(fn,source)=>waiters.length>=150?Promise.resolve({quality:'offline',reason:'调度队列满'}):new Promise(done=>{waiters.push({fn,done,source});processQueue()})
 function config(id){
  const row=store.sourceConfig(id)
  if(!row)return
  const test=row.id===store.source
  const protocol=row.protocol??'rest'
  const rule=test?{addresses:['127.0.0.1'],protocol:'rest'}:policy(row.endpoint,row.mode,protocol)
  if(!rule){
   if(!test)audit('ssrf.target','denied','source:'+id)
   return
  }
  return {...row,...rule,protocol,test,period:test?testPeriod:row.period,
   onPolicyDeny(kind){audit('ssrf.'+kind,'denied','source:'+id)}}
 }
 function authorizedSource(id, sources){
  if(!id)return
  if(sources?.has(id))return sources.get(id)
  const c=config(id)
  let allowed=c && (!c.requires_secret || !!c.secret)
  if(allowed && c.secret){
   try{box.open(c.id,c.secret)}catch{allowed=false}
  }
  const approved=allowed?c:undefined
  sources?.set(id,approved)
  return approved
 }
 function canRead(b){
  return !!authorizedSource(b?.sourceVersion)
 }
 function task(b,c){
  if(!c)return
  const streaming=c.protocol!=='rest'
  const id=c.id+(!streaming&&c.mode==='device'?':'+b.externalDeviceId:'')
  let record=tasks.get(id)
  if(record)return record
  if(tasks.size>=512){
   const before=Date.now()-60000
   for(const [key,t] of tasks)if(!t.users&&t.used<before){
    t.adapter?.close()
    tasks.delete(key)
   }
   if(tasks.size>=512)return
  }
  if(streaming){
   let key
   try{key=c.secret?box.open(c.id,c.secret):undefined}
   catch{return}
   const adapter=createStreamAdapter(c,key)
   record={key:id,sourceId:c.id,adapter,users:0,used:Date.now(),attach(){record.adapter.start();return()=>{}}}
  }else{
   const hub=createHub({url:c.endpoint,period:c.period,source:c.id,fetchSample:()=>bounded(()=>{
    if(closed)return {quality:'offline',reason:'服务关闭'}
    const live=config(c.id)
    if(!live||live.requires_secret&&!live.secret)return {quality:'unauthorized',reason:'待配置凭证'}
    let key
    try{key=live.test?testKey:live.secret?box.open(live.id,live.secret):undefined}
    catch{return {quality:'unauthorized',reason:'凭证不可用'}}
    return fetchCollection(live.endpoint,key,live,b.externalDeviceId)
   },c.id)})
   record={key:id,sourceId:c.id,hub,users:0,used:Date.now(),attach:()=>hub.attach()}
  }
  tasks.set(id,record)
  return record
 }
 function release(record){
  record.users--
  record.used=Date.now()
  if(record.adapter&&!record.users){
   record.adapter.close()
   tasks.delete(record.key)
  }
 }
 function resolveReading(binding,sources){
  if(!binding)return unavailable('unmapped')
  if(!binding.sourceVersion)return unavailable('unmapped','待配置凭证')
  const source=authorizedSource(binding.sourceVersion,sources)
  if(!source)return unavailable('unauthorized','来源未批准或待配置凭证')
  const record=task(binding,source)
  const sample=record?.adapter?record.adapter.current(binding.externalDeviceId):record?.hub.reading()
  return mapRecord(sample,binding,binding.sourceVersion)
 }
 const streams=createHub({
  resolveReading,
  onOpen(scene){
   const retained=new Map()
   const sources=new Map()
   for(const b of scene.bindings){
    const record=task(b,authorizedSource(b.sourceVersion,sources))
    if(!record||retained.has(record))continue
    record.users++
    retained.set(record,record.attach())
   }
   return ()=>{
    for(const [record,detach] of retained){
     detach()
     release(record)
    }
   }
  },
 })
 return {
  open:streams.open,canRead,
  close(id, reason){
   streams.close(id, reason)
   if(!id){
    closed=true
    for(const record of tasks.values())record.adapter?.close()
    tasks.clear()
    processQueue()
   }
  },
  async snapshot(scene){
   const pending=new Map(),retained=new Set()
   try{
    for(const b of scene.bindings){
     const record=task(b,authorizedSource(b.sourceVersion))
     if(!record)continue
     if(!retained.has(record)){
      record.users++
      retained.add(record)
     }
     const key=record.key+':'+b.externalDeviceId
     if(pending.has(key))continue
     if(record.adapter){
      record.adapter.start()
      pending.set(key,record.adapter.waitFor(b.externalDeviceId))
     }else pending.set(key,record.hub.poll())
    }
    await Promise.all(pending.values())
    const bindings=new Map(scene.bindings.map(b=>[b.id,b])),parents=new Map(scene.nodes.map(n=>[n.id,n])),readings={}
    const sources=new Map()
    for(const n of scene.nodes){
     const b=bindings.get(n.bindingId??(n.inherit?parents.get(n.parentId)?.bindingId:null))
     readings[n.id]=resolveReading(b,sources)
    }
    return readings
   }finally{
    for(const record of retained)release(record)
   }
  },
  readSource(id){
   const c=authorizedSource(id)
   if(!c)return {quality:'unavailable',reason:'来源未批准或待配置凭证'}
   let key
   try{key=c.test?testKey:c.secret?box.open(c.id,c.secret):undefined}
   catch{return {quality:'unauthorized',reason:'凭证不可用'}}
   return {config:c,fetch:()=>bounded(()=>fetchCollection(c.endpoint,key,c),c.id)}
  },
  readHistory(id){
   const c=authorizedSource(id)
   if(!c)return {quality:'unavailable',reason:'来源未批准或待配置凭证'}
   if(c.protocol!=='rest'||!c.history_endpoint)return {quality:'unavailable',reason:'未配置可信历史来源'}
   const rule=c.test?{addresses:['127.0.0.1'],protocol:'rest'}:policy(c.history_endpoint,'collection','rest')
   if(!rule){
    audit('ssrf.target','denied','source:'+id)
    return {quality:'unavailable',reason:'历史来源未批准'}
   }
   let key
   try{key=c.test?testKey:c.secret?box.open(c.id,c.secret):undefined}
   catch{return {quality:'unavailable',reason:'历史来源凭证不可用'}}
   const historyConfig={...c,...rule,endpoint:c.history_endpoint,mode:'collection',protocol:'rest'}
   return {config:historyConfig,fetch:query=>bounded(()=>fetchCollection(c.history_endpoint,key,historyConfig,undefined,query),c.id)}
  },
  reset(id){
   for(const record of tasks.values())if(record.sourceId===id){
    if(record.hub){
     record.hub.invalidate()
     continue
    }
    record.adapter.close()
    const c=config(id)
    if(!c||c.protocol==='rest')continue
    let key
    try{key=c.secret?box.open(c.id,c.secret):undefined}catch{continue}
    record.adapter=createStreamAdapter(c,key)
    if(record.users)record.adapter.start()
   }
  },
  async test(b,actor='owner',ip=''){
   const source=authorizedSource(b.sourceVersion)
   if(!source){
    audit('source.test','error','device:'+b.deviceInstanceId,actor,ip)
    return {...unavailable('unauthorized','来源未批准或待配置凭证'),diagnostics:{}}
   }
   const t=task(b,source)
   if(!t){
    audit('source.test','error','device:'+b.deviceInstanceId,actor,ip)
    return {...unavailable('offline','调度容量已满'),diagnostics:{}}
   }
   t.users++
   let sample
   try{
    t.adapter?.start()
    sample=await (t.adapter?t.adapter.waitFor(b.externalDeviceId):t.hub.poll())
   }finally{
    release(t)
   }
   const reading=mapRecord(sample,b,b.sourceVersion)
   const diagnostic=diagnosticSample(sample,b)
   audit('source.test',reading.quality==='live'?'success':'error','device:'+b.deviceInstanceId,actor,ip)
   return {...reading,diagnostics:{httpStatus:sample?.httpStatus,durationMs:sample?.durationMs,sample:diagnostic.text,truncated:diagnostic.truncated}}
  },
 }
}
