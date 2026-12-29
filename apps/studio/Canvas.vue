<script setup lang="ts">
import Choice from './Choice.vue'
import { ref, shallowRef, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { createEngine, type Engine } from '../../packages/scene-engine'
import { layoutSelection, type LayoutOperation } from '../../packages/scene-engine/layout'
import { ancestors } from '../../packages/scene-engine/tree'
import { visibleSceneNodes } from '../../packages/scene-contract/visibility'
import { cameraForStandardView, type StandardViewKind } from './standard-view'
import type { Model, Scene } from '../../packages/scene-contract'
import { labels, type Readings } from '../../packages/data-contract'
import {
  Crosshair, Scan,
  House,
  Camera,
  ArrowDownToLine,
  AlignCenter,
  PanelTop,
  Magnet,
  BookmarkPlus,
  ArrowUp,
  ArrowDown,
  X,
} from 'lucide-vue-next'
import { Box3, Vector3 } from 'three'
import type { Mode, mountGizmo } from './gizmo'
import { mountToolbar } from './toolbar'
import { storyDwellSeconds } from './story-playback'

const props = defineProps<{
  nodes: Model[]
  selected: string
  selection?: string[]
  camera: Scene['defaultCamera']
  bookmarks?: Scene['cameraBookmarks']
  prefix: string
  assetSuffix?: string
  mode?: Mode
  locked?:boolean
  placing?:boolean
  environment?:Scene['environment']
  readings?: Readings
  presentation?:boolean
  captions?: Record<string, string>
  layerColors?: Record<string, string>
  hoverId?: string
  storyActive?:boolean
  terminalLayout?: {
    compact: boolean; top: number; bottom: number
    obstacles: { left: number; top: number; width: number; height: number }[]
  }
}>()
const emit = defineEmits<{
  pick: [id: string, additive?: boolean]
  doublePick: [id: string, event: MouseEvent]
  hover: [id: string]
  surface:[id:string,point:Model['position']]
  failure:[message:string]
  move: [value: Partial<Model>]
  layout: [value: ReadonlyMap<string, Model['position']>]
  camera: [value: Scene['defaultCamera']]
  bookmarkSave: [value: Scene['defaultCamera']]
  bookmarkDelete: [id: string]
  bookmarkMove: [id: string, offset: -1 | 1]
  bookmarkUpdate: [id: string, value: { description?: string; dwellSeconds?: number }]
  notice: [message: string]
  interact: []
}>()
const metrics=ref({faces:0,calls:0,geometries:0,textures:0,lod:0,labels:0,attention:0,selected:false,instanced:0})
const failures=ref(0)
const failedAssets=new Map<string,string>()
const retrying=ref(false)
const assetState=computed(()=>{
 if(problem.value)return 'render'
 if(retrying.value)return 'retrying'
 if(failures.value)return Math.max(0,count.value-props.nodes.filter(node=>!node.assetVersionId).length)>0?'partial':'failed'
 return count.value<props.nodes.length?'loading':'ready'
})
const failureDetail=computed(()=>{
 failures.value
 return [...failedAssets.values()].at(-1)??''
})
const assetStatus=computed(()=>{
 const messages:Record<string,string>={
  loading:`正在加载模型，已载入 ${count.value} / ${props.nodes.length}。设备数据可继续使用。`,
  retrying:'正在重试失败模型，请稍候。',
  partial:'部分模型未显示。'+failureDetail.value+'。已加载模型、实时读数和告警仍可使用。请检查网络后重试。',
  failed:'模型暂时无法显示。'+failureDetail.value+'。设备列表、实时读数和告警仍可使用。请检查网络或模型文件后重试。',
 }
 return messages[assetState.value]??''
})
const snap = ref(true)
const quality = ref<'eco' | 'balanced' | 'detail'>('balanced')
const viewScope = ref<'visible' | 'selection'>('visible')
const viewScopes = [{ value: 'visible', label: '当前可见场景' }, { value: 'selection', label: '选中对象' }] as const
const qualityNames = { eco: '流畅', balanced: '均衡', detail: '精细' } as const
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)')
const reduceMotion = ref(motionQuery.matches)
const cruise = ref(false)
const diagnostics = ref(false)
const pins = shallowRef(new Map<string, [number, number]>())
type Callout = { node: Model; x: number; y: number; below: boolean; style?: Record<string,string> }

function terminalTags(nodes: Model[], layout: NonNullable<typeof props.terminalLayout>) {
  const width = host.value?.clientWidth ?? 0
  const height = host.value?.clientHeight ?? 0
  const w = layout.compact ? 150 : 248
  const h = layout.compact ? 58 : 86
  const margin = 10
  const blocked = [...layout.obstacles]
  const tags: Callout[] = []
  for (const node of nodes) {
    const [x, y] = pins.value.get(node.id)!
    // Prefer the pin, then the closest free edge. Hide distant or unsafe labels.
    const offsets = [x - w/2, margin, width - margin - w]
    for (const box of blocked) offsets.push(box.left - margin - w, box.left + box.width + margin)
    offsets.sort((a,b) => Math.abs(a + w/2 - x) - Math.abs(b + w/2 - x))
    for (const left of offsets) {
      const dx = x - left - w/2
      if (left < margin || left + w > width - margin || Math.abs(dx) > w) continue
      const top = [y - h - 21, y + 21].find(t =>
        t >= layout.top + margin && t + h <= height - layout.bottom - margin &&
        !blocked.some(box => left < box.left + box.width + margin && left + w + margin > box.left &&
          t < box.top + box.height + margin && t + h + margin > box.top))
      if (top === undefined) continue
      const below = top > y
      tags.push({node, x: left + w/2, y, below, style: {
        width: w + 'px', height: h + 'px', '--leader-angle': Math.atan((below ? -dx : dx) / 21) + 'rad',
      }})
      blocked.push({left, top, width:w, height:h})
      break
    }
    if (tags.length === 5) break
  }
  return tags
}
const callouts = computed(() => {
  const readings = props.readings ?? {}
  const priority = (node: Model) => {
    if (node.id === props.selected) return 0
    const value = readings[node.id]
    if (value?.status === 'critical') return 1
    if (value?.status === 'warning') return 2
    return value?.quality === 'live' ? 3 : 4
  }
  const candidates = props.nodes.filter(node =>
    pins.value.has(node.id) && node.kind !== 'group' && (!props.layerColors || readings[node.id]) &&
    (node.id === props.selected || node.kind === 'hotspot' || readings[node.id]?.quality !== 'unmapped')
  ).sort((a,b) => priority(a) - priority(b))
  if (props.terminalLayout) return terminalTags(candidates, props.terminalLayout)
  const width = host.value?.clientWidth ?? 0
  const gap = Math.min(230, Math.max(112, width * .075))
  const hostBox = host.value?.getBoundingClientRect()
  const storyBox = props.storyActive ? host.value?.closest('.dcim-main')?.querySelector('.dcim-story-controls')?.getBoundingClientRect() : undefined
  const toolbarBox = storyBox?.height ? storyBox : toolbar.value?.getBoundingClientRect()
  const topGuard = (hostBox && toolbarBox && toolbarBox.top >= hostBox.top
    ? toolbarBox.bottom - hostBox.top + 26
    : 24) + gap * .48
  // Compare projected label centres, since the toolbar can flip a label below its pin.
  const labelHeight = gap * .58
  const labelCentre = (y: number, below: boolean) => y + (below ? 1 : -1) * (21 + labelHeight / 2)
  const result: Callout[] = []
  for (const node of candidates) {
    const [x, y] = pins.value.get(node.id)!
    if (x < gap/2 || x > width-gap/2) continue
    let below = y < topGuard
    if (below && !props.layerColors && node.id !== props.selected &&
        !['critical', 'warning'].includes(readings[node.id]?.status ?? '')) continue
    const overlaps = () => result.some(pin => Math.abs(pin.x - x) < gap &&
      Math.abs(labelCentre(pin.y, pin.below) - labelCentre(y, below)) < labelHeight)
    if (props.layerColors && !below && overlaps()) below = true
    if (below && props.layerColors && y + 21 + labelHeight > (hostBox?.height ?? 0) - 36) continue
    if (overlaps()) continue
    result.push({node,x,y,below})
    if (result.length === 5) break
  }
  return result
})
function signalColor(reading: Readings[string]) {
  if (reading.quality === 'live') {
    if (reading.status === 'critical') return 0xff5f6d
    if (reading.status === 'warning') return 0xf2b756
    if (reading.status === 'normal') return 0x49e6ae
  }
  if (['error','unauthorized','offline'].includes(reading.quality)) return 0xff7880
  if (['no_data','stale'].includes(reading.quality)) return 0xffbf55
  return 0x7891a5
}
function configureView() {
  engine?.configureView(quality.value,reduceMotion.value,cruise.value)
}
function stopCruise() {
  const stopped = cruise.value
  cruise.value = false
  return stopped
}
function motionChanged() {
  reduceMotion.value = motionQuery.matches
  stopCruise()
}
function cycleQuality() {
  quality.value = quality.value === 'balanced' ? 'detail' : quality.value === 'detail' ? 'eco' : 'balanced'
}
watch([quality, reduceMotion, cruise], configureView, { flush: 'sync' })
watch(() => props.selected, id => {
  stopCruise()
  if (!id) viewScope.value = 'visible'
})
const host = ref<HTMLElement>()
const toolbar = ref<HTMLElement>()
const problem = ref('')
const renderState=ref<'ready'|'lost'|'failed'>('ready')
const count = ref(0)
const layoutAxis = ref<0 | 1 | 2>(0)
const axisNames = ['X', 'Y', 'Z'] as const
const selectionIds = computed(() => props.selection?.length ? props.selection : props.selected ? [props.selected] : [])
const multiple = computed(() => selectionIds.value.length > 1)
let engine: Engine | undefined
let gizmo: ReturnType<typeof mountGizmo> | undefined
let unmountToolbar = () => {}
function recount(){
 const active=new Set(props.nodes.map(n=>n.assetVersionId))
 for(const id of failedAssets.keys())if(!active.has(id))failedAssets.delete(id)
 failures.value=failedAssets.size
}
function fail(msg:string,assetVersionId?:string){
 if(assetVersionId && pending?.nodes.some(node=>node.assetVersionId===assetVersionId)){
  pending.cancel(new Error('目标模型加载失败'))
  return
 }
 stopCruise()
 if(assetVersionId){failedAssets.set(assetVersionId,msg);recount()}
 else{
  if(renderState.value!=='lost')renderState.value='failed'
  problem.value=msg
 }
 emit('failure',msg)
}
function recoverDisplay(){
 if(renderState.value!=='lost')return
 if(engine?.restoreContext()){
  problem.value='正在等待浏览器恢复 3D 显示…'
 }else problem.value='当前浏览器不支持主动恢复，请使用“刷新并重试 3D”；设备数据仍可使用。'
}
function reloadDisplay(){
 window.location.reload()
}
async function retryFailedAssets(){
 if(retrying.value||!engine||!failedAssets.size)return
 const active=engine
 retrying.value=true
 for(const id of [...failedAssets.keys()]){
  try{
   await active.retryAsset(id)
   failedAssets.delete(id)
  }catch{}
  recount()
 }
 retrying.value=false
}
let hoverFrame = 0
function hoverModel(event: PointerEvent) {
  if (!props.layerColors || event.buttons || event.pointerType !== 'mouse' || hoverFrame) return
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0
    const id = engine?.objectAt(event)
    emit('hover', id && props.layerColors?.[id] ? id : '')
  })
}
function clearHover() {
  cancelAnimationFrame(hoverFrame)
  hoverFrame = 0
  emit('hover', '')
}
function showSelection() {
  engine?.select(props.layerColors && props.hoverId ? [props.hoverId] : selectionIds.value)
}
watch(() => props.hoverId, showSelection)
// Keep the visible roots and camera intact until every target GLB is decoded.
let pending: { nodes:Model[]; check:()=>void; cancel:(error:Error)=>void } | undefined
function prepare(nodes:Model[], signal:AbortSignal) {
  return new Promise<void>((resolve,reject) => {
    if (!engine || renderState.value !== 'ready') return reject(Error('三维视图尚未就绪'))
    signal.throwIfAborted()
    const staged = nodes.map(node=>({ ...node, hidden:true }))
    const previous = projection()
    const abort = () => cancel(new DOMException('已取消','AbortError'))
    function cleanup() {
      signal.removeEventListener('abort',abort)
      pending = undefined
    }
    function cancel(error:Error) {
      cleanup()
      engine?.sync(props.nodes)
      restoreProjection(previous)
      reject(error)
    }
    function check() {
      // Loading each hidden root recalculates the fit for the still-visible floor.
      restoreProjection(previous)
      if (staged.every(node=>engine?.roots.get(node.id)?.userData.loaded)) {
        cleanup()
        resolve()
      }
    }
    pending = { nodes:staged, check, cancel }
    signal.addEventListener('abort',abort,{once:true})
    engine.sync([...props.nodes,...staged])
    check()
  })
}
function sync() {
  recount()
  engine?.sync(pending ? [...props.nodes,...pending.nodes] : props.nodes)
  showSelection()
  engine?.environment(props.environment)
  gizmo?.select(props.locked||props.placing||!props.mode||multiple.value?'':props.selected,props.mode??'select',snap.value)
}
watch(() => [props.nodes, props.selected, props.selection, props.mode, snap.value,props.environment,props.locked,props.placing], sync, { deep: true })
watch(
  () => [count.value, props.readings, props.layerColors, props.selected, props.selection],
  () => {
    const entries = Object.entries(props.readings ?? {})
    // Keep unconfigured models in the list and preserve explicit hotspots.
    const hotspots = new Set(props.nodes.filter(node => node.kind === 'hotspot').map(node => node.id))
    const visible = entries.length > 8
      ? entries.filter(([id, reading]) => reading.quality !== 'unmapped' || id === props.selected || hotspots.has(id))
      : entries
    for (const id of hotspots) {
      if (props.layerColors && !props.layerColors[id]) engine?.mark(id, 0x7891a5)
    }
    for (const [id, r] of visible) {
      const color = props.layerColors?.[id]
      engine?.mark(id, color ? parseInt(color.slice(1), 16) : signalColor(r))
    }
    engine?.density(visible.map(([id,reading])=>({id,attention:reading.quality!=='live'||reading.status!=='normal',distance:0})))
  },
  { deep: true },
)
onMounted(async () => {
  motionQuery.addEventListener('change', motionChanged)
  unmountToolbar = mountToolbar(toolbar.value!)
  try {
    engine = createEngine(
      host.value!,
      props.camera,
      (id) => props.prefix + id + (props.assetSuffix ?? ''),
      (id, additive) => emit('pick', id, additive),
      fail,
      n => {
        count.value = n
        pending?.check()
      },
      (id,pos)=>{if(!props.placing)return false;emit('surface',id,pos);return true},
      (faces,calls,geometries,textures,optimization)=>{metrics.value={faces,calls,geometries,textures,...optimization}},
      {
        presentation: props.presentation,
        project: props.presentation ? points => { pins.value = points } : undefined,
        autoFocus: () => !props.storyActive,
        context: state => {
          if(state==='lost'){
            pending?.cancel(Error('三维显示中断'))
            renderState.value='lost'
            stopCruise()
          }else{
            renderState.value='ready'
            problem.value=''
          }
        },
      },
    )
    if (props.presentation) configureView()
    sync()
    if (props.mode) {
      const module = await import('./gizmo')
      if (!engine) return
      gizmo = module.mountGizmo(engine, (value) => emit('move', value))
      sync()
    }
  } catch {
    fail(props.terminalLayout ? '三维初始化失败，仍可查看已授权设备和读数。' : '三维初始化失败，画布工具不可用，请使用对象列表和数值属性。')
  }
})
onBeforeUnmount(() => {
  pending?.cancel(Error('视图已关闭'))
  cancelAnimationFrame(hoverFrame)
  motionQuery.removeEventListener('change', motionChanged)
  unmountToolbar()
  gizmo?.dispose()
  engine?.dispose()
  engine = undefined
})
function currentCamera() {
  return engine ? { eye: engine.camera.position.toArray(), target: engine.controls.target.toArray() } : undefined
}
function projection() {
  if (engine) return { zoom:engine.camera.zoom, aspect:engine.camera.aspect }
}
function restoreProjection(previous:ReturnType<typeof projection>) {
  if (!engine || !previous || previous.aspect !== engine.camera.aspect) return
  // applyCamera fits the current bounds again. Keep the zoom from before an interactive dolly.
  engine.camera.zoom = previous.zoom
  engine.camera.updateProjectionMatrix()
  engine.draw()
}
function saveCamera() {
  const camera = currentCamera()
  if (camera) emit('camera', camera)
}
function saveBookmark() {
  const camera = currentCamera()
  if (camera) emit('bookmarkSave', camera)
}
function closeBookmarks(event: KeyboardEvent) {
  const menu = event.currentTarget as HTMLDetailsElement
  menu.open = false
  menu.querySelector('summary')?.focus()
}
function leaveBookmarks(event: FocusEvent) {
  const menu = event.currentTarget as HTMLDetailsElement
  if (!menu.contains(event.relatedTarget as Node | null)) menu.open = false
}
async function reorderBookmark(bookmark: NonNullable<Scene['cameraBookmarks']>[number], offset: -1 | 1, event: MouseEvent) {
  const menu = (event.currentTarget as HTMLElement).closest('details') as HTMLDetailsElement
  emit('bookmarkMove', bookmark.id, offset)
  await nextTick()
  menu.open = true
  menu.querySelector<HTMLButtonElement>(`[data-bookmark-move="${bookmark.id}:${offset}"]`)?.focus()
}
function applyBookmark(bookmark: NonNullable<Scene['cameraBookmarks']>[number]) {
  engine?.applyCamera(bookmark)
  emit('notice', '已应用相机书签：' + bookmark.name)
}
function updateBookmarkDescription(bookmark: NonNullable<Scene['cameraBookmarks']>[number], event: Event) {
  const value = (event.target as HTMLInputElement).value.trim()
  emit('bookmarkUpdate', bookmark.id, { description: value || undefined })
}
function updateBookmarkDwell(bookmark: NonNullable<Scene['cameraBookmarks']>[number], event: Event) {
  const input = event.target as HTMLInputElement
  const dwellSeconds = Math.min(60, Math.max(2, Math.round(input.valueAsNumber || storyDwellSeconds({}))))
  input.value = String(dwellSeconds)
  emit('bookmarkUpdate', bookmark.id, { dwellSeconds })
}
function focus() {
  engine?.focus(props.selected)
}
function align(floor: boolean) {
  const root = engine?.roots.get(props.selected)
  if (!root?.children.length) return
  const box = new Box3().setFromObject(root)
  const center = box.getCenter(new Vector3())
  const offset = floor ? new Vector3(0, -box.min.y, 0) : new Vector3(-center.x, 0, -center.z)
  const world = root.getWorldPosition(new Vector3()).add(offset)
  emit('move', { position: root.parent!.worldToLocal(world).toArray() })
}
function layout(operation: LayoutOperation) {
  try {
    const requested = selectionIds.value.filter((id) => props.nodes.find((node) => node.id === id)?.kind !== 'hotspot')
    const boxes = new Map<string, Box3>()
    for (const id of requested) {
      const root = engine?.roots.get(id)
      if (root?.children.length) boxes.set(id, new Box3().setFromObject(root))
    }
    if (boxes.size !== requested.length) throw Error('请等待所有选中模型载入后再布局')
    const changes = layoutSelection(props.nodes, boxes, operation)
    if (!changes.size) throw Error('父子对象同时选中时，请只保留一个层级')
    emit('layout', changes)
  } catch (error) {
    emit('notice', (error as Error).message)
  }
}
const standardViewLabels = { top: '顶视', front: '正视', side: '侧视', iso: '斜俯视' } as const
function standardView(kind: StandardViewKind) {
  if (!engine) return
  stopCruise()
  const visible = visibleSceneNodes(props.nodes)
  let candidates = visible
  if (viewScope.value === 'selection') {
    if (!selectionIds.value.length) {
      emit('notice', '请先选择要观察的对象')
      return
    }
    const selected = new Set(selectionIds.value)
    candidates = visible.filter(node => selected.has(node.id) || ancestors(node, visible).some(parent => selected.has(parent.id)))
    if (!candidates.length) {
      emit('notice', '选中对象当前不可见，请调整范围或显示对象')
      return
    }
  }
  const box = new Box3()
  let found = false
  for (const node of candidates) {
    const root = engine.roots.get(node.id)
    if (root?.children.length) {
      box.expandByObject(root)
      found = true
    }
  }
  if (candidates.length && (!found || box.isEmpty())) {
    emit('notice', '模型尚未载入，暂时无法适配标准视角')
    return
  }
  try {
    const bounds = found && !box.isEmpty() ? { min: box.min.toArray(), max: box.max.toArray() } : null
    const view = cameraForStandardView(kind, bounds, engine.camera.aspect, engine.camera.fov)
    engine.applyCamera(view)
    const scope = viewScope.value === 'selection' ? '选中对象' : '当前可见场景'
    emit('notice', standardViewLabels[kind] + ' · ' + scope + (view.fallback ? ' · 空场景默认范围' : ''))
  } catch (error) {
    emit('notice', (error as Error).message)
  }
}
function top() {
  standardView('top')
}
function locate(id: string) {
  stopCruise()
  engine?.focus(id)
}
defineExpose({
  assetState, renderState, focus, locate, standardView, stopCruise, currentCamera, prepare, projection, restoreProjection,
  fit: () => engine?.fit(),
  applyView: (state: Scene['defaultCamera']) => engine?.applyCamera(state),
})
</script>
<template>
  <section
    class="viewport"
    :data-render-state="renderState"
    :style="{ backgroundColor: environment?.background || (presentation ? '#050e17' : '#e9edf3') }"
    @pointerdown.once="emit('interact')"
    @wheel.passive.once="emit('interact')"
    @keydown.once="emit('interact')"
    @click.once="emit('interact')"
  >
    <div class="render" ref="host" @pointermove="hoverModel" @pointerleave="clearHover" @pointerdown="stopCruise" @wheel.passive="stopCruise"
      @dblclick="emit('doublePick',engine?.objectAt($event) || '',$event)" />
    <template v-if="presentation && !problem">
      <button v-for="{node,x,y,below,style} of callouts" :key="node.id"
        class="model-tag" :class="{below, 'layer-hover': hoverId===node.id}" :style="{left:x+'px',top:y+'px','--signal':layerColors?.[node.id],...style}"
        @pointerenter="$event.pointerType === 'mouse' && layerColors && emit('hover', node.id)" @pointerleave="clearHover" :aria-pressed="selected===node.id"
        :data-status="readings?.[node.id]?.status" :data-quality="readings?.[node.id]?.quality"
        @dblclick="emit('doublePick',node.id,$event)" @click="stopCruise();emit('pick',node.id)">
        <span>{{node.name}}</span>
        <b v-if="readings?.[node.id]?.quality === 'live' && readings[node.id].value != null" >{{captions?.[node.id]}}</b>
        <small v-else>{{labels[readings?.[node.id]?.quality ?? 'loading']}} · —</small>
      </button>
    </template>
    <div v-show="!storyActive" class="tools" ref="toolbar" @click.capture="($event.target as HTMLElement).closest('[data-cruise]') || stopCruise()" role="toolbar" aria-label="场景画布工具" focusgroup="toolbar wrap" :inert="!!problem">
      <slot />
      <template v-if="mode"
        ><i /><button title="吸附 · 0.1 米 / 15° / 0.1" :aria-pressed="snap" @click="snap = !snap">
          <Magnet />吸附
        </button>
        <button title="落地" :disabled="!selected || locked || !!problem" @click="align(true)">
          <ArrowDownToLine />落地
        </button>
        <button title="水平居中" :disabled="!selected || locked || !!problem" @click="align(false)">
          <AlignCenter /></button
      ></template>
      <i v-if="mode" /><button :title="presentation ? '聚焦' : '聚焦 · F'" aria-label="聚焦" @click="focus" :disabled="!selected || locked || !!problem">
        <Crosshair />
      </button>
      <button title="全景" @click="engine?.fit()"><Scan/></button>
      <details v-if="mode" class="standard-views" @keydown.esc.stop="closeBookmarks" @focusout="leaveBookmarks">
        <summary title="标准视角">标准视角</summary>
        <div class="standard-view-menu">
          <Choice compact label="观察范围" v-model="viewScope" :options="viewScopes" />
          <div class="standard-view-actions" role="group" aria-label="标准投影方向">
            <button type="button" title="+Y 顶视" :disabled="!!problem" @click="standardView('top')">顶视</button>
            <button type="button" title="+Z 正视" :disabled="!!problem" @click="standardView('front')">正视</button>
            <button type="button" title="+X 侧视" :disabled="!!problem" @click="standardView('side')">侧视</button>
            <button type="button" title="等轴斜俯视" :disabled="!!problem" @click="standardView('iso')">斜俯视</button>
          </div>
          <small>保持透视投影与 Y 向上，仅临时观察，不修改默认视角或书签。</small>
        </div>
      </details>
      <button v-else title="顶视图" @click="top" :disabled="!!problem"><PanelTop /></button>
      <button title="默认视角" @click="engine?.reset()" :disabled="!!problem"><House /></button>
      <button title="记住视角" aria-label="记住视角" v-if="mode" @click="saveCamera" :disabled="!!problem"><Camera /></button>
      <button title="保存相机书签" aria-label="保存相机书签" v-if="mode" @click="saveBookmark" :disabled="!!problem"><BookmarkPlus /></button>
      <template v-if="presentation">
        <i/>
        <button :aria-label="'画质 · '+qualityNames[quality]" title="切换画质" @click="cycleQuality">画质 · {{qualityNames[quality]}}</button>
        <button aria-label="减少动态" title="减少动态" :aria-pressed="reduceMotion" @click="reduceMotion=!reduceMotion">减少动态</button>
        <button data-cruise :aria-label="cruise?'暂停巡航':'开始巡航'" :disabled="reduceMotion" :title="reduceMotion?'关闭减少动态后可巡航':'环绕当前视点'" :aria-pressed="cruise" @click="cruise=!cruise">{{cruise?'暂停巡航':'开始巡航'}}</button>
      </template>
      <details v-if="mode || bookmarks?.length" class="bookmarks" @keydown.esc.stop="closeBookmarks" @focusout="leaveBookmarks">
        <summary title="相机书签">相机书签</summary>
        <div class="bookmark-list">
          <p v-if="!bookmarks?.length">尚未保存书签</p>
          <small v-if="mode && bookmarks?.length" class="bookmark-help">按顺序自动汇报 · 默认每站 5 秒</small>
          <div v-for="(bookmark, index) in bookmarks" :key="bookmark.id" class="bookmark-item">
            <div class="bookmark-row">
              <button :aria-label="bookmark.name" @click="applyBookmark(bookmark)"><span class="bookmark-order" aria-hidden="true">{{ index + 1 }}</span>{{ bookmark.name }}</button>
              <button v-if="mode" :data-bookmark-move="bookmark.id + ':-1'" :aria-label="'上移相机书签 ' + bookmark.name" :title="index===0?'已是第一站':'上移相机书签 ' + bookmark.name" :disabled="index===0" @click="reorderBookmark(bookmark, -1, $event)"><ArrowUp /></button>
              <button v-if="mode" :data-bookmark-move="bookmark.id + ':1'" :aria-label="'下移相机书签 ' + bookmark.name" :title="index===(bookmarks?.length??0)-1?'已是最后一站':'下移相机书签 ' + bookmark.name" :disabled="index===(bookmarks?.length??0)-1" @click="reorderBookmark(bookmark, 1, $event)"><ArrowDown /></button>
              <button v-if="mode" :aria-label="'删除相机书签 ' + bookmark.name" :title="'删除相机书签 ' + bookmark.name" @click="emit('bookmarkDelete', bookmark.id)"><X /></button>
            </div>
            <div v-if="mode" class="bookmark-config">
              <label>重点讲解（可选）<input type="text" :aria-label="'重点讲解 ' + bookmark.name" :value="bookmark.description ?? ''" maxlength="240" placeholder="本站的汇报重点" @change="updateBookmarkDescription(bookmark, $event)" /></label>
              <label>停留秒数<input type="number" :aria-label="'停留秒数 ' + bookmark.name" :value="storyDwellSeconds(bookmark)" min="2" max="60" step="1" @change="updateBookmarkDwell(bookmark, $event)" /></label>
            </div>
          </div>
        </div>
      </details>
    </div>
    <div v-if="mode && multiple" class="layout-tools">
      <span class="selection-summary">已选 {{ selectionIds.length }} 个对象</span>
      <Choice label="布局轴" compact v-model="layoutAxis" :options="([0,1,2] as const).map(i=>({value:i,label:axisNames[i]+' 轴'}))"/>
      <button v-for="edge in ['min', 'center', 'max'] as const" :key="edge" :aria-label="`对齐 ${axisNames[layoutAxis]} ${edge === 'min' ? '最小' : edge === 'center' ? '中心' : '最大'}`" @click="layout({ type: 'align', axis: layoutAxis, edge })">
        {{ edge === 'min' ? '最小边' : edge === 'center' ? '中心' : '最大边' }}
      </button>
      <button :aria-label="`等距分布 ${axisNames[layoutAxis]}`" :disabled="selectionIds.length < 3" @click="layout({ type: 'distribute', axis: layoutAxis })">等距分布</button>
      <small>Shift 范围选择 · Ctrl / ⌘ 追加</small>
    </div>
    <div class="tips" v-if="!nodes.length">
      <b>在画布中放置第一个模型</b>
      <p>从左侧导入 GLB，再选择「加入场景」</p>
    </div>
    <div v-if="problem" role="alert" class="problem render-problem">
      <span>{{ problem }}</span>
      <span class="render-recovery">
        <button v-if="renderState==='lost'" type="button" @click="recoverDisplay">恢复 3D 显示</button>
        <button type="button" @click="reloadDisplay">刷新并重试 3D</button>
      </span>
    </div>
    <div v-else-if="assetState!=='ready'" class="problem asset-status" :data-state="assetState" :role="failures?'alert':'status'">
      <span>{{assetStatus}}</span>
      <button v-if="failures" :disabled="retrying" @click="retryFailedAssets">{{retrying?'正在重试…':'重试失败模型'}}</button>
    </div>
    <p class="problem" v-if="placing">点击模型表面创建热点 · Esc 取消</p>
    <footer :data-render-state="renderState" :data-asset-state="assetState" :data-geometries="metrics.geometries" :data-textures="metrics.textures" :data-lod-meshes="metrics.lod" :data-visible-labels="metrics.labels" :data-attention-labels="metrics.attention" :data-selected-label="metrics.selected" :data-instanced="metrics.instanced">
      <span>已载入 {{ count }} / {{ nodes.length }}</span>
      <span v-if="assetState==='ready' && nodes.length" class="load-complete" role="status">模型加载完成</span>
      <button v-if="presentation" class="diagnostics-toggle" :aria-expanded="diagnostics" @click="diagnostics = !diagnostics">渲染诊断<span v-if="failures"> · 失败 {{ failures }}</span></button>
      <span v-if="!presentation || diagnostics" class="render-metrics">
        {{ presentation ? '' : '　 ·　' }}米 / Y 向上 · {{metrics.faces}} 面 · {{metrics.calls}} Draw Call · 失败 {{failures}} <span v-if="presentation"> · LOD {{metrics.lod}} · 标签 {{metrics.labels}} · 实例 {{metrics.instanced}}</span>
        <b v-if="metrics.calls>300||metrics.faces>300000">超过推荐预算</b>
      </span>
    </footer>
  </section>
</template>
