import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { parseProjectDocument, selectReleasePages } from '../packages/project-contract/index.ts'
import { floorFixture } from './work-multiscene-fixture.mjs'

test('G4-1 explicit opt-in, stable device, scene and bookmark validation, creation switch', async t => {
  let settings
  const { work,a,b,c,sensor,data,request } = await floorFixture(t,(_,env)=>{ settings=env })
  assert.throws(()=>parseProjectDocument({...work,multiScene:undefined}),/同一个/)
  const [location] = work.multiScene.locations
  for (const locations of [
    [location,location], [{...location,sceneRef:'unknown'}], [{...location,nodeRef:undefined}],
    [{...location,deviceRef:sensor}], [{...location,bookmarkId:b.cameraBookmarks[0].id}],
    [{...location,nodeRef:b.nodes[0].id}], [{...location,deviceRef:randomUUID()}],
  ]) {
    const res = await request('POST','works',{document:{...work,multiScene:{locations}}})
    assert.equal(res.statusCode,400)
  }
  const bad = structuredClone(work)
  delete bad.page.widgets[1].input
  bad.page.widgets[1].deviceRef = c.bindings[0].deviceInstanceId
  assert.equal((await request('POST','works',{document:bad})).statusCode,400)
  const saved = await data('POST','works',{document:work})
  const path = 'works/'+saved.id
  assert.equal((await data('POST',path+'/previews',{revision:0})).document.multiScene.locations.length,3)
  settings.WORK_MULTISCENE='0'
  assert.equal((await data('GET','workspace?scene='+a.sceneId)).multiscene,false)
  assert.equal((await request('POST','works',{document:work})).statusCode,400)
  assert.equal((await request('POST',path+'/copies',{revision:0})).statusCode,400)
  assert.deepEqual((await data('GET',path)).document,work)
  assert.equal((await data('PUT',path,{revision:0,document:work})).document.revision,1)
})

test('G4-1 freezes only selected scenes, protects every reader resource and rejects incompatible exports', async t => {
  const {work,a,b,c,key,data,request,snapshot,releaseBody,base,headers} = await floorFixture(t)
  const { id } = await data('POST','works',{document:work})
  const path = 'works/'+id
  const body = releaseBody()
  const selected = selectReleasePages(work,body.entryPageId,body.pageIds)
  assert.equal(selected.multiScene.locations.length,2)
  for (const extra of [
    {offline:true}, {scenes:{...body.audience.scenes,[c.sceneId]:'hidden'}},
    {devices:{...body.audience.devices,[key(c)]:'hidden'},fields:{...body.audience.fields,[key(c)]:['value']}},
    {scenes:{[a.sceneId]:'only-a'}},
  ]) assert.equal((await request('POST',path+'/releases',{...body,audience:{...body.audience,...extra}})).statusCode,400)
  const r1 = await data('POST',path+'/releases',body)
  const frozen = await snapshot(r1)
  const [manifest,view] = frozen
  assert.equal(view.scenes.length,2)
  assert.equal(view.cards['rack-a'].displayAlias,view.cards['rack-b'].displayAlias)
  assert.equal(view.cards.duct.title,'风道温度')
  assert.equal(view.scenes.flatMap(s=>s.nodes).length,2)
  assert.equal(manifest.multiScene.locations[1].nodeRef,view.scenes[1].nodes[0].id)
  assert.deepEqual(manifest.multiScene.locations[1].camera.eye,b.cameraBookmarks[0].eye)
  for (const item of [a.sceneId,key(a),b.sceneId,key(b),c.sceneId,key(c),c.nodes[0].assetVersionId,'内部','private'])
    assert.ok(!JSON.stringify(frozen).includes(item))
  const prefix = base+'/api/work-releases/'+r1.id+'/'
  const login = await fetch(prefix+'session',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({token:r1.token})})
  const auth = {...headers,cookie:login.headers.get('set-cookie').split(';')[0]}
  for (const resource of ['scene?scene=hidden','scene?scene='+c.sceneId,'manifest?page=private','models/'+c.nodes[0].assetVersionId])
    assert.ok([403,404].includes((await fetch(prefix+resource,{headers:auth})).status))
  const floor = await (await fetch(prefix+'scene?scene=floor-b',{headers:auth})).json()
  assert.deepEqual(Object.keys(floor.cards),['rack-b'])
  assert.equal(floor.scenes.length,1)
  const offline = await fetch(prefix+'offline',{method:'POST',headers:auth})
  assert.equal(offline.status,403)
  assert.match(await offline.text(),/多场景/)
  assert.match((await request('GET',path+'/site-template')).body,/多场景/)
  assert.match((await request('POST','terminals',{release:r1.id,label:'屏幕',authorizedUntil:Date.now()+60000})).body,/多场景/)
  const limited = await data('POST',path+'/releases',releaseBody(false))
  assert.doesNotMatch(JSON.stringify(await snapshot(limited)),/floor-b|rack-b|二层|内部/)
  b.nodes[0].position[0]=5
  await data('PUT','draft',b,{'If-Match':'"0"'})
  assert.deepEqual(await snapshot(r1),frozen)
  const next = await data('POST',path+'/releases',body)
  assert.equal((await snapshot(next))[1].scenes[1].nodes[0].position[0],5)
})

test('G4-1 one stable device repeated across floors follows its explicit preferred node', async t => {
  const {work,a,b,key,data,snapshot,releaseBody} = await floorFixture(t)
  const payload = releaseBody()
  delete payload.audience.devices[key(b)]
  delete payload.audience.fields[key(b)]
  b.bindings[0]={...a.bindings[0],id:b.bindings[0].id}
  await data('PUT','draft',b,{'If-Match':'"0"'})
  const second = work.multiScene.locations[1]
  work.multiScene.locations=[{...second,deviceRef:key(a)}]
  const {id} = await data('POST','works',{document:work})
  const release = await data('POST','works/'+id+'/releases',payload)
  const [project,view] = await snapshot(release)
  const [first,last] = view.scenes.map(s=>s.nodes[0])
  assert.equal(first.deviceRef,last.deviceRef)
  assert.notEqual(first.id,last.id)
  assert.equal(project.multiScene.locations[0].nodeRef,last.id)
  const restricted = await data('POST','works/'+id+'/releases',releaseBody(false))
  assert.deepEqual(restricted.document.multiScene.locations,[])
})
