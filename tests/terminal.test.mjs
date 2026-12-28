import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { terminalFixture } from './terminal-fixture.mjs'

test('B07 owner-only registration, single-use codes, bounded extension and permanent revocation', async t => {
  const {dir,request,manage,issue,editor,release} = await terminalFixture(t)
  const designer = (await request('POST','login','',{key:editor})).cookie
  await request('GET','manage/terminals',designer,undefined,403)
  await request('POST','manage/terminals',designer,{},403)
  await issue(Date.now()-1000, release.id, 400)
  await issue(Date.now()+2*86400000, release.id, 400)
  await issue(Date.now()+60000, randomUUID(), 404)
  const expired = await issue()
  const db = new DatabaseSync(join(dir,'workspace.sqlite'))
  t.after(() => db.close())
  db.prepare('UPDATE managed_terminals SET pair_expires=0 WHERE id=?').run(expired.id)
  await request('POST','terminals/'+expired.id+'/pair','',{code:expired.code},403)
  const {id,code,authorizedUntil} = await issue()
  const path = 'terminals/'+id
  await request('POST',path+'/session','',undefined,401)
  await request('POST',path+'/pair','',{code:randomUUID()},403)
  const paired = await request('POST',path+'/pair','',{code})
  assert.deepEqual(paired.body,{ok:true})
  assert.match(paired.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/i)
  assert.ok(paired.headers.get('set-cookie').includes('Path=/api/'+path+'/session;'))
  await request('POST',path+'/pair','',{code},403)
  const row = db.prepare('SELECT * FROM managed_terminals WHERE id=?').get(id)
  assert.equal(row.pair_digest,null)
  assert.ok(row.credential_digest && !paired.cookie.includes(row.credential_digest))
  const listed = (await manage('GET','terminals')).find(item=>item.id===id)
  assert.equal(listed.paired,1)
  assert.doesNotMatch(JSON.stringify(listed),/digest|credential|code/i)
  await manage('PUT',path+'/authorization',{authorizedUntil:authorizedUntil-1},400)
  await manage('PUT',path+'/authorization',{authorizedUntil:Date.now()+86400000},400)
  await manage('PUT',path+'/authorization',{authorizedUntil:authorizedUntil+60000})
  const session = await request('POST',path+'/session',paired.cookie)
  assert.equal(session.body.authorizedUntil,authorizedUntil+60000)
  assert.equal(session.body.sessionUntil-session.body.serverTime,6000)
  await manage('DELETE',path)
  await request('POST',path+'/session',paired.cookie,undefined,403)
  await request('GET',path+'/manifest',session.cookie,undefined,403)
  await manage('PUT',path+'/authorization',{authorizedUntil:authorizedUntil+90000},400)
  assert.equal(db.prepare('SELECT credential_digest FROM managed_terminals WHERE id=?').get(id).credential_digest,null)
})

test('B07 terminal is confined to the published audience, even with cookies forwarded manually', async t => {
  const {request,manage,release,publish,issue,scene,upstream,base} = await terminalFixture(t)
  const other = await publish(1)
  const first = await issue()
  const second = await issue(Date.now()+60000, other.id)
  const path = 'terminals/'+first.id
  const foreign = 'terminals/'+second.id
  const registration = (await request('POST',path+'/pair','',{code:first.code})).cookie
  await request('POST',foreign+'/session',registration,undefined,401)
  await request('GET',path+'/scene',registration,undefined,403)
  const { cookie } = await request('POST',path+'/session',registration)
  await request('POST',path+'/session',cookie,undefined,401)
  const view = (await request('GET',path+'/scene',cookie)).body
  const manifest = (await request('GET',path+'/manifest',cookie)).body
  assert.deepEqual(manifest,release.document)
  assert.deepEqual(Object.keys(view.cards),['rack'])
  assert.deepEqual(view.cards.rack.fields,[])
  const asset = view.assets[0].id
  for (const target of ['manage/workspace','manage/terminals',foreign+'/manifest',foreign+'/scene',
    foreign+'/stream',foreign+'/models/'+asset,path+'/models/'+scene.nodes[4].assetVersionId,
    'work-releases/'+release.id+'/manifest','work-releases/'+other.id+'/scene']) {
    await request('GET',target,cookie,undefined,403)
  }
  await request('DELETE','manage/'+path,cookie,undefined,403)
  await request('POST','manage/sources',cookie,{},403)
  await request('PUT','manage/sources/'+scene.bindings[0].sourceVersion+'/secret',cookie,{},403)
  await request('POST','work-releases/'+release.id+'/offline',cookie,{},403)
  const response = await fetch(base+'/api/'+path+'/stream',{headers:{cookie},signal:AbortSignal.timeout(8000)})
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let events = ''
  while (!events.includes('"value":24.1')) {
    const chunk = await reader.read()
    assert.equal(chunk.done,false)
    events += decoder.decode(chunk.value)
  }
  const output = JSON.stringify({manifest,view}) + events
  for (const value of [upstream.url,'私有机柜','私有字段','sourceVersion','fieldPath',scene.bindings[0].deviceInstanceId,release.token])
    assert.ok(!output.includes(value))
  await manage('DELETE','work-releases/'+release.id)
  const last = await reader.read()
  assert.match(decoder.decode(last.value),/event: terminal-revoked/)
  assert.equal((await reader.read()).done,true)
  await request('GET',path+'/scene',cookie,undefined,403)
})

test('B07 short session expiry closes silent SSE, registration recovers only within local authorization', async t => {
  const {dir,base,issue,request,streams} = await terminalFixture(t)
  const {id,code} = await issue()
  const path = 'terminals/'+id
  const paired = await request('POST',path+'/pair','',{code})
  // Keep the original browser connected while a fresh session takes over.
  const original = await request('POST',path+'/session',paired.cookie)
  const first = await fetch(base+'/api/'+path+'/stream',{headers:{cookie:original.cookie},signal:AbortSignal.timeout(3000)})
  const [previous] = streams
  assert.equal(previous.writableEnded,false)
  const session = await request('POST',path+'/session',paired.cookie)
  const stream = await fetch(base+'/api/'+path+'/stream',{headers:{cookie:session.cookie},signal:AbortSignal.timeout(9000)})
  assert.match(await first.text(),/event: terminal-replaced/)
  assert.equal(previous.writableEnded,true)
  assert.equal(streams.has(previous),false)
  assert.equal(streams.size,1)
  assert.match(await stream.text(),/event: snapshot/)
  assert.ok(Date.now() >= session.body.sessionUntil)
  await request('GET',path+'/scene',session.cookie,undefined,403)
  const renewed = await request('POST',path+'/session',paired.cookie)
  await request('GET',path+'/scene',renewed.cookie)
  const db = new DatabaseSync(join(dir,'workspace.sqlite'))
  db.prepare('UPDATE managed_terminals SET authorized_until=? WHERE id=?').run(Date.now()-1,id)
  db.close()
  await request('POST',path+'/session',paired.cookie,undefined,410)
  await request('GET',path+'/scene',renewed.cookie,undefined,410)
})
