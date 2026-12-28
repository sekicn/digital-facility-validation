import test from 'node:test'
import assert from 'node:assert/strict'
import { parseProjectDocument, compileProject } from '../packages/project-contract/index.ts'
import { newWork } from '../apps/studio/work-layout.ts'
import { loopFixture } from './terminal-loop-fixture.mjs'
import { randomUUID } from 'node:crypto'

test('G3-2 requires an explicit switch, two or three distinct bookmarks and integer seconds', () => {
  const document = newWork('room')
  const access = { scenes: { room: 'public' }, devices: {} }
  const original = compileProject(document, access)
  const stations = [2, 60].map(dwellSeconds => ({ bookmarkId: randomUUID(), dwellSeconds }))
  document.page.terminalLoop = { enabled: false, stations }
  assert.deepEqual(compileProject(document, access), original)
  for (const invalid of [
    { stations }, { enabled: 1, stations }, { enabled: true, stations: stations.slice(0, 1) },
    { enabled: true, stations: [...stations, ...stations] }, { enabled: true, stations: [stations[0], stations[0]] },
    ...[{ bookmarkId: 'bad' }, { sceneRef: 'other' }, { eye: [1, 2, 3] },
      ...[1, 61, 2.5, '2', null].map(dwellSeconds => ({ dwellSeconds }))].map(patch => ({
        enabled: true, stations: [{ ...stations[0], ...patch }, stations[1]],
      })),
  ]) {
    document.page.terminalLoop = invalid
    assert.throws(() => parseProjectDocument(document), /terminalLoop/)
  }
})

test('G3-2 version pins selected poses and fixed device while later versions skip unavailable stations', async t => {
  const { scene, bookmarks, manage, saveBookmarks, publishLoop, issue, request, release } = await loopFixture(t)
  assert.equal(release.document.terminalLoop, undefined)
  const document = newWork(scene.sceneId)
  const metric = document.page.widgets.find(w => w.id === 'metrics')
  delete metric.input
  metric.deviceRef = scene.bindings[0].deviceInstanceId
  const stations = bookmarks.slice(0, 3).map(({ id }, i) => ({ bookmarkId: id, dwellSeconds: i + 2 }))
  document.page.terminalLoop = { enabled: true, stations }
  await manage('POST', 'works', { document: { ...document, page: { ...document.page,
    terminalLoop: { enabled: true, stations: [stations[0]] },
  } } }, 400)
  const work = await manage('POST', 'works', { document })
  const first = await publishLoop(work.id, 0)
  const snapshot = first.document
  assert.deepEqual(snapshot.terminalLoop, bookmarks.slice(0, 3).map(({ name, eye, target }, i) =>
    ({ name, eye, target, dwellSeconds: i + 2 })))
  assert.equal(snapshot.page.widgets.find(w => w.id === 'metrics').deviceRef, 'rackA')
  for (const secret of [scene.sceneId, ...bookmarks.map(b => b.id), '私有讲解', '未选择的镜头'])
    assert.ok(!JSON.stringify(snapshot).includes(secret))
  await saveBookmarks([bookmarks[0], { ...bookmarks[2], eye: bookmarks[2].target }])
  const second = await publishLoop(work.id, 0)
  assert.deepEqual(second.document.terminalLoop, [snapshot.terminalLoop[0], null, null])
  document.page.terminalLoop.enabled = false
  await manage('PUT', 'works/' + work.id, { revision: 0, document })
  assert.equal((await publishLoop(work.id, 1)).document.terminalLoop, undefined)
  const { id, code } = await issue(Date.now() + 60000, first.id)
  const prefix = 'terminals/' + id
  const pairing = await request('POST', prefix + '/pair', '', { code })
  const session = await request('POST', prefix + '/session', pairing.cookie)
  assert.deepEqual((await request('GET', prefix + '/manifest', session.cookie)).body, snapshot)
})
