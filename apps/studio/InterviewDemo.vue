<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  Activity, ArrowLeft, ArrowRight, Box, ChevronRight, Crosshair, Maximize, Minimize,
  RadioTower, Server, TriangleAlert, Unplug, X,
} from 'lucide-vue-next'
import { labels, matchedComparison } from '../../packages/data-contract'
import Canvas from './Canvas.vue'
import { api } from './api'
import { createViewerRuntime, type ViewerRuntimeState } from './viewer-runtime'
import { createViewerQuery, formatViewerValue, viewerStatusLabel } from './viewer-query'
import './interview.css'

const entry = ref(new URLSearchParams(location.search).has('entry'))
const canvas = ref<InstanceType<typeof Canvas>>()
const detail = ref<HTMLDialogElement>()
const state = shallowRef<ViewerRuntimeState>({ selected:'', values:{}, message:'正在打开机房…' })
const room = computed(() => state.value.doc)
const release = ref('')
const views = { overview:'全景', top:'顶视', front:'正视', iso:'斜俯视' }
const view = ref('overview')
const error = ref('')
const viewNotice = ref('')
const fullscreen = ref(false)
const runtime = createViewerRuntime({
  api, fetch: url => fetch(url), stream: url => new EventSource(url),
  now: Date.now,
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: timer => window.clearTimeout(timer as number),
  onUpdate: next => { state.value = next },
})
const query = computed(() => createViewerQuery(room.value))
const readings = computed(() => Object.fromEntries(query.value.sceneObjects.map(node =>
  [node.id, query.value.readingFor(node, state.value.values)])))
const devices = computed(() => query.value.sceneObjects.flatMap(node => {
  const card = query.value.cardFor(node)
  if (!card) return []
  const reading = readings.value[node.id]
  const value = formatViewerValue(reading.value, card.precision)
  return [{
    node, card, reading, value,
    status: reading.quality === 'live' ? viewerStatusLabel(reading) : labels[reading.quality],
    comparison: matchedComparison(reading, card.unit, card.precision),
  }]
}))
const captions = computed(() => Object.fromEntries(devices.value.map(device =>
  [device.node.id, device.value + ' ' + device.card.unit])))
const current = computed(() => devices.value.find(device => device.node.id === state.value.selected))
const alarms = computed(() => query.value.attention(state.value.values))
const connected = computed(() => state.value.message === '通道已连接')
const live = computed(() => devices.value.filter(device => device.reading.quality === 'live').length)

function time(value: string | null) {
  return value ? new Date(value).toLocaleTimeString('zh-CN', { hour12:false }) : '—'
}
function select(id: string) {
  if (devices.value.some(device => device.node.id === id)) runtime.select(id)
}
function locate(id: string, popup = false) {
  if (!devices.value.some(device => device.node.id === id)) return
  viewNotice.value = ''
  select(id)
  canvas.value?.locate(id)
  view.value = 'focus'
  if (popup) detail.value?.showModal()
}
function switchView(key: keyof typeof views) {
  if (!room.value) return
  viewNotice.value = ''
  if (key === 'overview') canvas.value?.applyView(room.value.defaultCamera)
  else canvas.value?.standardView(key)
  view.value = key
}
function reload() { location.reload() }
function syncEntry() {
  entry.value = new URLSearchParams(location.search).has('entry')
  detail.value?.close()
  switchView('overview')
  window.scrollTo(0, 0)
}
function showEntry(next: boolean) {
  history.pushState(null, '', next ? '/interview?entry' : '/interview')
  syncEntry()
}
function syncFullscreen() {
  fullscreen.value = !!document.fullscreenElement
}
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch { error.value = '当前浏览器无法切换全屏' }
}
async function interrupt() {
  error.value = ''
  try { await api('releases/' + release.value + '/interrupt', 'POST') }
  catch { error.value = '断流演示未启动，请检查连接后重试' }
}

let clock: number
onMounted(async () => {
  document.title = '园区数据中心 · 空间工坊'
  window.addEventListener('popstate', syncEntry)
  document.addEventListener('fullscreenchange', syncFullscreen)
  clock = window.setInterval(runtime.tick, 1000)
  try {
    const { id } = await api<{id:string}>('interview/session', 'POST')
    release.value = id
    await runtime.open({ id })
  } catch { error.value = '无法连接本机演示服务，请重新启动演示' }
})
onBeforeUnmount(() => {
  runtime.dispose()
  window.clearInterval(clock)
  window.removeEventListener('popstate', syncEntry)
  document.removeEventListener('fullscreenchange', syncFullscreen)
})
</script>

<template>
  <div class="interview" :class="{ 'is-entry':entry }">
    <div class="iv-head">
      <button v-if="!entry" aria-label="返回入口" title="返回入口" @click="showEntry(true)"><ArrowLeft/></button>
      <Box v-else/>
      <h1>{{ room?.name || '园区数据中心' }}</h1>
      <span v-if="room?.test" class="iv-source">本机测试数据</span>
      <span class="iv-connection" role="status" :class="{ lost:!connected }">
        <Activity v-if="connected"/><Unplug v-else/>{{ state.message }}
      </span>
      <button class="iv-fullscreen" :aria-label="fullscreen?'退出全屏':'全屏'" @click="toggleFullscreen">
        <Minimize v-if="fullscreen"/><Maximize v-else/>
      </button>
    </div>
    <div v-if="error" class="iv-error" role="alert">{{ error }}<button @click="error=''">关闭</button></div>
    <div v-if="!room" class="iv-retry">{{ state.message }}<button @click="reload">重新打开</button></div>
    <template v-else>
      <div class="iv-stage" :data-view="view">
        <div class="iv-tools" v-show="!entry">
          <div role="group" aria-label="标准视角">
            <button v-for="(label,key) in views" :key="key" :aria-pressed="view===key" @click="switchView(key)">{{ label }}</button>
          </div>
          <span aria-live="polite">{{ viewNotice || '拖动旋转 · 滚轮缩放 · 双击设备查看详情' }}</span>
        </div>
        <Canvas ref="canvas" presentation story-active :nodes="query.visibleNodes" :camera="room.defaultCamera"
          :environment="room.environment" :selected="state.selected" :readings="readings" :captions="captions"
          :prefix="'/api/releases/'+release+'/models/'" @pick="select" @double-pick="id=>locate(id,true)"
          @notice="viewNotice=$event"/>
      </div>
      <div v-if="entry" class="iv-intro">
        <span><Box/> 空间工坊 · 面试演示</span>
        <h2>机房温度监测</h2>
        <p>{{ devices.length }} 台机柜 · 本机 REST 测试源 · 只读</p>
        <button @click="showEntry(false)">进入机房 <ArrowRight/></button>
      </div>
      <template v-else>
        <div class="iv-meters" aria-label="机柜读数">
          <button v-for="device in devices" :key="device.node.id" :aria-pressed="device.node.id===state.selected"
            :data-quality="device.reading.quality" :data-status="device.reading.status" @click="select(device.node.id)"
            @dblclick="locate(device.node.id,true)">
            <span><Server/>{{ device.node.name }}</span>
            <span class="iv-state">{{ device.status }}</span>
            <b>{{ device.value }} <small>{{ device.card.unit }}</small></b>
            <span>{{ device.card.label }}</span>
          </button>
        </div>
        <div class="iv-rail">
          <section class="iv-selection" v-if="current" :data-status="current.reading.status">
            <div class="iv-heading">设备详情 <span>只读</span></div>
            <h2>{{ current.node.name }}</h2>
            <div class="iv-temperature">{{ current.value }} <small>{{ current.card.unit }}</small></div>
            <dl>
              <div><dt>{{ current.card.label }}</dt><dd class="iv-state">{{ current.status }}</dd></div>
              <div><dt>数据质量</dt><dd>{{ labels[current.reading.quality] }}</dd></div>
              <div><dt>采样时间</dt><dd>{{ time(current.reading.observedAt) }}</dd></div>
            </dl>
            <button @click="locate(current.node.id,true)"><Crosshair/>定位并查看详情</button>
          </section>
          <section class="iv-alarms">
            <div class="iv-heading"><TriangleAlert/>异常列表 <span>{{ alarms.length }}</span></div>
            <button v-for="{ node, issues } in alarms" :key="node.id" @click="locate(node.id,true)">
              <b>{{ node.name }}</b><ChevronRight/>
              <span v-for="issue in issues" :key="issue.label">{{ issue.label }} · {{ issue.cause }}<br/>{{ issue.measurement }}</span>
            </button>
            <p v-if="!alarms.length">{{ live && live===devices.length ? '当前未检测到异常' : '等待有效读数' }}</p>
          </section>
          <section class="iv-feed">
            <div><RadioTower/>实时读数 {{ live }} / {{ devices.length }}</div>
            <span>本机 REST 测试源 · SSE</span>
            <button :disabled="!connected" @click="interrupt"><Unplug/>断流演示</button>
          </section>
        </div>
        <dialog ref="detail" class="iv-pop" aria-labelledby="device-title" v-if="current" :data-status="current.reading.status">
          <div class="iv-heading">设备定位 <button aria-label="关闭详情" @click="detail?.close()"><X/></button></div>
          <h2 id="device-title">{{ current.node.name }}</h2>
          <div class="iv-temperature">{{ current.value }} <small>{{ current.card.unit }}</small></div>
          <div class="iv-state">{{ current.card.label }} · {{ current.status }}</div>
          <p v-if="current.comparison">{{ current.comparison }}</p>
          <p v-if="current.reading.reason">{{ current.reading.reason }}</p>
          <dl>
            <div><dt>采样时间</dt><dd>{{ time(current.reading.observedAt) }}</dd></div>
            <div><dt>接收时间</dt><dd>{{ time(current.reading.receivedAt) }}</dd></div>
            <div><dt>数据源</dt><dd>本机 REST 测试源</dd></div>
          </dl>
          <button class="iv-return" @click="detail?.close()">返回监测</button>
        </dialog>
      </template>
    </template>
  </div>
</template>
