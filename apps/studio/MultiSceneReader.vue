<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ChevronLeft, ChevronRight, ClipboardList, Download, MapPin, MapPinOff, Search } from 'lucide-vue-next'
import { labels, type Readings } from '../../packages/data-contract'
import { pageScene, type PublicLocation, type PublicPage } from '../../packages/project-contract'
import { formatViewerValue, viewerStatusLabel } from './viewer-query'
import { sceneManifest, workReadings, type WorkManifest, type WorkSceneView } from './work-release'
import { buildMultiSceneAttention, buildMultiSceneInspection, filterMultiSceneDevices } from './multi-scene-attention'
import { inspectionIndex } from './inspection'
import { inspectionExportScope } from './work-inspection-download'
import { projectAlertEventView, alertQualityLabel, alertSeverityLabel } from './alert-events-view'
import { formatLedgerTime } from './device-ledger'
import WorkStage from './WorkStage.vue'
import Choice from './Choice.vue'
import HistoryTrend from './HistoryTrend.vue'
import { buildHistoryQuery, historyMetricOptions, type HistoryAggregation, type HistoryBody, type HistoryRange } from './history-view'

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
const trendAllowed = ref(false)
const trendOpen = ref(false)
const trendDevice = ref('')
const trendMetric = ref('')
const trendRange = ref<HistoryRange>('4h')
const trendZone = ref('Asia/Shanghai')
const trendInterval = ref('3600')
const trendAggregation = ref<HistoryAggregation>('avg')
const trendData = shallowRef<HistoryBody>()
const trendLoading = ref(false)
const trendError = ref('')
const trendDialog = ref<HTMLDialogElement>()
const trendDevices = computed(() => devices.value.filter(item => historyMetricOptions(item.card).length))
const trendDeviceItem = computed(() => trendDevices.value.find(item => item.id === trendDevice.value))
const trendMetrics = computed(() => trendDeviceItem.value ? historyMetricOptions(trendDeviceItem.value.card) : [])
const activeTrendMetrics = computed(() => active.value ? historyMetricOptions(active.value.card) : [])
let trendRequest:AbortController | undefined
let trendGeneration = 0
let trendCapabilityRequest:AbortController | undefined
const alertAllowed = ref(false)
const alertData = ref<Parameters<typeof projectAlertEventView>[0]>()
const alertView = computed(() => alertData.value ? projectAlertEventView(alertData.value, devices.value, filter.value) : undefined)
const alertEvents = computed(() => alertView.value?.events ?? [])
const alertSources = computed(() => alertView.value?.sources ?? [])
const alertStatus = computed(() => alertView.value?.status ?? 'live')
const alertEventCount = computed(() => alertView.value?.eventCount ?? 0)
const alertDeviceCount = computed(() => alertView.value?.deviceCount ?? 0)
const alertLoading = ref(false)
const alertError = ref('')
let alertRequest:AbortController | undefined
let alertGeneration = 0
let alertTimer = 0
const alertMessage = computed(() => ({
  live:'', stale:'已保留已验证活动事件，当前同步过期', unavailable:'上游未提供活动事件', empty:'当前无活动事件',
}[alertStatus.value]))
const exportAllowed = ref(false)
const exportCapabilityPending = ref(true)
const exportLoading = ref(false)
const exportMessage = ref('')
const exportError = ref(false)
let capabilityRequest:AbortController | undefined
let exportRequest:AbortController | undefined
let exportGeneration = 0
function select(id:string) {
  selected.value = id
  detail.value = current.value.nodes.find(node=>node.id===id)?.bindingId ?? ''
}
function snapshot() {
  return {
    pageId:page.value.id, selected:selected.value, detail:detail.value,
    filter:filter.value, attention:attentionOnly.value, scroll:directory.value?.scrollTop ?? 0,
    alertScroll:document.querySelector('.alert-list')?.scrollTop ?? 0, view:stage.value!.snapshot(),
  }
}
type Context = ReturnType<typeof snapshot>
type Intent = { page: PublicPage; location?:PublicLocation; back?:Context; restoreHistory?:Context[]; inspectionDevice?:string }
const history = shallowRef<Context[]>([])
const inspectionActive = ref(false)
const inspectionId = ref('')
const inspectionLastIndex = ref(0)
const inspectionInterrupted = ref(false)
const inspectionOrigin = shallowRef<{ context:Context; history:Context[] }>()
const inspectionQueue = computed(() => buildMultiSceneInspection(devices.value))
const inspectionCurrent = computed(() => devices.value.find(item => item.id === inspectionId.value))
const inspectionCurrentIndex = computed(() => inspectionInterrupted.value ? -1 : inspectionQueue.value.findIndex(item => item.id === inspectionId.value))
const inspectionIssue = computed(() => inspectionCurrentIndex.value >= 0 ? inspectionQueue.value[inspectionCurrentIndex.value]?.event?.issues[0] : undefined)
watch(inspectionQueue, queue => {
  if (!inspectionActive.value || !inspectionId.value) return
  const index = queue.findIndex(item => item.id === inspectionId.value)
  if (index >= 0) {
    inspectionLastIndex.value = index
    return
  }
  inspectionInterrupted.value = true
  inspectionLastIndex.value = Math.min(inspectionLastIndex.value, Math.max(0, queue.length - 1))
})
const pending = shallowRef<Intent>()
const failed = shallowRef<Intent>()
const progress = ref('')
let request:AbortController | undefined
function invalidateExport() {
  exportGeneration++
  exportRequest?.abort()
  exportRequest = undefined
  exportLoading.value = false
  exportMessage.value = ''
  exportError.value = false
}
function cancel() {
  closeTrend()
  trendCapabilityRequest?.abort()
  trendCapabilityRequest = undefined
  alertGeneration++
  alertRequest?.abort()
  alertRequest = undefined
  alertLoading.value = false
  request?.abort()
  request = undefined
  pending.value = undefined
  failed.value = undefined
  invalidateExport()
}
watch([filter,attentionOnly,detail,inspectionId], invalidateExport)
onBeforeUnmount(() => {
  capabilityRequest?.abort()
  cancel()
})
async function loadAlertEvents() {
  const generation = ++alertGeneration
  const controller = new AbortController()
  alertRequest?.abort()
  alertRequest = controller
  alertLoading.value = true
  alertError.value = ''
  try {
    const capability = await fetch('/api/' + props.prefix + 'alert-events/capability', { signal:controller.signal })
    if (generation !== alertGeneration) return
    if (capability.status === 401 || capability.status === 403) {
      alertAllowed.value = false
      alertData.value = undefined
      return emit('revoke')
    }
    if (!capability.ok) throw Error('capability')
    const access = await capability.json()
    if (generation !== alertGeneration) return
    if (!access.available) {
      alertAllowed.value = false
      alertData.value = undefined
      return
    }
    const response = await fetch('/api/' + props.prefix + 'alert-events', { signal:controller.signal })
    if (generation !== alertGeneration) return
    if (response.status === 401 || response.status === 403) {
      alertAllowed.value = false
      alertData.value = undefined
      return emit('revoke')
    }
    if (response.status === 409) {
      alertError.value = '活动事件已更新，请重试'
      return
    }
    if (response.status === 502) {
      alertError.value = '活动事件契约暂不可用'
      return
    }
    if (!response.ok) throw Error('alert-events')
    const body = await response.json()
    if (generation !== alertGeneration) return
    alertAllowed.value = true
    alertData.value = body
  } catch {
    if (generation === alertGeneration && !controller.signal.aborted && alertAllowed.value) {
      alertError.value = '活动事件刷新失败，已保留上次成功截面'
    }
  } finally {
    if (generation === alertGeneration) {
      alertLoading.value = false
      alertRequest = undefined
    }
  }
}
async function loadExportCapability() {
  const controller = new AbortController()
  capabilityRequest = controller
  try {
    const response = await fetch('/api/' + props.prefix + 'capabilities', { signal:controller.signal })
    if (response.status === 401 || response.status === 403) {
      exportAllowed.value = false
      return emit('revoke')
    }
    if (!response.ok) throw Error('capability')
    const body = await response.json()
    if (controller.signal.aborted) return
    exportAllowed.value = body.inspectionExport === true
  } catch {
    if (!controller.signal.aborted) {
      exportAllowed.value = false
      exportError.value = true
      exportMessage.value = '导出权限暂不可用，请刷新重试'
    }
  } finally {
    if (capabilityRequest === controller) {
      capabilityRequest = undefined
      exportCapabilityPending.value = false
    }
  }
}
async function downloadExport() {
  if (!exportAllowed.value || exportLoading.value || (inspectionActive.value && !inspectionCurrent.value)) return
  const generation = ++exportGeneration
  const controller = new AbortController()
  exportRequest = controller
  exportLoading.value = true
  exportError.value = false
  exportMessage.value = '正在生成当前授权截面…'
  try {
    const scope = inspectionExportScope({ query:filter.value, device:inspectionActive.value ? inspectionCurrent.value?.id : '' })
    const response = await fetch('/api/' + props.prefix + 'inspection-export.csv' + (scope ? '?' + scope : ''), { signal:controller.signal })
    if (generation !== exportGeneration) return
    if (response.status === 401 || response.status === 403) {
      exportAllowed.value = false
      return emit('revoke')
    }
    if (!response.ok) throw Error('export')
    const bytes = await response.arrayBuffer()
    if (generation !== exportGeneration) return
    const empty = new TextDecoder().decode(bytes).includes('"异常对象数","0"')
    const url = URL.createObjectURL(new Blob([bytes], { type:'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'inspection-current.csv'
    link.hidden = true
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    exportMessage.value = empty ? '当前范围无异常，已下载空截面' : '已下载当前授权截面'
  } catch {
    if (generation === exportGeneration && !controller.signal.aborted) {
      exportError.value = true
      exportMessage.value = '导出失败，请重试'
    }
  } finally {
    if (generation === exportGeneration) {
      exportLoading.value = false
      exportRequest = undefined
    }
  }
}
function closeTrend() {
  trendGeneration++
  trendRequest?.abort()
  trendRequest = undefined
  trendLoading.value = false
  trendData.value = undefined
  trendError.value = ''
  trendOpen.value = false
  trendDialog.value?.close()
}
async function loadTrendCapability() {
  const controller = new AbortController()
  trendCapabilityRequest = controller
  try {
    const response = await fetch('/api/' + props.prefix + 'history/capability', { signal:controller.signal })
    if (response.status === 401 || response.status === 403) {
      trendAllowed.value = false
      return emit('revoke')
    }
    if (!response.ok) throw Error('history-capability')
    const access = await response.json()
    if (!controller.signal.aborted) trendAllowed.value = access.available === true
  } catch {
    if (!controller.signal.aborted) trendAllowed.value = false
  } finally {
    if (trendCapabilityRequest === controller) trendCapabilityRequest = undefined
  }
}
async function openTrend(id:string) {
  await loadTrendCapability()
  if (!trendAllowed.value) return
  const device = devices.value.find(item => item.id === id)
  if (!device) return
  const metrics = historyMetricOptions(device.card)
  if (!metrics.length) return
  trendDevice.value = id
  trendMetric.value = metrics[0].value
  trendOpen.value = true
  trendDialog.value!.showModal()
  void loadTrend()
}
async function loadTrend() {
  if (!trendOpen.value || !trendDevice.value || !trendMetric.value) return
  const generation = ++trendGeneration
  trendRequest?.abort()
  const controller = new AbortController()
  trendRequest = controller
  trendData.value = undefined
  trendError.value = ''
  trendLoading.value = true
  try {
    const query = buildHistoryQuery({
      device:trendDevice.value, metric:trendMetric.value, range:trendRange.value, now:Date.now(),
      timeZone:trendZone.value, intervalSeconds:trendInterval.value, aggregation:trendAggregation.value,
    })
    const response = await fetch('/api/' + props.prefix + 'history?' + new URLSearchParams(query), { signal:controller.signal })
    if (generation !== trendGeneration) return
    if (response.status === 401 || response.status === 403) {
      trendAllowed.value = false
      closeTrend()
      return emit('revoke')
    }
    if (!response.ok) throw Error(response.status === 409 ? '历史查询已更新，请重试' : response.status === 502 ? '历史数据契约无效' : '历史读取失败，请重试')
    const body:HistoryBody = await response.json()
    if (generation !== trendGeneration) return
    trendData.value = body
  } catch (error) {
    if (generation === trendGeneration && !controller.signal.aborted) {
      trendError.value = error instanceof Error ? error.message : '历史读取失败，请重试'
    }
  } finally {
    if (generation === trendGeneration) {
      trendLoading.value = false
      trendRequest = undefined
    }
  }
}
watch([trendDevice,trendMetric,trendRange,trendZone,trendInterval,trendAggregation], () => {
  if (trendOpen.value) void loadTrend()
})
watch(detail, id => {
  if (trendOpen.value && id !== trendDevice.value) closeTrend()
})
function startInspection() {
  if (inspectionActive.value || !inspectionQueue.value.length) return
  inspectionOrigin.value = { context:snapshot(), history:[...history.value] }
  inspectionActive.value = true
  inspectionId.value = ''
  inspectionLastIndex.value = 0
  inspectionInterrupted.value = false
  locate(inspectionQueue.value[0].id)
}
function moveInspection(offset:number) {
  if (!inspectionActive.value || !inspectionQueue.value.length) return
  const currentIndex = inspectionCurrentIndex.value
  if (currentIndex < 0 && offset < 0) return
  const index = currentIndex < 0 ? inspectionIndex(inspectionQueue.value, '', inspectionLastIndex.value) :
    inspectionIndex(inspectionQueue.value, inspectionId.value, inspectionLastIndex.value, offset)
  if (index < 0) return
  const item = inspectionQueue.value[index]
  locate(item.id)
}
function exitInspection() {
  if (!inspectionActive.value) return
  const origin = inspectionOrigin.value
  inspectionActive.value = false
  inspectionId.value = ''
  inspectionInterrupted.value = false
  inspectionOrigin.value = undefined
  const target = pages.find(item => item.id === origin?.context.pageId)
  if (origin && target) void navigate({page:target, back:origin.context, restoreHistory:origin.history})
}
function locate(id:string) {
  const item = devices.value.find(candidate=>candidate.id===id)
  if (item?.location && item.floor) {
    void navigate({page:item.floor,location:item.location,inspectionDevice:inspectionActive.value ? id : undefined})
  } else {
    cancel()
    if (inspectionActive.value) {
      const index = inspectionQueue.value.findIndex(candidate => candidate.id === id)
      inspectionId.value = id
      inspectionInterrupted.value = index < 0
      if (index >= 0) inspectionLastIndex.value = index
    }
    selected.value = ''
    detail.value = id
  }
}
async function navigate(intent:Intent) {
  cancel()
  const from = snapshot()
  const {page:target,location,back,restoreHistory,inspectionDevice} = intent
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
    history.value = restoreHistory ?? (back ? history.value.slice(0,-1) : inspectionActive.value ? history.value : [...history.value.slice(-19),from])
    current.value = next
    filter.value = back?.filter ?? (sameScene ? filter.value : '')
    attentionOnly.value = back?.attention ?? (sameScene ? attentionOnly.value : false)
    await nextTick()
    if (signal.aborted) return
    selected.value = node
    detail.value = location?.deviceRef ?? back?.detail ?? ''
    if (inspectionActive.value && inspectionDevice) {
      const index = inspectionQueue.value.findIndex(item => item.id === inspectionDevice)
      inspectionId.value = inspectionDevice
      inspectionInterrupted.value = index < 0
      if (index >= 0) inspectionLastIndex.value = index
    }
    await nextTick()
    if (signal.aborted) return
    if (directory.value) directory.value.scrollTop = back?.scroll ?? 0
    const alertList = document.querySelector<HTMLElement>('.alert-list')
    if (alertList) alertList.scrollTop = back?.alertScroll ?? 0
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
function escape(event:KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !inspectionActive.value) return
  event.preventDefault()
  exitInspection()
}
onMounted(() => {
  window.addEventListener('keydown', escape)
  void loadExportCapability()
  void loadTrendCapability()
  void loadAlertEvents()
  alertTimer = window.setInterval(() => {
    if (!alertLoading.value) void loadAlertEvents()
    void loadTrendCapability()
  }, 10000)
})
onBeforeUnmount(() => {
  window.clearInterval(alertTimer)
  window.removeEventListener('keydown', escape)
})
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
        跨层当前异常 <small>{{ attentionCount }}</small>
      </button>
      <button v-if="!inspectionActive" type="button" class="inspection-start" :disabled="!inspectionQueue.length" @click="startInspection">
        <ClipboardList/> 开始巡检
      </button>
      <section v-else class="inspection-panel" aria-label="跨层异常巡检" :data-inspection="inspectionCurrent?.id ?? ''">
        <div class="inspection-heading">
          <span aria-live="polite" aria-atomic="true">巡检第 {{ inspectionCurrentIndex >= 0 ? inspectionCurrentIndex + 1 : '—' }} / {{ inspectionQueue.length }} 项</span>
          <strong>{{ inspectionCurrent?.floor?.name ?? '位置未配置' }} · {{ inspectionCurrent?.name }}</strong>
        </div>
        <p v-if="!inspectionQueue.length" class="inspection-empty" role="status">当前无异常</p>
        <p v-else-if="inspectionInterrupted" class="inspection-notice" role="status">当前项已恢复或发生变化，未自动切换，请显式继续。</p>
        <template v-else-if="inspectionIssue">
          <div class="inspection-badges">
            <span :data-status="inspectionIssue.value.status">{{ inspectionIssue.value.status === 'critical' ? '严重' : inspectionIssue.value.status === 'warning' ? '告警' : '数据异常' }}</span>
            <span :data-quality="inspectionIssue.value.quality">{{ labels[inspectionIssue.value.quality] }}</span>
          </div>
          <p class="inspection-reading" :data-status="inspectionIssue.value.status" :data-quality="inspectionIssue.value.quality">
            {{ inspectionIssue.measurement }} · {{ inspectionIssue.cause }}
          </p>
        </template>
        <div class="inspection-actions">
          <button :disabled="inspectionCurrentIndex <= 0" @click="moveInspection(-1)"><ChevronLeft/>上一项</button>
          <button :disabled="!inspectionQueue.length || (inspectionCurrentIndex >= 0 && inspectionCurrentIndex >= inspectionQueue.length - 1)" @click="moveInspection(1)">
            {{ inspectionInterrupted ? '继续巡检' : '下一项' }}<ChevronRight/>
          </button>
          <button class="inspection-end" @click="exitInspection">退出巡检</button>
        </div>
      </section>
      <div v-if="exportAllowed" class="inspection-export">
        <button type="button" class="inspection-download" :disabled="exportLoading || (inspectionActive && !inspectionCurrent)" @click="downloadExport">
          <Download aria-hidden="true"/> {{ exportLoading ? '正在生成CSV…' : '下载巡检CSV' }}
        </button>
        <small>{{ inspectionActive ? '仅当前巡检设备' : '按跨层目录文字筛选' }} · 当前授权截面，非历史或确认</small>
      </div>
      <p v-if="exportMessage" class="inspection-export-message" :class="{error:exportError}" :role="exportError ? 'alert' : 'status'">{{ exportMessage }}</p>
      <p v-else-if="exportCapabilityPending" class="inspection-export-message">正在核对导出权限…</p>
      <section v-if="alertAllowed" class="alert-events" aria-label="上游活动告警">
        <div class="alert-heading">
          <h2>上游活动告警 <small>{{ alertEventCount }} 事件 · {{ alertDeviceCount }} 设备</small></h2>
          <button type="button" class="alert-refresh" :disabled="alertLoading" @click="loadAlertEvents">{{ alertLoading ? '正在同步' : '刷新' }}</button>
        </div>
        <div v-if="alertLoading && !alertEvents.length" class="alert-loading"><progress/> 正在读取活动事件</div>
        <div class="alert-sources">
          <div v-for="source in alertSources" :key="source.source">
            <span :data-quality="source.quality">{{ source.source }} · {{ alertQualityLabel(source.quality) }}</span>
            <small>最近同步 {{ source.lastSuccessLabel }}</small>
          </div>
        </div>
        <p v-if="alertMessage" class="alert-status" :class="{stale:alertStatus==='stale'}" role="status">{{ alertMessage }}</p>
        <p v-if="alertError" class="alert-status error" role="alert">{{ alertError }}</p>
        <div class="alert-list">
          <button v-for="event in alertEvents" :key="event.source + '/' + event.key" type="button" :data-event-key="event.key" :data-device="event.deviceRef" :aria-pressed="detail===event.deviceRef" @click="locate(event.deviceRef)">
            <span class="alert-event-heading"><strong>{{ event.name }}</strong><em :data-severity="event.severity">{{ alertSeverityLabel(event.severity) }}</em></span>
            <small>{{ event.key }} · {{ event.source }} · {{ event.state === 'active' ? '活动中' : event.state }}</small>
            <small>{{ event.location.label }}</small>
            <time :datetime="event.occurredAt">发生 {{ formatLedgerTime(event.occurredAt) }}</time>
            <time :datetime="event.changedAt">变更 {{ formatLedgerTime(event.changedAt) }}</time>
          </button>
        </div>
      </section>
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
        <button v-if="trendAllowed && activeTrendMetrics.length" class="history-open" type="button" @click="openTrend(active.id)">历史趋势</button>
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
  <dialog ref="trendDialog" class="app-dialog history-dialog" aria-label="历史测点趋势" @cancel.prevent="closeTrend" @close="closeTrend">
    <div class="history-header">
      <div><h2>历史测点趋势</h2><small>{{ trendDeviceItem?.floor?.name ?? '位置未配置' }} · 固定秒桶 · 不插值</small></div>
      <button type="button" @click="closeTrend">关闭</button>
    </div>
    <div class="history-controls">
      <Choice label="设备" v-model="trendDevice" :options="trendDevices.map(item => ({value:item.id,label:item.name + ' · ' + item.id}))"/>
      <Choice label="测点" v-model="trendMetric" :options="trendMetrics.map(item => ({value:item.value,label:item.label}))"/>
      <Choice label="时间窗口" v-model="trendRange" :options="[{value:'4h',label:'最近 4 小时'},{value:'24h',label:'最近 24 小时'},{value:'7d',label:'最近 7 天'}]"/>
      <Choice label="时区" v-model="trendZone" :options="[{value:'Asia/Shanghai',label:'Asia/Shanghai'},{value:'UTC',label:'UTC'}]"/>
      <Choice label="粒度" v-model="trendInterval" :options="[{value:'60',label:'1 分钟'},{value:'900',label:'15 分钟'},{value:'3600',label:'1 小时'},{value:'86400',label:'1 天'}]"/>
      <Choice label="聚合方式" v-model="trendAggregation" :options="[{value:'avg',label:'平均值'},{value:'min',label:'最小值'},{value:'max',label:'最大值'},{value:'last',label:'末值'}]"/>
      <button type="button" class="history-refresh" :disabled="trendLoading" @click="loadTrend">{{ trendLoading ? '正在同步' : '刷新' }}</button>
    </div>
    <p v-if="trendLoading" class="history-loading" role="status"><progress/> 正在读取真实历史样本</p>
    <p v-else-if="trendError" class="history-error" role="alert">{{ trendError }}</p>
    <HistoryTrend v-else-if="trendData" :history="trendData"/>
  </dialog>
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
.inspection-start,.inspection-download { display:flex; align-items:center; justify-content:center; gap:8px; padding:8px 12px; border:1px solid #3b627c; border-radius:6px; background:#17394e; color:#bcecff; }
.inspection-start:disabled,.inspection-download:disabled { opacity:.45; }
.inspection-start svg,.inspection-actions svg,.inspection-download svg { width:16px; height:16px; }
.inspection-export { display:grid; gap:6px; }
.inspection-export small { font-size:12px; line-height:1.5; }
.inspection-export-message { margin:0; font-size:12px; line-height:1.5; color:#a7bdd1; }
.inspection-export-message.error { color:#ffa79f; }
.inspection-panel { display:grid; gap:10px; padding:12px; border:1px solid #3b627c; border-radius:8px; background:#14283a; }
.inspection-heading { display:grid; gap:5px; }
.inspection-heading > span { font-size:12px; color:#91b5ca; }
.inspection-heading strong { overflow-wrap:anywhere; }
.inspection-badges { display:flex; gap:8px; }
.inspection-badges span { padding:2px 7px; border-radius:4px; background:#22384c; color:#c4d8e8; font-size:12px; }
.inspection-badges [data-status=critical] { color:#ffa79f; }
.inspection-badges [data-status=warning] { color:#f2c879; }
.inspection-reading,.inspection-notice,.inspection-empty { margin:0; font-size:13px; line-height:1.6; color:#c4d8e8; }
.inspection-notice { color:#f2c879; }
.inspection-actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
.inspection-actions button { display:flex; align-items:center; justify-content:center; gap:4px; padding:7px 8px; }
.inspection-actions .inspection-end { grid-column:1/-1; border-color:#51677c; color:#c4d8e8; }
.alert-events { display:grid; gap:10px; padding:12px 0; border-top:1px solid #2d4054; border-bottom:1px solid #2d4054; }
.alert-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.alert-heading h2 { font-size:15px; display:grid; gap:4px; }
.alert-heading h2 small { margin:0; line-height:1.4; }
.alert-refresh { flex:none; padding:5px 10px; font-size:12px; }
.alert-refresh:disabled { opacity:.5; }
.alert-sources { display:grid; gap:4px; font-size:12px; }
.alert-sources > div { display:flex; flex-wrap:wrap; gap:6px; }
.alert-sources small { color:#a7bdd1; }
.alert-status { margin:0; font-size:12px; line-height:1.5; color:#a7bdd1; }
.alert-status.stale { color:#f2c879; }
.alert-status.error { color:#ffa79f; }
.alert-list { overflow:auto; max-height:280px; display:grid; grid-auto-rows:minmax(min-content,max-content); align-content:start; gap:6px; }
.alert-list button { display:grid; gap:4px; text-align:left; padding:10px 12px; border:1px solid #263d52; border-radius:6px; background:#132235; }
.alert-list button[aria-pressed=true] { border-color:#55d6f5; background:#17394e; }
.alert-event-heading { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.alert-event-heading em { flex:none; font-style:normal; font-size:12px; }
.alert-event-heading [data-severity=critical] { color:#ffa79f; }
.alert-event-heading [data-severity=warning] { color:#f2c879; }
.alert-list time,.alert-list small { font-size:11px; color:#a7bdd1; overflow-wrap:anywhere; }
.alert-loading { display:flex; align-items:center; gap:8px; font-size:12px; color:#a7bdd1; }
.floor-list svg { margin-right:4px; vertical-align:middle; }
.floor-list strong,.floor-detail b { color:#90e5ff; }
.floor-directory .critical { color:#ffa79f; }
.floor-directory :is(small,span,strong) { overflow-wrap:anywhere; }
.floor-detail { display:grid; gap:8px; padding:14px; background:#19293c; border-radius:8px; overflow:auto; flex-shrink:0; max-height:40%; }
.floor-detail b { font-size:24px; }
.floor-status { position:absolute; z-index:10; top:12px; left:50%; transform:translateX(-50%); background:#1d3147; display:flex; gap:8px; align-items:center; padding:10px 16px; border:1px solid #43899c; border-radius:8px; box-shadow:0 6px 28px #0006; max-width:95%; overflow-wrap:anywhere; }
progress { width:56px; accent-color:#62daed; }
.history-open { justify-self:start; padding:7px 12px; border:1px solid #3b627c; border-radius:6px; background:#17394e; color:#bcecff; }
.history-dialog { width:min(860px,96vw); max-height:92vh; overflow:auto; color:#e6f2ff; background:#101c2b; }
.history-dialog h2 { display:block; font-size:18px; }
.history-header { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:14px; }
.history-header small { display:block; margin-top:4px; }
.history-controls { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; align-items:end; margin-bottom:14px; }
.history-controls :deep(.choice) { min-width:0; }
.history-controls :deep(.choice-anchor) { min-width:0; }
.history-controls :deep(.choice-anchor input) { min-width:0; width:100%; }
.history-refresh { min-height:36px; padding:6px 12px; }
.history-refresh:disabled { opacity:.5; }
.history-loading,.history-error { display:flex; align-items:center; gap:8px; padding:14px 0; }
.history-error { color:#ffa79f; }
@media(max-width:768px) {
  .history-controls { grid-template-columns:1fr; }
}
@media(max-width:768px) {
  .floor-reader { flex-direction:column; }
  .floor-directory { width:100%; padding:8px 12px; gap:6px; max-height:43%; overflow-y:auto; }
  h2 { display:none; }
  .floor-list { flex:0 0 auto; max-height:138px; }
  .floor-list button { padding:8px 12px; }
  .floor-detail { padding:8px; grid-template-columns:1fr auto; font-size:13px; gap:4px; }
  .floor-detail b { font-size:16px; }
  .floor-status { width:95%; font-size:13px; }
}
</style>
