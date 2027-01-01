import { randomUUID } from 'node:crypto'
import { siteFixture } from './site-template-fixture.mjs'
import { copyPage, newWork } from '../apps/studio/work-layout.ts'

export async function floorFixture(t, configure, options = {}) {
  const site = await siteFixture(t, false, { ...options, configure })
  const { data, scene } = site
  async function floor(index, name, x) {
    const source = structuredClone(scene)
    const node = index ? source.nodes.find(item=>item.name==='配电柜') : source.nodes[4]
    const binding = source.bindings[index]
    binding.deviceInstanceId = randomUUID()
    binding.title = '列头柜'
    node.name = '列头柜'
    node.bindingId = binding.id
    node.position = [x,0.085,0]
    source.nodes = [node]
    source.bindings = [binding]
    source.defaultCamera = { eye:[x+5,5,9], target:[x,1,0] }
    source.cameraBookmarks = [{id:randomUUID(),name:'正面',eye:[x,3,7],target:[x,1,0]}]
    if (!index) {
      const id = randomUUID()
      source.bindings.push({ ...binding, id, deviceInstanceId:randomUUID(), title:'风道温度',
        label:'回风', fieldPath:'/metrics/extra', fields:[] })
      source.nodes.push({ ...node, id:randomUUID(), name:'风道', kind:'group', assetVersionId:null,
        bindingId:id, scale:[1,1,1] })
    }
    return data('POST','scenes',{copy:source,name})
  }
  const a = await floor(0,'一层机房',-2)
  const b = await floor(1,'二层机房',2)
  const hidden = structuredClone(b)
  hidden.nodes[0].assetVersionId = scene.nodes.find(n=>n.name==='西侧列间空调').assetVersionId
  hidden.bindings[0].deviceInstanceId = randomUUID()
  hidden.bindings[0].title = '内部备用设备'
  const c = await data('POST','scenes',{copy:hidden,name:'内部机房'})
  const work = newWork(a.sceneId)
  work.page.name = '一层'
  function add(floor, id, title) {
    const page = copyPage(work.page,id,title)
    page.widgets[0].sceneRef = floor.sceneId
    return page
  }
  work.additionalPages = [add(b,'second','二层'),add(c,'private','内部预案')]
  const key = floor=>floor.bindings[0].deviceInstanceId
  work.multiScene = { locations:[a,b,c].map(f=>({
    sceneRef:f.sceneId, deviceRef:key(f), nodeRef:f.nodes[0].id, bookmarkId:f.cameraBookmarks[0].id,
  })) }
  const sensor = a.bindings[1].deviceInstanceId
  function releaseBody(full=true,revision=0) {
    const scenes = { [a.sceneId]:'floor-a' }
    const devices = { [key(a)]:'rack-a', [sensor]:'duct' }
    if (full) {
      scenes[b.sceneId] = 'floor-b'
      devices[key(b)] = 'rack-b'
    }
    return { revision, entryPageId:'overview', pageIds:full ? ['overview','second'] : ['overview'],
      audience:{scenes,devices,fields:Object.fromEntries(Object.keys(devices).map(id=>[id,['value']]))} }
  }
  return { ...site, a,b,c, sensor, key, work, releaseBody }
}
