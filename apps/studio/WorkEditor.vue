<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ArrowLeft, Box, ChartColumn, PanelLeft, PanelBottom, PanelRight, PanelsTopLeft, Play, Undo2, Redo2, Save, Upload, Eye, EyeOff, Layers } from 'lucide-vue-next'
import { activePage, compileProject, position, templateIds, widgetModule, type ProjectDocument, type ProjectModule, type ProjectWidget, type TemplateId } from '../../packages/project-contract'
import type { Scene } from '../../packages/scene-contract'
import { viewerScene } from '../../packages/scene-contract/visibility'
import { api } from './api'
import { arrange, moduleNames, newWork, templateNames, titleOf } from './work-layout'
import Choice from './Choice.vue'
import MultiChoice from './MultiChoice.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import WorkProperties from './WorkProperties.vue'
import Viewer from './Viewer.vue'
import './work.css'

const props = defineProps<{ scene: Scene; selected: string; owner: boolean }>()
const emit = defineEmits<{ exit: [] }>()
const templates = { overlay: PanelsTopLeft, columns: PanelLeft, bottom: PanelBottom, side: PanelRight }
const scene = viewerScene(props.scene)
const devices = scene.bindings.map(b => ({ id: b.deviceInstanceId, name: b.title + ' · ' + b.externalDeviceId }))
const bindings = Object.fromEntries(scene.bindings.map(b => [b.id, b.deviceInstanceId]))
const access = {
  scenes: { [scene.sceneId]: scene.sceneId },
  devices: Object.fromEntries(devices.map(d => [d.id, d.id])),
}
type Work = { id: string; document: ProjectDocument }
type Listing = { id: string; revision: number; page: string }
const listings = ref<Listing[]>([])
const workId = ref('')
const documentState = shallowRef(newWork(scene.sceneId))
const page = computed(() => documentState.value.page)
const saved = ref('')
const dirty = computed(() => saved.value !== JSON.stringify(page.value))
const undoStack = shallowRef<ProjectDocument[]>([])
const redoStack = shallowRef<ProjectDocument[]>([])
const selectedId = ref('metrics')
const selectedWidget = computed(() => page.value.widgets.find(w => w.id === selectedId.value))
const previewId = ref('')
const trying = ref(false)
const confirmDialog = ref<InstanceType<typeof ConfirmDialog>>()
const releaseDialog = ref<HTMLDialogElement>()
const audience = ref<string[]>([])
const link = ref('')
const busy = ref(false)
const error = ref('')
const cacheKey = 'studio:work:' + scene.sceneId
let disposed = false

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await task() }
  catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}

function change(next: ProjectDocument) {
  error.value = ''
  try {
    compileProject(next, access)
    if (JSON.stringify(next.page) === JSON.stringify(page.value)) return
    undoStack.value = [...undoStack.value.slice(-49), documentState.value]
    redoStack.value = []
    documentState.value = next
  } catch (e) { error.value = (e as Error).message }
}
function patch(id: string, updates: Partial<ProjectWidget>) {
  const widgets = page.value.widgets.map(widget => widget.id === id ? { ...widget, ...updates } : widget)
  change({ ...documentState.value, page: { ...page.value, widgets } })
}
function historyStep(redo = false) {
  const from = redo ? redoStack : undoStack
  const to = redo ? undoStack : redoStack
  const previous = from.value.at(-1)
  if (!previous || busy.value || trying.value) return
  to.value = [...to.value, documentState.value]
  from.value = from.value.slice(0,-1)
  documentState.value = { ...previous, revision: documentState.value.revision }
  error.value = ''
}
function frameText(widget: ProjectWidget) {
  const box = widget.frame
  if (!box) return '默认位置'
  const { left, top } = position(box)
  return '(' + left + ', ' + top + ') ' + box.width + '×' + box.height + ' · 层 ' + box.z
}
async function apply(id: TemplateId) {
  const next = arrange(documentState.value, id)
  const lines = next.page.widgets.flatMap((widget, i) => {
    const old = page.value.widgets[i]
    return JSON.stringify(old.frame) === JSON.stringify(widget.frame) ? [] :
      [titleOf(widget) + '\n' + frameText(old) + ' → ' + frameText(widget)]
  })
  if (await confirmDialog.value!.open({
    title: '布局差异 · ' + templateNames[id] + ' v1',
    description: (lines.join('\n\n') || '位置和尺寸一致') + '\n\n保留标题、绑定和交互。应用后可撤销。',
    confirmText: '应用模板',
  })) change(next)
}
function suspended(module: ProjectModule) { return page.value.suspended?.includes(module) ?? false }
async function toggleModule(module: ProjectModule) {
  const paused = page.value.suspended ?? []
  const resume = suspended(module)
  const next = { ...page.value, suspended: resume ? paused.filter(m => m !== module) : [...paused,module] }
  const affected = page.value.widgets.filter(w => widgetModule(w) === module).map(titleOf)
  const steps = (value: typeof page.value) => activePage(value).rules.reduce((sum, rule) => sum + rule.do.length, 0)
  const verb = resume ? '启用' : '挂起'
  if (await confirmDialog.value!.open({
    title: verb + moduleNames[module] + '？',
    description: '影响组件 · ' + affected.join('、') + '\n生效动作 ' + steps(page.value) + ' → ' + steps(next) +
      '\n挂起期间保留组件 ID、配置及关联规则，预览和发布隐藏这些组件。',
    confirmText: '确认' + verb,
  })) change({ ...documentState.value, page: next })
}
function toggleRule(index: number) {
  const rules = page.value.rules.map((rule,i) => index === i ? { ...rule, disabled: !rule.disabled } : rule)
  change({ ...documentState.value, page: { ...page.value, rules } })
}
async function mayLeave() {
  return !dirty.value || await confirmDialog.value!.open({title:'放弃未保存的作品改动？',confirmText:'放弃改动',danger:true})
}
async function load(id: string) {
  const work = id ? await api<Work>('manage/works/' + id) : { id, document: newWork(scene.sceneId) }
  if (!work.document.page.widgets.some(widget => widget.sceneRef === scene.sceneId)) throw Error('作品场景已变更')
  if (!work.document.page.template) {
    if (!await confirmDialog.value!.open({ title:'为已有作品套用全屏浮层 v1？',
      description:'将为已有组件增加位置、尺寸和层级。保留页面、绑定和交互，保存后才会更新草稿。',confirmText:'开始编排' })) return
  }
  documentState.value = work.document.page.template ? work.document : arrange(work.document,'overlay')
  workId.value = id
  saved.value = JSON.stringify(work.document.page)
  undoStack.value = []
  redoStack.value = []
  selectedId.value = page.value.widgets.find(w => w.type === 'metric@1')?.id ?? page.value.widgets[0].id
  localStorage.setItem(cacheKey,id)
}
async function save() {
  compileProject(documentState.value, access)
  const id = workId.value
  const result = await api<Work>('manage/works' + (id ? '/' + id : ''), id ? 'PUT' : 'POST',
    { document: documentState.value, revision: documentState.value.revision })
  documentState.value = result.document
  workId.value = result.id
  saved.value = JSON.stringify(page.value)
  localStorage.setItem(cacheKey,result.id)
  listings.value = [{id:result.id,page:page.value.id,revision:result.document.revision!}, ...listings.value.filter(w => w.id !== result.id)]
}
function openRelease() {
  audience.value = []
  link.value = ''
  releaseDialog.value!.showModal()
}
async function publish() {
  const granted = Object.fromEntries(audience.value.map((id,i) => [id,'device-' + (i+1)]))
  const fields = Object.fromEntries(audience.value.map(id => [id,['value']]))
  const result = await api<{id:string;token:string}>('manage/works/' + workId.value + '/releases','POST',{
    revision: documentState.value.revision, days: 1,
    audience: { scenes: { [scene.sceneId]:'scene-1' }, devices:granted, fields },
  })
  link.value = location.origin + '/?work=' + result.id + '#' + result.token
}
function keys(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return
  if (trying.value && event.key === 'Escape') trying.value = false
  if (!(event.ctrlKey || event.metaKey) || trying.value || event.target instanceof HTMLInputElement) return
  const key = event.key.toLowerCase()
  if (!['s','y','z'].includes(key)) return
  event.preventDefault()
  if (key === 's') void run(save)
  else historyStep(key === 'y' || event.shiftKey)
}
function leave(event: BeforeUnloadEvent) { if (dirty.value) event.preventDefault() }
onMounted(() => {
  window.addEventListener('beforeunload', leave)
  window.addEventListener('keydown', keys)
  void run(async () => {
    listings.value = await api('manage/works?scene=' + encodeURIComponent(scene.sceneId))
    const last = localStorage.getItem(cacheKey)
    const id = listings.value.find(w => w.id === last)?.id ?? (last === '' ? '' : listings.value.find(w => w.page === 'overview')?.id)
    await load(id ?? '')
    const preview = await api<{id:string}>('manage/previews','POST',props.scene)
    if (disposed) await api('manage/previews/' + preview.id,'DELETE')
    else previewId.value = preview.id
  })
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', leave)
  window.removeEventListener('keydown', keys)
  if (previewId.value) void api('manage/previews/' + previewId.value,'DELETE').catch(() => {})
})
</script>
<template>
  <header class="work-header">
    <button :disabled="busy" @click="mayLeave().then(ok=>ok && emit('exit'))"><ArrowLeft/>场景</button><i/>
    <strong><Layers/>作品编排</strong>
    <span>{{ scene.name }}　/　{{ page.id }}</span>
    <small class="save-state" :class="{pending: dirty}">{{ busy ? '处理中…' : dirty ? '尚未保存' : workId ? '已保存 · r' + documentState.revision : '新作品' }}</small>
    <span class="grow"/>
    <button aria-label="撤销" title="撤销 Ctrl Z" :disabled="busy || trying || !undoStack.length" @click="historyStep()"><Undo2/>撤销</button>
    <button aria-label="重做" title="重做 Ctrl Y" :disabled="busy || trying || !redoStack.length" @click="historyStep(true)"><Redo2/>重做</button>
    <button :disabled="busy || trying" @click="run(save)"><Save/>保存</button>
    <button class="outline" :disabled="busy || !previewId" @click="trying=!trying"><Play/>{{ trying ? '退出预览' : '预览' }}</button>
    <button v-if="owner" class="primary" :disabled="busy || dirty || !workId" title="请先保存作品" @click="openRelease"><Upload/>发布</button>
  </header>
  <div v-if="error && !releaseDialog?.open" class="work-warning" role="alert">{{ error }}</div>
  <div class="work-body" :class="{trying}" :inert="busy">
    <div v-if="!trying" class="work-panel">
      <div class="work-group">
        <Choice label="当前作品" :model-value="workId" :options="[{value:'',label:'新建作品'}, ...listings.map(w=>({value:w.id,label:w.page+' · '+w.id.slice(0,8)}))]"
          @update:model-value="id=>run(async()=>{if(await mayLeave()) await load(id)})"/>
      </div>
      <div class="work-group">
        <h3>布局模板</h3>
        <button v-for="id in templateIds" :key="id" :aria-pressed="page.template?.id===id" @click="apply(id)">
          <component :is="templates[id]"/>{{ templateNames[id] }}<small v-if="page.template?.id===id">v1</small>
        </button>
      </div>
      <div class="work-group">
        <h3>模块</h3>
        <template v-for="module in documentState.modules" :key="module">
          <button v-if="module!=='space'" :aria-label="(suspended(module)?'启用':'挂起')+moduleNames[module]" @click="toggleModule(module)">
            <component :is="suspended(module)?EyeOff:Eye"/>{{ moduleNames[module] }}<small>{{ suspended(module)?'已挂起':'启用中' }}</small>
          </button>
          <div v-else class="row"><Box/>三维空间<small>页面必需</small></div>
        </template>
      </div>
      <div class="work-group">
        <h3>页面组件</h3>
        <button v-for="item in page.widgets" :key="item.id" :aria-pressed="selectedId===item.id" @click="selectedId=item.id">
          <component :is="item.sceneRef?Box:ChartColumn"/>{{ titleOf(item) }}<small>{{ suspended(widgetModule(item))?'挂起':item.frame?.z }}</small>
        </button>
      </div>
    </div>
    <div class="work-center">
      <div v-if="!trying" class="work-ruler"><span>{{ templateNames[page.template!.id] }} · v1</span><span>1920 × 1080　网格 8　吸附 6 px</span></div>
      <Viewer v-if="previewId" :id="previewId" preview :layout="page" :editing="!trying" :widget-id="selectedId"
        :bindings="bindings" :initial-selection="props.selected" @choose="selectedId=$event" @move-widget="(id,frame)=>patch(id,{frame})"/>
      <div v-if="!trying" class="work-ruler"><span>拖动标题调整位置 · 单击选择 · 双击查看详情</span><span>{{ devices.length }} 台已绑定</span></div>
    </div>
    <WorkProperties v-if="!trying && selectedWidget" :widget="selectedWidget" :page="page" :devices="devices" :scene="scene.name"
      @patch="patch(selectedId,$event)" @toggle="toggleRule" @try="trying=true"/>
  </div>
  <ConfirmDialog ref="confirmDialog"/>
  <dialog class="app-dialog" ref="releaseDialog" @close="link='';error=''">
    <h2>发布作品 · r{{ documentState.revision }}</h2>
    <template v-if="!link">
      <p>只读访问 1 天。仅授权所选设备的可见模型和主指标。</p>
      <MultiChoice label="授权设备" :options="devices" v-model="audience"/>
      <div role="alert" class="work-warning" v-if="error">{{ error }}</div>
      <div class="dialog-actions"><button @click="releaseDialog?.close()">取消</button>
        <button class="primary" :disabled="busy || !audience.length" @click="run(publish)">确认发布</button></div>
    </template>
    <template v-else><a :href="link" target="_blank" rel="noopener">打开只读作品</a>
      <input aria-label="分享链接" :value="link" readonly @focus="($event.target as HTMLInputElement).select()"/>
      <button @click="releaseDialog?.close()">关闭</button></template>
  </dialog>
</template>
