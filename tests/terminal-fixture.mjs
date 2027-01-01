import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'
import { newWork } from '../apps/studio/work-layout.ts'

export async function terminalFixture(t, { secondTitle = '私有机柜', ownerKey = randomUUID(), editorKey = randomUUID(), releaseDays = 1, dir: customDir, keepDirectory = false } = {}) {
  const dir = customDir ?? mkdtempSync(join(tmpdir(), 'managed-terminal-'))
  const upstream = await startTest()
  const key = ownerKey
  const editor = editorKey
  const settings = {
    OWNER_KEY:key, EDITORS:JSON.stringify([{ id:'designer', key:editor }]), STORAGE:dir,
    TEST_ENDPOINT:upstream.url+'/devices', POLL_MS:'2000', TERMINAL_SESSION_MS:'6000',
  }
  let app = await createApp(settings)
  const streams = new Set()
  function trackStreams() {
    app.addHook('onRequest', async (req,res) => {
      if (!req.url.endsWith('/stream')) return
      streams.add(res.raw)
      res.raw.once('close', () => streams.delete(res.raw))
    })
  }
  trackStreams()
  let base = await app.listen({host:'127.0.0.1',port:0})
  async function restart() {
    await app.close()
    app = await createApp(settings)
    trackStreams()
    base = await app.listen({host:'127.0.0.1',port:0})
    return base
  }
  t.after(async () => {
    await app.close()
    upstream.server.closeAllConnections()
    await new Promise(resolve => upstream.server.close(resolve))
    if (!keepDirectory) rmSync(dir,{recursive:true,force:true})
  })
  async function request(method, path, cookie = '', body, status = 200, headers = {}) {
    const response = await fetch(base+'/api/'+path, {
      method, headers:{'X-Studio':'1',cookie,...headers,...(body && {'Content-Type':'application/json'})},
      body:JSON.stringify(body),
    })
    assert.equal(response.status,status,method+' '+path)
    return {
      body:await response.json(),
      cookie:response.headers.get('set-cookie')?.split(';')[0],
      headers:response.headers,
    }
  }
  let owner = (await request('POST','login','',{key})).cookie
  async function login() {
    owner = (await request('POST','login','',{key})).cookie
    return owner
  }
  const manage = async (method,path,body,status,headers) =>
    (await request(method,'manage/'+path,owner,body,status,headers)).body
  const scene = await manage('POST','templates/room-space',{})
  const workspace = await manage('GET','workspace?scene='+scene.sceneId)
  scene.bindings = scene.nodes.slice(4,6).map((node,i) => {
    node.bindingId = randomUUID()
    node.position = [i*2,0,0]
    return {
      id:node.bindingId, deviceInstanceId:randomUUID(), externalDeviceId:i?'B':'A', sourceVersion:workspace.source,
      itemsPath:'/items', deviceIdPath:'/id', sourceTimestampPath:'/time', fieldPath:'/metrics/temperature',
      title:i?secondTitle:'机柜 A · 本机测试源', label:'进风温度', unit:'°C', valueType:'number',
      precision:1, maxAgeSeconds:300, threshold:26,
      fields:[{label:'私有字段',fieldPath:'/metrics/flowRate',unit:'m³/h',valueType:'number',precision:1}],
    }
  })
  const saved = await manage('PUT','draft',scene,200,{'If-Match':'"0"'})
  await manage('POST','publish',{scene:scene.sceneId,revision:saved.revision,days:releaseDays})
  async function publish(index, days = releaseDays) {
    const work = await manage('POST','works',{document:newWork(scene.sceneId)})
    const ref = scene.bindings[index].deviceInstanceId
    const audience = { scenes:{[scene.sceneId]:'room'}, devices:{[ref]:'rack'}, fields:{[ref]:['value']} }
    return manage('POST','works/'+work.id+'/releases',{revision:0,days,audience})
  }
  const release = await publish(0)
  function issue(authorizedUntil = Date.now()+120000, id = release.id, status = 200) {
    return manage('POST','terminals',{release:id,label:'大厅东屏',authorizedUntil},status)
  }
  return { dir, upstream, streams, base, request, manage, release, issue, publish, scene, editor, key, restart, login }
}
