import { createStage } from './stage'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { StaticKTX2Loader as KTX2Loader } from './ktx2'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { applyDistanceLod, selectDenseLabels, type LabelCandidate } from './performance'
import { classicSelectionIntent, pointerGesture } from './intent'
import type { Model, Scene } from '../scene-contract'

export function transform(root: T.Object3D, n: Model) {
  root.position.fromArray(n.position)
  root.rotation.set(...n.rotationRadiansXYZ)
  root.scale.fromArray(n.scale)
}
export function release(root: T.Object3D) {
  const materials = new Set<T.Material>(),
    geometries = new Set<T.BufferGeometry>()
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.Line) {
      geometries.add(o.geometry)
      for (const m of [o.material].flat()) materials.add(m)
    }
  })
  const textures = new Set<T.Texture>()
  materials.forEach((m) => {
    for (const value of Object.values(m)) if (value instanceof T.Texture) textures.add(value)
    m.dispose()
  })
  textures.forEach((texture) => {
    ;(texture.image as ImageBitmap)?.close?.()
    texture.dispose()
  })
  geometries.forEach((g) => g.dispose())
}
interface CacheEntry {
  abort: AbortController
  ready: Promise<T.Group>
  refs: number
}
export function createEngine(
  host: HTMLElement,
  cameraState: Scene['defaultCamera'],
  url: (id: string) => string,
  pick: (id: string, additive?: boolean) => void,
  notify: (message: string, assetVersionId?: string) => void,
  loaded: (count: number) => void,
  surface?:(id:string,position:Model['position'])=>boolean,
  stats?:(faces:number,calls:number,geometries:number,textures:number,optimization:{lod:number,labels:number,attention:number,selected:boolean,instanced:number})=>void,
  options: {
    presentation?: boolean
    project?: (points: Map<string, [number, number]>) => void
    autoFocus?: () => boolean
    context?: (state: 'lost' | 'restored') => void
  } = {},
) {
  const presentation=options.presentation??false
  const renderer = new T.WebGLRenderer({ antialias: true, powerPreference:presentation?'high-performance':'default' })
  const contextControl=renderer.getContext().getExtension('WEBGL_lose_context')
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  renderer.outputColorSpace=T.SRGBColorSpace
  if(presentation){
    renderer.toneMapping=T.ACESFilmicToneMapping
    renderer.toneMappingExposure=1.08
    renderer.shadowMap.enabled=true
    renderer.shadowMap.type=T.PCFShadowMap
  }
  renderer.domElement.setAttribute('aria-label', presentation?'三维数字孪生场景，可选择对象':'三维场景')
  renderer.domElement.setAttribute('role','img')
  host.append(renderer.domElement)
  const draco = new DRACOLoader().setDecoderPath('./draco/').setWorkerLimit(2)
  const ktx2 = new KTX2Loader().setTranscoderPath('./basis/').setWorkerLimit(2).detectSupport(renderer)
  const scene = new T.Scene()
  scene.background = new T.Color(presentation?0x050e17:0xe9edf3)
  const camera = new T.PerspectiveCamera(presentation ? 36 : 42, 1, 0.02, 50000)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping=presentation
  controls.dampingFactor=.08
  controls.maxPolarAngle=Math.PI/2.03
  const light = new T.DirectionalLight(presentation?0xf4f6f8:0xfff7ef, presentation?2.8:2.1)
  light.position.set(4, 8, 5)
  if(presentation){
    light.castShadow=true
    light.shadow.mapSize.set(1024,1024)
    light.shadow.bias=-.0003
    light.shadow.radius=2.25
    light.shadow.intensity=.82
  }
  const grid = new T.GridHelper(80, 80, presentation?0x1c6973:0xa4afc1, presentation?0x123440:0xd3dae4)
  if(presentation)for(const material of [grid.material].flat()){material.transparent=true;material.opacity=.5}
  const ambient=new T.HemisphereLight(presentation?0xe8edf2:0xf3faff,presentation?0x27303a:0x9aaacb,presentation?1.25:2)
  const fill=new T.DirectionalLight(0xafc0ce,.65)
  fill.position.set(-6,4,-5)
  fill.visible=presentation
  const rim=new T.PointLight(0x62b8c4,12,30,2)
  rim.position.set(0,4,-3)
  rim.visible=presentation
  const floor=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshStandardMaterial({color:0x091923,roughness:.76,metalness:.28}))
  floor.rotation.x=-Math.PI/2
  floor.receiveShadow=true
  floor.visible=presentation
  scene.add(floor,grid, light, ambient,fill,rim)
  const stage = presentation ? createStage() : undefined
  let stageReady = false
  if (stage) {
    stage.visible = false
    scene.add(stage)
  }
  scene.fog = new T.Fog(presentation?0x050e17:0xe9edf3, presentation?18:14, presentation?60:42)
  const roots = new Map<string, T.Group>()
  const cache = new Map<string, CacheEntry>()
  let currentNodes: Model[] = []
  const selections = new Map<string, T.BoxHelper>()
  let frame = 0,
    disposed = false,
    current: string[] = [],
    count = 0, lost=false
  let metricSignature=''
  let visibleLabels=0,visibleAttention=0,selectedLabel=false
  let labelCandidates:LabelCandidate[]=[]
  function projectMarkers() {
    if (!options.project) return
    const points = new Map<string, [number, number]>()
    const position = new T.Vector3()
    for (const [id, root] of roots) {
      const marker = markers.get(id) ?? root.userData.pin
      if (!marker?.visible) continue
      let parent: T.Object3D | null = root
      while (parent?.visible) parent = parent.parent
      if (parent) continue
      marker.getWorldPosition(position)
      position.project(camera)
      if (Math.abs(position.z) > 1 || Math.abs(position.x) > 1 || Math.abs(position.y) > 1) continue
      points.set(id, [
        Math.round((position.x + 1) * host.clientWidth / 2),
        Math.round((1 - position.y) * host.clientHeight / 2),
      ])
    }
    options.project(points)
  }
  let previousFrame = 0
  function draw() {
    if (disposed || lost || frame || document.hidden) return
    frame = requestAnimationFrame((time) => {
      frame = 0
      if (presentation) controls.update(Math.min((time - previousFrame) / 1000, 0.1))
      previousFrame = time
      for (const helper of selections.values()) if (helper.visible) helper.update()
      renderer.render(scene, camera)
      projectMarkers()
      if (controls.autoRotate) draw()
      const {render,memory}=renderer.info
      let instanced=0,lod=0
      for(const root of roots.values())lod+=root.userData.lodCount??0
      scene.traverse(object=>{if(object instanceof T.InstancedMesh)instanced+=object.count})
      const optimization={lod,labels:visibleLabels,attention:visibleAttention,selected:selectedLabel,instanced}
      const signature=[render.triangles,render.calls,memory.geometries,memory.textures,Object.values(optimization).join(':')].join(':')
      if(signature!==metricSignature){
       metricSignature=signature
       stats?.(render.triangles,render.calls,memory.geometries,memory.textures,optimization)
      }
    })
  }
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    camera.aspect = w / h
    frameProjection()
    renderer.setSize(w, h, false)
    draw()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  function configureView(quality: 'eco' | 'balanced' | 'detail', reduceMotion:boolean, cruise:boolean) {
    if (!presentation) return
    const detailRatio = Math.min(2, Math.max(1.25, devicePixelRatio))
    const ratio = quality === 'eco' ? .75 : quality === 'detail' ? detailRatio : Math.min(devicePixelRatio, 1.25)
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
    renderer.shadowMap.enabled = quality !== 'eco'
    controls.enableDamping = !reduceMotion
    controls.autoRotateSpeed = .65
    controls.autoRotate = cruise && !reduceMotion
    resize()
  }
  function sceneBounds(){
    const box=new T.Box3()
    for(const root of roots.values())if(root.parent===scene&&root.visible)box.expandByObject(root)
    return box
  }
  function frameProjection(){
    const base=Math.min(1,camera.aspect/(8/5))
    camera.zoom=base
    camera.updateProjectionMatrix()
    const box=sceneBounds()
    if(!presentation||box.isEmpty())return
    camera.updateMatrixWorld()
    let extentX=0,extentY=0
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const point=new T.Vector3(x,y,z).project(camera)
      extentX=Math.max(extentX,Math.abs(point.x))
      extentY=Math.max(extentY,Math.abs(point.y))
    }
    const fit=Math.min(base*.92/extentX,base*.96/extentY)
    if(Number.isFinite(fit)&&fit>0){
      camera.zoom=Math.max(base,Math.min(1.18,fit))
      camera.updateProjectionMatrix()
    }
  }
  function updateStage(){
    if(!presentation)return
    const box=sceneBounds()
    stageReady = !box.isEmpty()
    if(stage)stage.visible = stageReady && grid.visible
    if(!stageReady)return
    const size=box.getSize(new T.Vector3())
    const center=box.getCenter(new T.Vector3())
    const span=Math.max(8,size.x,size.z)*1.8
    floor.scale.set(span * 3, span * 3, 1)
    if (stage) {
      const diameter = Math.max(1, Math.hypot(size.x, size.z) * 1.85)
      stage.scale.set(diameter, diameter, 1)
      stage.position.set(center.x, box.min.y - .015, center.z)
      rim.position.set(center.x, box.max.y + 1, center.z - size.z)
    }
    floor.position.set(center.x,box.min.y-.035,center.z)
    grid.scale.setScalar(span/80)
    grid.position.set(center.x,box.min.y-.025,center.z)
    light.position.set(center.x+span*.25,box.max.y+span*.3,center.z+span*.2)
    light.target.position.copy(center)
    if(!light.target.parent)scene.add(light.target)
    const shadow=Math.max(4,span*.55)
    Object.assign(light.shadow.camera,{left:-shadow,right:shadow,top:shadow,bottom:-shadow,far:Math.max(30,span*3)})
    light.shadow.camera.updateProjectionMatrix()
    const fog=scene.fog as T.Fog
    fog.near=Math.max(12,span*.7)
    fog.far=Math.max(45,span*2.8)
  }
  function reset() {
    controls.minDistance = 0
    controls.maxDistance = Infinity
    controls.target.fromArray(cameraState.target)
    camera.position.fromArray(cameraState.eye)
    controls.update()
    frameProjection()
    draw()
  }
  function applyCamera(state: Scene['defaultCamera']) {
    // Flush pending OrbitControls rotation and pan before applying an exact pose.
    if (controls.enableDamping) {
      controls.enableDamping = false
      controls.update()
      controls.enableDamping = true
    }
    controls.minDistance = 0
    controls.maxDistance = Infinity
    controls.target.fromArray(state.target)
    camera.position.fromArray(state.eye)
    controls.update()
    frameProjection()
    draw()
  }
  function focus(id: string) {
    const root = roots.get(id)
    if (!root) return reset()
    const box = new T.Box3().setFromObject(root)
    if (box.isEmpty()) return
    const sphere = box.getBoundingSphere(new T.Sphere())
    controls.target.copy(sphere.center)
    controls.minDistance=Math.max(.05,sphere.radius*.6)
    controls.maxDistance=Math.max(30,sphere.radius*14)
    camera.position
      .copy(sphere.center)
      .addScaledVector(new T.Vector3(1, 0.7, 1.6).normalize(), sphere.radius * 3.4)
    controls.update()
    frameProjection()
    draw()
  }
  const ray = new T.Raycaster()
  function hit(e: MouseEvent,click=false) {
    const rect = renderer.domElement.getBoundingClientRect()
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) * 2) / rect.width - 1,
        1 - ((e.clientY - rect.top) * 2) / rect.height,
      ),
      camera,
    )
    const hits=ray.intersectObjects(scene.children,true)
    for(const h of hits){
      if(!(h.object instanceof T.Mesh))continue
      let obj:T.Object3D|null=h.object,root:T.Group|undefined,visible=true
      while(obj){
        if(!obj.visible)visible=false
        if(!root && roots.get(obj.name)===obj)root=roots.get(obj.name)
        obj=obj.parent
      }
      if(!root||!visible)continue
      if(click && root.userData.version && surface?.(root.name,root.worldToLocal(h.point).toArray()))return ''
      return root.name
    }
    return ''
  }
  let down = [0, 0]
  const listeners = new AbortController()
  const listenerOptions = { signal: listeners.signal }
  renderer.domElement.addEventListener(
    'pointerdown',
    (e) => {
      down = [e.clientX, e.clientY]
    },
    listenerOptions,
  )
  renderer.domElement.addEventListener(
    'pointerup',
    (e) => {
      const gesture = pointerGesture({
        button: e.button,
        distance: Math.hypot(e.clientX - down[0], e.clientY - down[1]),
        enabled: controls.enabled,
      })
      const intent = classicSelectionIntent({
        gesture,
        id: gesture === 'single' ? hit(e,true) : '',
        additive: e.ctrlKey || e.metaKey || e.shiftKey,
      })
      if (intent.select) pick(intent.select.id, intent.select.additive)
    },
    listenerOptions,
  )
  renderer.domElement.addEventListener('dblclick', (e) => {
    const gesture = pointerGesture({
      button: e.button,
      distance: Math.hypot(e.clientX - down[0], e.clientY - down[1]),
      enabled: controls.enabled,
    })
    const intent = classicSelectionIntent({
      gesture: gesture === 'single' ? 'double' : gesture,
      id: gesture === 'single' ? hit(e) : '',
      autoFocus: options.autoFocus?.() ?? true,
    })
    if (intent.focus) focus(intent.focus)
  }, listenerOptions)
  renderer.domElement.addEventListener(
    'webglcontextlost',
    (event)=>{
      event.preventDefault()
      lost=true
      cancelAnimationFrame(frame)
      frame=0
      controls.enabled=false
      options.context?.('lost')
      notify('三维上下文中断，3D 显示已暂停；设备列表、实时读数和告警仍可使用。')
    },
    listenerOptions,
  )
  renderer.domElement.addEventListener('webglcontextrestored',()=>{
    lost=false
    controls.enabled=true
    metricSignature=''
    options.context?.('restored')
    draw()
  },listenerOptions)
  document.addEventListener('visibilitychange', draw, listenerOptions)
  controls.addEventListener('change', draw)
  function select(ids: string | string[]) {
    current = Array.isArray(ids) ? ids : [ids]
    const wanted = new Set(current)
    for (const [id, helper] of selections) {
      if (wanted.has(id)) continue
      helper.removeFromParent()
      release(helper)
      selections.delete(id)
    }
    for (const id of current) {
      const root = roots.get(id)
      let visible=true
      for(let item:T.Object3D|undefined|null=root;item;item=item.parent)visible&&=item.visible
      let helper = selections.get(id)
      if (!helper) {
        helper = new T.BoxHelper(new T.Group(), presentation?0x4be5ed:0x125bff)
        selections.set(id, helper)
        scene.add(helper)
      }
      helper.visible=visible&&!!root?.children.length
      if (helper.visible && root) helper.setFromObject(root)
    }
    density(labelCandidates)
    draw()
  }
  function acquire(id: string, useLod: boolean) {
    const existing = cache.get(id)
    if (existing) {
      existing.refs++
      return existing
    }
    const abort = new AbortController()
    const ready = fetch(url(id), { signal: abort.signal }).then(async (r) => {
      if (!r.ok) throw Error()
      const manager = new T.LoadingManager()
      manager.setURLModifier(url => {
        if(url.startsWith("blob:"))return url
        throw Error()
      })
      const gltf = await new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder).parseAsync(await r.arrayBuffer(), '')
      const {root}=await applyDistanceLod(gltf.scene,useLod)
      return root
    })
    const entry = { refs: 1, abort, ready }
    cache.set(id, entry)
    return entry
  }
  function remove(id: string, root: T.Group) {
    const asset = root.userData.version
    const marker=markers.get(id)
    if(marker){marker.removeFromParent();release(marker);markers.delete(id)}
    root.removeFromParent()
    roots.delete(id)
    if(!asset){
     if(root.userData.pin)release(root.userData.pin)
     loaded(--count)
     return
    }
    const entry = cache.get(asset)
    if (entry && --entry.refs === 0) {
      entry.abort.abort()
      entry.ready.then(release, () => {})
      cache.delete(asset)
    }
    if (root.userData.loaded) loaded(--count)
  }
  function sync(nodes: Model[]) {
    currentNodes=nodes
    const useLod=nodes.filter(node=>node.assetVersionId).length>=12
    const ids = new Set(nodes.map((n) => n.id))
    for (const [id, root] of roots) if (!ids.has(id)) remove(id, root)
    for (const n of nodes) {
      let root = roots.get(n.id)
      if (root && root.userData.version !== n.assetVersionId) {
        remove(n.id, root)
        root = undefined
      }
      if (!root) {
        const group = new T.Group()
        root = group
        group.name = n.id
        group.userData.version = n.assetVersionId
        scene.add(group)
        roots.set(n.id, group)
        if(!n.assetVersionId)loaded(++count)
        else acquire(n.assetVersionId,useLod)
          .ready.then((original) => {
            if (roots.get(n.id) !== group) return
            const instance=original.clone()
            if(presentation)instance.traverse(object=>{
              if(object instanceof T.Mesh){object.castShadow=true;object.receiveShadow=true}
            })
            group.add(instance)
            group.userData.lodCount=instance.userData.lodCount??0
            group.userData.loaded=true
            scene.updateMatrixWorld(true)
            updateStage()
            frameProjection()
            loaded(++count)
            select(current)
          })
          .catch(() => {
            if (roots.get(n.id) === group) notify('无法载入 ' + n.name + '，请检查权限和模型文件',n.assetVersionId??undefined)
          })
      }
      if(n.kind==='hotspot' && (!root.userData.pin||root.userData.icon!==n.icon)){
        const old=root.userData.pin
        if(old){root.remove(old);release(old)}
        const geo=n.icon==='diamond'?new T.OctahedronGeometry(.14):new T.SphereGeometry(.095,16,10)
        const pin=new T.Mesh(geo,new T.MeshBasicMaterial({color:0xff842b}))
        root.userData.icon=n.icon
        root.userData.pin=pin
        root.add(pin)
      }
      root.visible=!n.hidden
      transform(root, n)
    }
    for(const n of nodes){
      const root=roots.get(n.id)!
      const parent=n.parentId?roots.get(n.parentId):scene
      if(parent&&root.parent!==parent)parent.add(root)
    }
    scene.updateMatrixWorld(true)
    updateStage()
    draw()
  }
  async function retryAsset(assetVersionId:string){
    const targets=currentNodes.filter(node=>node.assetVersionId===assetVersionId)
    if(!targets.length)return
    for(const node of targets){
      const root=roots.get(node.id)
      if(root)remove(node.id,root)
    }
    cache.delete(assetVersionId)
    sync(currentNodes)
    const entry=cache.get(assetVersionId)
    if(!entry)throw Error('asset retry unavailable')
    await entry.ready
  }
  const markers = new Map<string, T.Mesh<T.SphereGeometry, T.MeshBasicMaterial>>()
  function density(candidates:LabelCandidate[]){
   labelCandidates=candidates
   const selected=current.at(-1)??''
   const positioned=candidates.map(candidate=>{
    const root=roots.get(candidate.id)
    const position=root?root.getWorldPosition(new T.Vector3()):new T.Vector3(Infinity,Infinity,Infinity)
    return {...candidate,distance:position.distanceTo(camera.position)}
   })
   const visible=presentation?selectDenseLabels(positioned,selected):new Set(markers.keys())
   if (selected && !positioned.some(item => item.id === selected)) visible.delete(selected)
   visibleLabels=0
   visibleAttention=0
   for(const [id,marker] of markers){
    marker.visible=visible.has(id)
    if(marker.visible){
     visibleLabels++
     if(candidates.find(candidate=>candidate.id===id)?.attention)visibleAttention++
    }
   }
   selectedLabel=markers.get(selected)?.visible??false
   draw()
  }
  function mark(id: string, color: number) {
    const root = roots.get(id)
    if (!root?.children.length) return
    if(root.userData.pin){root.userData.pin.material.color.setHex(color);draw();return}
    let marker = markers.get(id)
    if (!marker) {
      const box = new T.Box3().setFromObject(root)
      const radius = Math.max(0.02, box.getSize(new T.Vector3()).length() * 0.035)
      marker = new T.Mesh(new T.SphereGeometry(radius, 20, 12), new T.MeshBasicMaterial({toneMapped:false}))
      box.getCenter(marker.position)
      marker.position.y = box.max.y + radius * 2
      if(presentation){
        const height=Math.max(.05,marker.position.y-box.min.y)
        const ring=new T.Mesh(new T.RingGeometry(radius*1.8,radius*2.05,40),new T.MeshBasicMaterial({color:0x5e9aa8,transparent:true,opacity:.7,side:T.DoubleSide,depthWrite:false,toneMapped:false}))
        ring.name='status-ring'
        ring.rotation.x=-Math.PI/2
        ring.position.y=-height
        const stem=new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(0,-radius,0),new T.Vector3(0,-height,0)]),new T.LineBasicMaterial({color:0x5e9aa8,transparent:true,opacity:.35}))
        stem.name='status-stem'
        marker.add(ring,stem)
      }
      root.worldToLocal(marker.position)
      marker.scale.divide(root.getWorldScale(new T.Vector3()))
      root.add(marker)
      markers.set(id, marker)
    }
    marker.material.color.setHex(color)
    marker.traverse(child=>{
      if(child!==marker&&(child instanceof T.Mesh||child instanceof T.Line))for(const material of [child.material].flat())material.color.setHex(color)
    })
    draw()
  }
  function environment(env?:Scene['environment']){
    grid.visible=env?.grid??true
    floor.visible=presentation&&grid.visible
    if(stage)stage.visible=stageReady&&grid.visible
    const color=new T.Color(env?.background??(presentation?0x050e17:0xe9edf3))
    scene.background=color
    scene.fog!.color.copy(color)
    light.intensity=env?.light??(presentation?2.8:2.1)
    draw()
  }
  function fit(){
    const box=sceneBounds()
    if(box.isEmpty())return reset()
    updateStage()
    const sphere=box.getBoundingSphere(new T.Sphere())
    controls.target.copy(sphere.center)
    controls.minDistance=Math.max(.05,sphere.radius*.6)
    controls.maxDistance=Math.max(30,sphere.radius*14)
    camera.position.copy(sphere.center).addScaledVector(new T.Vector3(1,.8,1.4).normalize(),sphere.radius*3.3/Math.min(1,camera.aspect))
    controls.update()
    frameProjection()
    draw()
  }
  function restoreContext(){
    if(disposed||!lost)return false
    if(!contextControl)return false
    contextControl.restoreContext()
    return true
  }
  function dispose() {
    disposed = true
    listeners.abort()
    cancelAnimationFrame(frame)
    observer.disconnect()
    controls.removeEventListener('change', draw)
    controls.dispose()
    for (const [id, root] of roots) remove(id, root)
    release(scene)
    draco.dispose()
    ktx2.dispose()
    light.shadow.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    renderer.domElement.remove()
  }
  reset()
  resize()
  return {
    scene,
    camera,
    controls,
    canvas: renderer.domElement,
    roots,
    draw,
    sync,
    select,
    objectAt: (event: MouseEvent) => hit(event),
    focus,fit,environment,
    reset,
    applyCamera,
    mark,
    density,
    configureView,
    retryAsset,
    restoreContext,
    dispose,
  }
}
export type Engine = ReturnType<typeof createEngine>
