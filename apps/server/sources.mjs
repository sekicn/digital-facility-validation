import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { get as http } from 'node:http'
import { get as https } from 'node:https'

const blocked = new BlockList()
for (const [ip,bits] of [
 ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
 ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],
 ['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3],
]) blocked.addSubnet(ip,bits)
const blocked6=new BlockList()
for(const [ip,bits] of [['::1',128],['fc00::',7]])blocked6.addSubnet(ip,bits,'ipv6')
function metadataDenied(address){
 const ip=address.toLowerCase()
 return ip.startsWith('169.254.')||ip==='100.100.100.200'||ip==='168.63.129.16'||
  ip==='::'||ip.startsWith('fe80:')||ip.startsWith('ff')||ip.startsWith('::ffff:')
}
function restricted(address){
 return isIP(address)===6?blocked6.check(address,'ipv6'):blocked.check(address)
}

function parse(endpoint,mode,schemes=['http:','https:']){
 if(typeof endpoint!=='string'||endpoint.length>300||!['collection','device'].includes(mode))throw Error('数据源目标无效')
 const markers=endpoint.match(/\{deviceId\}/g)?.length??0
 if(markers!==(mode==='device'?1:0))throw Error('单设备路径必须有一个设备键占位符')
 const url=new URL(endpoint.replace('{deviceId}','studio-device-placeholder'))
 if(!schemes.includes(url.protocol))throw Error('数据源协议或目标无效')
 if(url.username||url.password)throw Error('禁止 URL userinfo 凭据')
 if(url.search||url.hash||!/^\/[a-zA-Z0-9_.\/-]+$/.test(url.pathname)||url.pathname.includes('//')||
     url.href.replace('studio-device-placeholder','{deviceId}')!==endpoint)throw Error('使用规范地址和固定资源路径')
 if(mode==='device'&&!endpoint.split('/').slice(3).includes('{deviceId}'))throw Error('设备键必须单独占用一个路径段')
 return url
}

export function sourcePolicy(raw='[]'){
 const rules=JSON.parse(raw)
 if(!Array.isArray(rules)||rules.length>32)throw Error('REST_ALLOWLIST 配置无效')
 const approved=new Map()
 for(const {endpoint,mode,protocol='rest',username,addresses=[]} of rules){
  if(!['rest','mqtt','sse','ws'].includes(protocol))throw Error('数据源协议无效')
  if(['sse','ws'].includes(protocol)&&mode!=='collection')throw Error('SSE/WS 仅支持集合模式')
  const schemes={rest:['http:','https:'],mqtt:['mqtt:','mqtts:'],sse:['http:','https:'],ws:['ws:','wss:']}[protocol]
  parse(endpoint,mode,schemes)
  if(username!==undefined&&(protocol!=='mqtt'||typeof username!=='string'||!username.trim()||username.length>80||/[\x00-\x20]/.test(username)))throw Error('MQTT 只读用户名无效')
  if(!Array.isArray(addresses)||addresses.length>16||addresses.some(ip=>!isIP(ip)||metadataDenied(ip)))throw Error('私网白名单只允许明确的 IPv4/IPv6，禁止元数据地址')
  approved.set(endpoint,{mode,protocol,username,addresses})
 }
 return function approve(endpoint,mode,protocol='rest'){
  const rule=approved.get(endpoint)
  if(rule?.mode!==mode||rule.protocol!==protocol){
   console.warn('policy: denied data source target')
   return null
  }
  return rule
 }
}

export async function destination(config,deviceId){
 const {endpoint,mode,addresses}=config
 const url=parse(endpoint,mode)
 if(mode==='device'){
  if(typeof deviceId!=='string'||!deviceId.trim()||deviceId.length>80||deviceId==='.'||deviceId==='..'||/[\\/%\x00-\x1f]/.test(deviceId))throw Error('设备键不能进入资源路径')
  url.pathname=url.pathname.replace('studio-device-placeholder',encodeURIComponent(deviceId))
 }
 let ips
 try{
  const hostname=url.hostname.startsWith('[')?url.hostname.slice(1,-1):url.hostname
  const family=isIP(hostname)
  ips=family?[{address:hostname,family}]:await lookup(hostname,{all:true})
 }catch{
  throw Object.assign(Error('目标无法解析'),{policyKind:'dns'})
 }
 if(!ips.length||ips.some(({address})=>metadataDenied(address)||(restricted(address)&&!addresses.includes(address))||(addresses.length&&!addresses.includes(address))))
  throw Object.assign(Error('目的地址未批准'),{policyKind:'address'})
 const {address:ip,family}=ips[0]
 return {
  url,ip,
  get:url.protocol==='https:'?https:http,
  lookup(_host,options,callback){
   if(options.all)callback(null,[{address:ip,family}])
   else callback(null,ip,family)
  },
 }
}

export async function streamDestination(config){
 const protocol=config.protocol
 if(!['mqtt','sse','ws'].includes(protocol))throw Object.assign(Error('流式数据源协议无效'),{policyKind:'target'})
 const original=new URL(config.endpoint)
 const httpProtocol={mqtt:original.protocol==='mqtts:'?'https:':'http:',sse:original.protocol,ws:original.protocol==='wss:'?'https:':'http:'}[protocol]
 const target=await destination({...config,endpoint:config.endpoint.replace(original.protocol,httpProtocol)},config.mode==='device'?'+':undefined)
 return {...target,topic:decodeURIComponent(target.url.pathname.slice(1)),originalUrl:new URL(config.endpoint)}
}

export function secretBox(encoded){
 if(!encoded)return null
 const key=Buffer.from(encoded,'base64')
 if(key.length!==32)throw Error('SOURCE_MASTER_KEY 必须为 Base64 编码的 32 字节')
 return {
  seal(id,value){
   const iv=randomBytes(12)
   const cipher=createCipheriv('aes-256-gcm',key,iv)
   cipher.setAAD(Buffer.from(id))
   return Buffer.concat([iv,Buffer.from(cipher.update(value,'utf8')),cipher.final(),cipher.getAuthTag()]).toString('base64')
  },
  open(id,encoded){
   const data=Buffer.from(encoded,'base64')
   const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12))
   decipher.setAAD(Buffer.from(id))
   decipher.setAuthTag(data.subarray(-16))
   return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8')
  },
 }
}
