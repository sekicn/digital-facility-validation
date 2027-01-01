import { randomUUID } from 'node:crypto'
import { terminalFixture } from './terminal-fixture.mjs'

export async function loopFixture(t, options = {}) {
  const { releaseDays = 1 } = options
  const fixture = await terminalFixture(t, { ...options, secondTitle: '机柜 B · 本机测试源' })
  const { manage, scene } = fixture
  const bookmarks = [
    { name: '双柜全景', eye: [4, 4, 8], target: [1, 1, 0] },
    { name: 'A 柜正面', eye: [0, 1.8, 7.3], target: [0, 1.45, 0] },
    { name: 'B 柜侧视', eye: [7, 3.6, 4.5], target: [2, 1.45, 0] },
    { name: '未选择的镜头', eye: [1, 8, 1], target: [0, 0, 0] },
  ].map(view => ({ ...view, id: randomUUID(), description: '私有讲解', dwellSeconds: 3 }))
  async function saveBookmarks(cameraBookmarks) {
    const { draft } = await manage('GET', 'workspace?scene=' + scene.sceneId)
    draft.cameraBookmarks = cameraBookmarks
    return manage('PUT', 'draft', draft, 200, { 'If-Match': '"' + draft.revision + '"' })
  }
  await saveBookmarks(bookmarks)
  const [a, b] = scene.bindings.map(binding => binding.deviceInstanceId)
  const audience = {
    scenes: { [scene.sceneId]: 'room' }, devices: { [a]: 'rackA', [b]: 'rackB' },
    fields: { [a]: ['value'], [b]: ['value'] },
  }
  function publishLoop(id, revision, days = releaseDays) {
    return manage('POST', 'works/' + id + '/releases', { revision, days, audience })
  }
  return { ...fixture, bookmarks, saveBookmarks, publishLoop }
}
