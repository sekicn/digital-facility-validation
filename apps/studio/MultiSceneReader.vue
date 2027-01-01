<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ArrowLeft, MapPin, MapPinOff, Search } from 'lucide-vue-next'
import { labels, type Readings } from '../../packages/data-contract'
import { pageScene, type PublicLocation, type PublicPage } from '../../packages/project-contract'
import { formatViewerValue, viewerStatusLabel } from './viewer-query'
import { sceneManifest, workReadings, type WorkManifest, type WorkSceneView } from './work-release'
import { buildMultiSceneAttention, filterMultiSceneDevices } from './multi-scene-attention'
import WorkStage from './WorkStage.vue'

const props = defineProps<{ doc:WorkManifest; values:Readings; status:string; prefix:string }>()
const emit = defineEmits<{ revoke:[] }>()
const pages = [props.doc.workPage!, ...(props.doc.additionalPages ?? [])]
const stage = ref<InstanceType<typeof WorkStage>>()
const directory = ref<HTMLElement>()
const current = shallowRef(props.doc)
const page = computed(() => current.value.workPage!)
const values = computed(() => workReadings(props.values,current.value.nodes))
const filter = ref('')
const attentionOnly = ref(false)
const selected = ref('')
const detail = ref('')
const devices = computed(() => buildMultiSceneAttention(props.doc, props.values, pages))
const matches = computed(() => filterMultiSceneDevices(devices.value, filter.value, attentionOnly.value))
const attentionCount = computed(() => devices.value.filter(item => item.event).length)
const active = computed(() => devices.value.find(item=>item.id===detail.value))
function select(id:string) {
  selected.value = id
  detail.value = current.value.nodes.find(node=>node.id===id)?.bindingId ?? ''
}
function snapshot() {
  return {
    pageId:page.value.id, selected:selected.value, detail:detail.value,
    filter:filter.value, attention:attentionOnly.value, scroll:directory.value?.scrollTop ?? 0, view:stage.value!.snapshot(),
  }
}
type Context = ReturnType<typeof snapshot>
type Intent = { page: PublicPage; location?:PublicLocation; back?:Context }
const history = shallowRef<Context[]>([])
const pending = shallowRef<Intent>()
const failed = shallowRef<Intent>()
const progress = ref('')
let request:AbortController | undefined
function cancel() {
  request?.abort()
  request = undefined
  pending.value = undefined
  failed.value = undefined
}
onBeforeUnmount(cancel)
function locate(id:string) {
  const item = devices.value.find(candidate=>candidate.id===id)
  if (item?.location && item.floor) {
    void navigate({page:item.floor,location:item.location})
  } else {
    cancel()
    selected.value = ''
    detail.value = id
  }
}
async function navigate(intent:Intent) {
  cancel()
  const from = snapshot()
  const {page:target,location,back} = intent
  const scene = pageScene(target)
  const controller = new AbortController()
  request = controller
  const signal = controller.signal
  pending.value = intent
  progress.value = '正在读取场景'
  try {
    const response = await fetch('/api/' + props.prefix + 'scene?scene=' + encodeURIComponent(scene), { signal })
    if (signal.aborted) return
    if (response.status === 401 || response.status === 403) return emit('revoke')
    if (!response.ok) throw Error('无法读取场景')
    const view: WorkSceneView = await response.json()
    if (signal.aborted) return
    const next = sceneManifest(target,view,props.doc.multiScene)
    const node = location?.nodeRef ?? back?.selected ?? ''
    if (node && !next.nodes.some(item=>item.id===node && (!location || item.bindingId===location.deviceRef)))
      throw Error('位置已失效')
    const sameScene = scene === current.value.sceneId
    if (!sameScene) {
      progress.value = '正在载入模型'
      await stage.value!.prepare(next.nodes,signal)
    }
    if (signal.aborted) return
    // History changes only at commit. A failed return can be retried from the same view.
    history.value = back ? history.value.slice(0,-1) : [...history.value.slice(-19),from]
    current.value = next
    filter.value = back?.filter ?? (sameScene ? filter.value : '')
    attentionOnly.value = back?.attention ?? (sameScene ? attentionOnly.value : false)
    await nextTick()
    if (signal.aborted) return
    selected.value = node
    detail.value = location?.deviceRef ?? back?.detail ?? ''
    await nextTick()
    if (signal.aborted) return
    if (directory.value) directory.value.scrollTop = back?.scroll ?? 0
    const camera = back?.view.camera ?? location?.camera
    const restore = back?.view ?? (camera ? {camera,scroll:0,panels:[],expanded:''} : undefined)
    stage.value?.restore(restore,location?.nodeRef)
  } catch {
    if (!signal.aborted) failed.value = intent
  } finally {
    if (request === controller) {
      request = undefined
      pending.value = undefined
    }
  }
}
function goBack() {
  const back = history.value.at(-1)
  const target = pages.find(item=>item.id===back?.pageId)
  if (target && back) void navigate({page:target,back})
}
</script>
<template>
  <nav class="work-pages" aria-label="作品页面">
    <button :disabled="!history.length" @click="goBack"><ArrowLeft/>返回</button>
    <button v-for="item in pages" :key="item.id" :aria-pressed="item.id===page.id"
      @click="item.id===page.id ? cancel() : navigate({page:item})">{{ item.name ?? item.id }}</button>
  </nav>
  <div class="floor-reader">
    <aside class="floor-directory">
      <button type="button" class="attention-toggle" :aria-pressed="attentionOnly" @click="attentionOnly = !attentionOnly">
        当前异常 <small>{{ attentionCount }}</small>
      </button>
      <h2>设备定位 <small>{{ matches.length }} / {{ devices.length }}</small></h2>
      <label><Search/><input type="search" v-model="filter" aria-label="筛选设备" placeholder="名称、授权编号或楼层"/></label>
      <div ref="directory" class="floor-list">
        <button v-for="item in matches" :key="item.id" :data-device="item.id" :aria-pressed="detail===item.id"
          @click="locate(item.id)">
          <span>{{ item.name }}</span><strong :class="{critical:item.reading.status==='critical'}">{{ item.measurement }}</strong>
          <span v-for="(issue,index) in item.event?.issues ?? []" :key="index" class="floor-issue" :data-status="issue.value.status" :data-quality="issue.value.quality">
            {{ issue.measurement }} · {{ issue.cause }}
          </span>
          <small><MapPin v-if="item.location"/><MapPinOff v-else/>{{ item.floor?.name ?? item.floor?.id ?? '位置未配置' }} · {{ item.id }}</small>
        </button>
        <p v-if="!matches.length">没有匹配的设备</p>
      </div>
      <section v-if="active" class="floor-detail" :data-detail="active.id">
        <strong>{{ active.name }} · {{ active.id }}</strong>
        <span v-if="!active.location">位置未配置</span>
        <span class="quality" :data-quality="active.reading.quality">{{ active.card.label }} · {{ labels[active.reading.quality] }} · {{ viewerStatusLabel(active.reading) }}</span>
        <b class="reading" :class="{critical:active.reading.status==='critical'}">{{ active.measurement }}</b>
        <span v-for="(field,index) in active.card.fields" :key="index">
          {{ field.label }} · {{ formatViewerValue(active.reading.fields?.[index]?.value ?? null,field.precision) }}
          {{ active.reading.fields?.[index]?.value == null ? '' : field.unit }}
        </span>
      </section>
    </aside>
    <WorkStage ref="stage" :page="page" :doc="current" :values="values" :selected="selected" :editing="false"
      multi-layout multi-scene :reader-status="status" :initial-camera="page.initialCamera" :prefix="'/api/'+prefix+'models/'" @select="select"/>
    <div v-if="pending" class="floor-status" role="status">
      <progress/> {{ progress }} · {{ pending.page.name ?? pending.page.id }}
      <button @click="cancel">取消</button>
    </div>
    <div v-else-if="failed" class="floor-status" role="alert">
      {{ failed.page.name ?? failed.page.id }} 加载失败，已保留当前视图
      <button @click="navigate(failed)">重试</button><button @click="cancel">关闭</button>
    </div>
  </div>
</template>
<style scoped>
.floor-reader { position:relative; flex:1; min-height:0; display:flex; background:#0c141f; color:#e6f2ff; }
.floor-directory { width:clamp(250px,18vw,344px); min-height:0; padding:16px; display:flex; flex-direction:column; gap:12px; background:#111c2a; border-right:1px solid #2d4054; }
h2,label { display:flex; align-items:center; gap:8px; margin:0; font-size:16px; }
h2 small { margin-left:auto; }
label { border:1px solid #31465b; border-radius:6px; padding:0 10px; background:#0b131e; }
label input { background:transparent; border:0; min-width:0; width:100%; color:inherit; }
small,.floor-detail span { font-size:13px; color:#a7bdd1; }
.floor-list { overflow:auto; min-height:0; }
.floor-list button { width:100%; height:auto; white-space:normal; display:grid; grid-template-columns:1fr auto; gap:6px; text-align:left; padding:12px; border-bottom:1px solid #24374a; }
.floor-list button[aria-pressed=true] { background:#17394e; box-shadow:inset 3px 0 #55d6f5; }
.floor-list small { grid-column:1/-1; }
.floor-issue { grid-column:1/-1; color:#b7c9d9; font-size:13px; }
.floor-issue[data-status=critical] { color:#ffa79f; }
.floor-issue[data-status=warning] { color:#f2c879; }
.attention-toggle { align-self:flex-start; display:flex; align-items:center; gap:8px; padding:7px 10px; border:1px solid #3b627c; border-radius:6px; background:#14283a; color:#bcecff; }
.attention-toggle[aria-pressed=true] { border-color:#62daed; background:#17394e; }
.attention-toggle small { margin-left:4px; }
.floor-list svg { margin-right:4px; vertical-align:middle; }
.floor-list strong,.floor-detail b { color:#90e5ff; }
.floor-directory .critical { color:#ffa79f; }
.floor-directory :is(small,span,strong) { overflow-wrap:anywhere; }
.floor-detail { display:grid; gap:8px; padding:14px; background:#19293c; border-radius:8px; overflow:auto; flex-shrink:0; max-height:40%; }
.floor-detail b { font-size:24px; }
.floor-status { position:absolute; z-index:10; top:12px; left:50%; transform:translateX(-50%); background:#1d3147; display:flex; gap:8px; align-items:center; padding:10px 16px; border:1px solid #43899c; border-radius:8px; box-shadow:0 6px 28px #0006; max-width:95%; overflow-wrap:anywhere; }
progress { width:56px; accent-color:#62daed; }
@media(max-width:768px) {
  .floor-reader { flex-direction:column; }
  .floor-directory { width:100%; padding:8px 12px; gap:6px; max-height:43%; }
  h2 { display:none; }
  .floor-list { max-height:138px; }
  .floor-list button { padding:8px 12px; }
  .floor-detail { padding:8px; grid-template-columns:1fr auto; font-size:13px; gap:4px; }
  .floor-detail b { font-size:16px; }
  .floor-status { width:95%; font-size:13px; }
}
</style>
