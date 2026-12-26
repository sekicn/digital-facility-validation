<script setup lang="ts">
import Choice from './Choice.vue'
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { createEngine, type Engine } from '../../packages/scene-engine'
import { layoutSelection, type LayoutOperation } from '../../packages/scene-engine/layout'
import type { Model, Scene } from '../../packages/scene-contract'
import type { Readings } from '../../packages/data-contract'
import {
  Crosshair, Scan,
  House,
  Camera,
  ArrowDownToLine,
  AlignCenter,
  PanelTop,
  Magnet,
  BookmarkPlus,
  X,
} from 'lucide-vue-next'
import { Box3, Vector3 } from 'three'
import type { Mode, mountGizmo } from './gizmo'
import { mountToolbar } from './toolbar'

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
}>()
const emit = defineEmits<{
  pick: [id: string, additive?: boolean]
  surface:[id:string,point:Model['position']]
  failure:[message:string]
  move: [value: Partial<Model>]
  layout: [value: ReadonlyMap<string, Model['position']>]
  camera: [value: Scene['defaultCamera']]
  bookmarkSave: [value: Scene['defaultCamera']]
  bookmarkDelete: [id: string]
  notice: [message: string]
}>()
const metrics=ref({faces:0,calls:0,geometries:0,textures:0,lod:0,labels:0,attention:0,selected:false,instanced:0})
const failures=ref(0)
const failedAssets=new Map<string,string>()
const snap = ref(true)
const host = ref<HTMLElement>()
const toolbar = ref<HTMLElement>()
const problem = ref('')
const assetProblem = ref('')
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
 const messages=[...failedAssets.values()]
 assetProblem.value=messages[messages.length-1]??''
}
function fail(msg:string,assetVersionId?:string){
 if(assetVersionId){failedAssets.set(assetVersionId,msg);recount()}
 else problem.value=msg
 emit('failure',msg)
}
function sync() {
  recount()
  engine?.sync(props.nodes)
  engine?.select(selectionIds.value)
  engine?.environment(props.environment)
  gizmo?.select(props.locked||props.placing||!props.mode||multiple.value?'':props.selected,props.mode??'select',snap.value)
}
watch(() => [props.nodes, props.selected, props.selection, props.mode, snap.value,props.environment,props.locked,props.placing], sync, { deep: true })
watch(
  () => [count.value, props.readings, props.selected, props.selection],
  () => {
    for (const [id, r] of Object.entries(props.readings ?? {})) {
      engine?.mark(id, r.quality==='live'&&r.status === 'critical' ? 0xff5f6d : r.quality==='live'&&r.status === 'warning' ? 0xf2b756 : r.quality==='live'&&r.status === 'normal' ? 0x49e6ae : 0x7891a5)
    }
    engine?.density(Object.entries(props.readings??{}).map(([id,reading])=>({id,attention:reading.quality!=='live'||reading.status!=='normal',distance:0})))
  },
  { deep: true },
)
onMounted(async () => {
  unmountToolbar = mountToolbar(toolbar.value!)
  try {
    engine = createEngine(
      host.value!,
      props.camera,
      (id) => props.prefix + id + (props.assetSuffix ?? ''),
      (id, additive) => emit('pick', id, additive),
      fail,
      (n) => (count.value = n),
      (id,pos)=>{if(!props.placing)return false;emit('surface',id,pos);return true},
      (faces,calls,geometries,textures,optimization)=>{metrics.value={faces,calls,geometries,textures,...optimization}},
      {presentation:props.presentation},
    )
    sync()
    if (props.mode) {
      const module = await import('./gizmo')
      if (!engine) return
      gizmo = module.mountGizmo(engine, (value) => emit('move', value))
      sync()
    }
  } catch {
    fail('三维初始化失败，画布工具不可用，请使用对象列表和数值属性。')
  }
})
onBeforeUnmount(() => {
  unmountToolbar()
  gizmo?.dispose()
  engine?.dispose()
  engine = undefined
})
function currentCamera() {
  return engine ? { eye: engine.camera.position.toArray(), target: engine.controls.target.toArray() } : undefined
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
function applyBookmark(bookmark: NonNullable<Scene['cameraBookmarks']>[number]) {
  engine?.applyCamera(bookmark)
  emit('notice', '已应用相机书签：' + bookmark.name)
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
function top() {
  if (!engine) return
  const { camera, controls } = engine
  camera.position.copy(controls.target).add(new Vector3(0, 12, 0.001))
  controls.update()
}
defineExpose({ focus })
</script>
<template>
  <section class="viewport">
    <div class="render" ref="host" />
    <div class="tools" ref="toolbar" role="toolbar" aria-label="场景画布工具" focusgroup="toolbar wrap" :inert="!!problem">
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
      <i /><button title="聚焦 · F" aria-label="聚焦" @click="focus" :disabled="!selected || locked || !!problem">
        <Crosshair />
      </button>
      <button title="全景" @click="engine?.fit()"><Scan/></button><button title="顶视图" @click="top" :disabled="!!problem"><PanelTop /></button>
      <button title="默认视角" @click="engine?.reset()" :disabled="!!problem"><House /></button>
      <button title="记住视角" aria-label="记住视角" v-if="mode" @click="saveCamera" :disabled="!!problem"><Camera /></button>
      <button title="保存相机书签" aria-label="保存相机书签" v-if="mode" @click="saveBookmark" :disabled="!!problem"><BookmarkPlus /></button>
      <details v-if="mode || bookmarks?.length" class="bookmarks" @keydown.esc.stop="closeBookmarks" @focusout="leaveBookmarks">
        <summary title="相机书签">相机书签</summary>
        <div class="bookmark-list">
          <p v-if="!bookmarks?.length">尚未保存书签</p>
          <div v-for="bookmark in bookmarks" :key="bookmark.id" class="bookmark-row">
            <button @click="applyBookmark(bookmark)">{{ bookmark.name }}</button>
            <button v-if="mode" :aria-label="'删除相机书签 ' + bookmark.name" :title="'删除相机书签 ' + bookmark.name" @click="emit('bookmarkDelete', bookmark.id)"><X /></button>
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
    <p v-if="problem || assetProblem" role="alert" class="problem">{{ problem || assetProblem }}</p>
    <p class="problem" v-if="placing">点击模型表面创建热点 · Esc 取消</p>
    <footer :data-geometries="metrics.geometries" :data-textures="metrics.textures" :data-lod-meshes="metrics.lod" :data-visible-labels="metrics.labels" :data-attention-labels="metrics.attention" :data-selected-label="metrics.selected" :data-instanced="metrics.instanced">
      已载入 {{ count }} / {{ nodes.length }}　 ·　米 / Y 向上 · {{metrics.faces}} 面 · {{metrics.calls}} Draw Call · 失败 {{failures}} <span v-if="presentation"> · LOD {{metrics.lod}} · 标签 {{metrics.labels}} · 实例 {{metrics.instanced}}</span> <b v-if="metrics.calls>300||metrics.faces>300000">超过推荐预算</b>
    </footer>
  </section>
</template>
