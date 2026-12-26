<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { labels, unavailable, type Readings, type Reading } from '../../packages/data-contract'
import type { Manifest, Model } from '../../packages/scene-contract'
import { api } from './api'
import './display.css'
import { disconnectReadings, refreshReadings } from './readings'
import Canvas from './Canvas.vue'
import {
  Activity,
  CircleCheck, Unplug,
  AlertTriangle,
  Box,
  Boxes,
  Clock3,
  Database,
  List,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-vue-next'

const props = defineProps<{ id: string; preview?: boolean; offline?: boolean }>()
const prefix = (props.preview ? 'manage/previews/' : 'releases/') + encodeURIComponent(props.id) + '/'
const doc = ref<Manifest>()
const values = ref<Readings>({})
const selected = ref('')
const message = ref(props.offline ? '正在打开离线快照…' : '正在打开只读发布…')
const shell = ref<HTMLElement>()
const canvas = ref<InstanceType<typeof Canvas>>()
const fullscreen = ref(false)
const displayMode = ref<'native' | 'immersive' | ''>('')
const displayMessage = ref('')
const listOpen = ref(true)
const now = ref(new Date())
let stream: EventSource | undefined
let disposed = false
let attempt = 0
let retry = 0
let clock = 0

function format(value: number | string | boolean | null, precision?: number) {
  return typeof value === 'number' && precision !== undefined ? value.toFixed(precision) : value ?? '—'
}
const visibleNodes = computed(() => {
  const nodes = doc.value?.nodes ?? []
  const lookup = new Map(nodes.map((node) => [node.id, node]))
  return nodes.filter((node) => {
    for (let parent: Model | undefined = node; parent; parent = parent.parentId ? lookup.get(parent.parentId) : undefined)
      if (parent.hidden) return false
    return true
  })
})
const monitoredNodes = computed(() => visibleNodes.value.filter((node) => node.kind !== 'group'))
function bindingId(node?: Model) {
  if (!node || !doc.value) return null
  return node.bindingId ?? (node.inherit ? doc.value.nodes.find((parent) => parent.id === node.parentId)?.bindingId : null) ?? null
}
function cardFor(node?: Model) {
  const id = bindingId(node)
  return id ? doc.value?.cards[id] : undefined
}
function readingFor(node?: Model): Reading {
  if (!node) return unavailable('unmapped')
  if (!bindingId(node)) return unavailable('unmapped')
  return values.value[node.id] ?? unavailable('loading')
}
const displayed = computed(() => Object.fromEntries(monitoredNodes.value.map(node => [node.id, readingFor(node)])))
const captions = computed(() => Object.fromEntries(monitoredNodes.value.map(node => {
  const card = cardFor(node)
  const value = format(readingFor(node).value, card?.precision)
  return [node.id, [value, card?.unit].join(' ').trim()]
})))
const item = computed(() => doc.value?.nodes.find((node) => node.id === selected.value))
const card = computed(() => cardFor(item.value))
const reading = computed(() => readingFor(item.value))
function needsAttention(value: Reading) {
  return ['warning', 'critical'].includes(value.status) ||
    ['stale', 'offline', 'error', 'unauthorized', 'no_data'].includes(value.quality)
}
const attention = computed(() => monitoredNodes.value.flatMap(node => {
  const primary = readingFor(node)
  const issues: string[] = []
  let alert = needsAttention(primary) ? primary : undefined
  for (const [index, field] of (cardFor(node)?.fields ?? []).entries()) {
    const value = primary.fields?.[index] ?? (primary.quality === 'live' ? unavailable('no_data') : undefined)
    if (!value || !needsAttention(value)) continue
    alert ??= value
    issues.push(field.label + ' · ' + eventLabel(value))
  }
  if (!alert) return []
  if (primary.reason) issues.push(primary.reason)
  return [{ node, reading: alert, detail: issues.join('；') || labels[alert.quality] }]
}))
const summary = computed(() => {
  const readings = monitoredNodes.value.map((node) => readingFor(node))
  return {
    total: monitoredNodes.value.length,
    live: readings.filter((reading) => reading.quality === 'live').length,
    normal: readings.filter((reading) => reading.quality === 'live' && reading.status === 'normal').length,
    attention: attention.value.length,
    pending: readings.filter((reading) => reading.quality === 'unmapped').length,
  }
})
const lastReceived = computed(() => {
  const stamps = Object.values(values.value)
    .map((reading) => reading.receivedAt)
    .filter((stamp): stamp is string => !!stamp)
    .sort()
  return stamps.at(-1)
})
function statusLabel(reading: Reading) {
  if (reading.quality !== 'live' && reading.quality !== 'mock') return '未知'
  return reading.status === 'critical' ? '越限' : reading.status === 'warning' ? '告警' : reading.status === 'normal' ? '正常' : '未知'
}
function eventLabel(reading: Reading) {
  return ['warning', 'critical'].includes(reading.status) ? statusLabel(reading) : labels[reading.quality]
}
function select(id: string, focus = false) {
  selected.value = id
  if (focus) canvas.value?.focus()
}
async function nodeKeys(event: KeyboardEvent, id: string) {
  const index = visibleNodes.value.findIndex((node) => node.id === id)
  const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  let next = index + offset
  if (event.key === 'Home') next = 0
  if (event.key === 'End') next = visibleNodes.value.length - 1
  if (!offset && !['Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const node = visibleNodes.value[Math.max(0, Math.min(visibleNodes.value.length - 1, next))]
  if (!node) return
  select(node.id)
  await nextTick()
  shell.value?.querySelector<HTMLButtonElement>(`[data-node-id="${node.id}"]`)?.focus()
}
async function toggleFullscreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen()
    return
  }
  if (displayMode.value === 'immersive') {
    displayMode.value = ''
    fullscreen.value = false
    displayMessage.value = ''
    return
  }
  try {
    if (!shell.value?.requestFullscreen) throw Error('unsupported')
    await shell.value.requestFullscreen()
    displayMode.value = 'native'
    fullscreen.value = true
    displayMessage.value = ''
  } catch {
    displayMode.value = 'immersive'
    fullscreen.value = true
    displayMessage.value = '原生全屏未授权 · 当前为全视口沉浸模式'
  }
}
function fullscreenChanged() {
  if (document.fullscreenElement) {
    displayMode.value = 'native'
    fullscreen.value = true
  } else if (displayMode.value === 'native') {
    displayMode.value = ''
    fullscreen.value = false
  }
}
function viewerKeys(event: KeyboardEvent) {
  const target = event.target
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
    return
  if (event.key === 'Escape') {
    const stopped = canvas.value?.stopCruise() ?? false
    if (fullscreen.value) {
      event.preventDefault()
      void toggleFullscreen()
    } else if (stopped) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    return
  }
  if (event.key.toLowerCase() === 'f') {
    event.preventDefault()
    void toggleFullscreen()
  }
}
function subscribe() {
  stream?.close()
  if (!attempt) {
    message.value = '正在同步读数'
    values.value = {}
  }
  const events = new EventSource('/api/' + prefix + 'telemetry')
  stream = events
  let sequence = 0
  events.addEventListener('snapshot', (event) => {
    sequence = Number(event.lastEventId)
    if (disposed || events !== stream) return
    values.value = refreshReadings(JSON.parse(event.data), Date.now())
    attempt = 0
    message.value = '通道已连接'
  })
  events.addEventListener('delta', (event) => {
    if (disposed || events !== stream) return
    if (Number(event.lastEventId) !== sequence + 1) {
      subscribe()
      return
    }
    sequence++
    values.value = refreshReadings({ ...values.value, ...JSON.parse(event.data) }, Date.now())
  })
  events.onerror = async () => {
    events.close()
    if (disposed || events !== stream) return
    stream = undefined
    message.value = '连接中断，正在重试'
    const disconnected = disconnectReadings(values.value)
    values.value = Object.fromEntries(
      (doc.value?.nodes ?? []).map((node) => [node.id, disconnected[node.id] ?? unavailable('offline')]),
    )
    try {
      const response = await fetch('/api/' + prefix + 'manifest')
      if ([401, 403].includes(response.status)) {
        doc.value = undefined
        message.value = '访问已失效，请检查分享权限或重新打开链接'
        return
      }
    } catch {
    }
    if (!disposed) retry = window.setTimeout(subscribe, Math.min(30000, 1000 * 2 ** attempt++))
  }
}
onMounted(async () => {
  document.addEventListener('fullscreenchange', fullscreenChanged)
  window.addEventListener('keydown', viewerKeys, true)
  clock = window.setInterval(() => {
    now.value = new Date()
    if (!props.offline) values.value = refreshReadings(values.value, now.value.getTime())
  }, 1000)
  if(props.offline){
   try{
    const [manifestResponse,telemetryResponse]=await Promise.all([fetch('release/manifest.json'),fetch('release/telemetry.json')])
    if(!manifestResponse.ok||!telemetryResponse.ok)throw Error('missing')
    doc.value=await manifestResponse.json()
    values.value=refreshReadings(await telemetryResponse.json(), Date.now(), true)
    selected.value=visibleNodes.value[0]?.id??''
    message.value='离线快照 · 非实时'
   }catch{message.value='离线包缺少清单或读数'}
   return
  }
  const token = props.preview ? '' : location.hash.slice(1)
  if (!props.preview) history.replaceState(null, '', location.pathname + location.search)
  try {
    if (token) await api(prefix + 'session', 'POST', { token })
    doc.value = await api<Manifest>(prefix + 'manifest')
    selected.value = visibleNodes.value[0]?.id ?? ''
    if (!disposed) subscribe()
  } catch {
    message.value = '无法打开，请检查网络与分享权限'
  }
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(retry)
  clearInterval(clock)
  stream?.close()
  document.removeEventListener('fullscreenchange', fullscreenChanged)
  window.removeEventListener('keydown', viewerKeys, true)
})
</script>

<template>
  <div class="welcome dcim-gate" v-if="!doc">
    <form>
      <small>SPACE WORKSHOP / VIEWER</small>
      <h2>{{ message }}</h2>
      <p>发布访问仅包含当前版本的场景和已授权展示字段。</p>
    </form>
  </div>
  <div
    v-else
    ref="shell"
    class="dcim-shell"
    :class="{ 'is-preview': preview, 'list-closed': !listOpen, 'is-immersive': displayMode === 'immersive' }"
    data-presentation="true"
    :data-display-mode="displayMode || 'window'"
  >
    <header class="dcim-header">
      <div class="dcim-brand"><Boxes /><span>SPACE WORKSHOP<small>DIGITAL FACILITY</small></span></div>
      <div class="dcim-title">
        <strong>{{ doc.name }}</strong>
        <span>{{ offline ? '离线快照 · 非实时' : preview ? '草稿预览' : '只读发布' }} · r{{ doc.revision }}</span>
      </div>
      <span class="grow" />
      <b v-if="doc.test" class="badge warning">测试环境 · 测试数据</b>
      <span class="dcim-clock" title="最后成功接收"><Clock3 />接收 {{ lastReceived ? new Date(lastReceived).toLocaleTimeString('zh-CN', { hour12: false }) : '—' }}</span>
      <span v-if="displayMessage" class="dcim-display-note" role="status">{{ displayMessage }}</span>
      <span class="connection dcim-connection" :class="{interrupted:message.includes('中断')}" role="status"><Activity />{{ message }}</span>
      <button class="dcim-fullscreen" :aria-label="fullscreen ? '退出全屏' : '进入全屏'" :title="fullscreen ? '退出全屏 · Esc' : '进入全屏 · F'" @click="toggleFullscreen">
        <Minimize2 v-if="fullscreen" /><Maximize2 v-else />{{ fullscreen ? '退出全屏' : '全屏' }}
      </button>
    </header>

    <section class="dcim-summary" aria-label="场景运行摘要">
      <div data-metric="total"><span><Boxes/>展示对象</span><strong>{{ summary.total }}</strong><small>当前可见</small></div>
      <div data-metric="live"><span><Activity/>实时数据</span><strong>{{ summary.live }}</strong><small>有效期内的读数</small></div>
      <div data-metric="normal"><span><CircleCheck/>业务正常</span><strong>{{ summary.normal }}</strong><small>实时且未越限</small></div>
      <div data-metric="attention" :class="{ active: summary.attention }"><span><AlertTriangle/>越限 / 异常</span><strong>{{ summary.attention }}</strong><small>需关注对象</small></div>
      <div data-metric="pending"><span><Unplug/>未绑定</span><strong>{{ summary.pending }}</strong><small>待配置来源</small></div>
    </section>

    <main class="viewer dcim-main">
      <Canvas
        ref="canvas"
        :key="doc.sceneId"
        class="dcim-canvas"
        :nodes="doc.nodes"
        :environment="doc.environment"
        :camera="doc.defaultCamera"
        :bookmarks="doc.cameraBookmarks"
        :selected="selected"
        :prefix="offline ? 'release/models/' : '/api/' + prefix + 'models/'"
        :asset-suffix="offline ? '.glb' : ''"
        :readings="displayed"
        :captions="captions"
        presentation
        @pick="select"
      />
      <div class="dcim-scene-label"><small>拖动旋转 · 滚轮缩放 · 双击聚焦 · F 全屏</small></div>
      <button class="dcim-list-toggle" :aria-label="listOpen ? '收起对象列表' : '展开对象列表'" :title="listOpen ? '收起对象列表' : '展开对象列表'" @click="listOpen = !listOpen">
        <PanelLeftClose v-if="listOpen" /><PanelLeftOpen v-else />
      </button>
      <aside v-if="listOpen" class="viewer-tree dcim-objects" aria-label="场景对象">
        <div class="dcim-panel-heading"><span><List />设备与对象</span><small>{{ monitoredNodes.length }}</small></div>
        <div class="dcim-object-list" role="group" aria-label="选择场景对象">
          <button
            v-for="node of visibleNodes"
            :key="node.id"
            class="node"
            :data-node-id="node.id"
            :aria-pressed="selected === node.id"
            @click="select(node.id)"
            @dblclick="select(node.id, true)"
            @keydown="nodeKeys($event, node.id)"
          >
            <span class="dcim-node-marker" :class="readingFor(node).status" :data-quality="readingFor(node).quality" />
            <span class="node-label">{{ node.name }}</span>
            <small>{{ labels[readingFor(node).quality] }}</small>
          </button>
        </div>
        <p v-if="!monitoredNodes.length" class="dcim-empty">此版本没有可见对象。请在编辑器中加入模型并重新发布。</p>
        <div class="dcim-legend"><span><i data-state="live" />实时</span><span><i data-state="attention" />越限/异常</span><span><i data-state="unknown" />未知/未绑定</span></div>
      </aside>

      <aside class="viewer-details dcim-detail" aria-label="设备详情">
        <div class="dcim-detail-kicker">对象详情 <span :class="reading.status">{{ statusLabel(reading) }}</span></div>
        <h2><Box />{{ item?.name || '对象详情' }}</h2>
        <article :class="reading.status">
          <h3 v-if="card?.title && card.title !== item?.name">{{ card.title }}</h3>
          <p v-if="card?.displayAlias && card.displayAlias !== item?.name && card.displayAlias !== card.title" class="dcim-alias">{{ card.displayAlias }}</p>
          <p v-if="card?.note">{{ card.note }}</p>
          <p class="dcim-field-label">{{ card?.label || '当前读数' }}</p>
          <div class="reading" :class="{textual:typeof reading.value==='string'}">{{ format(reading.value, card?.precision) }} <small v-if="reading.value !== null">{{ card?.unit }}</small></div>
          <b class="status">{{ statusLabel(reading) }}</b>
          <p class="quality" :data-quality="reading.quality">{{ labels[reading.quality] }}<span v-if="reading.reason"> · {{ reading.reason }}</span></p>
          <p v-if="!card" class="dcim-unmapped">尚未绑定设备，状态未知。请在编辑器中绑定后重新发布。</p>
          <dl v-if="card?.fields?.length">
            <template v-for="(field, index) in card.fields" :key="index">
              <dt>{{ field.label }}</dt>
              <dd>
                <span>{{ format(reading.fields?.[index]?.value ?? null, field.precision) }} <small v-if="reading.fields?.[index]?.value != null">{{ field.unit }}</small></span>
                <small>{{ labels[reading.fields?.[index]?.quality ?? (reading.quality==='live'?'no_data':reading.quality)] }}</small>
              </dd>
            </template>
          </dl>
          <nav v-if="card?.links?.length" aria-label="设备相关链接">
            <a v-for="link in card.links" :key="link.url" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.label }}</a>
          </nav>
          <div class="dcim-timestamp"><Database /><span>本次接收<small>{{ reading.receivedAt ? new Date(reading.receivedAt).toLocaleString('zh-CN', { hour12: false }) : '尚无接收记录' }}</small></span></div>
          <p v-if="reading.observedAt" class="dcim-observed">采集时间 {{ new Date(reading.observedAt).toLocaleString('zh-CN', { hour12: false }) }}</p>
        </article>
      </aside>

      <section class="dcim-events" :class="{attention:attention.length}" aria-label="越限与数据质量">
        <div class="dcim-event-title"><AlertTriangle /><span>越限与数据质量</span><b>{{ attention.length }}</b></div>
        <div v-if="attention.length" class="dcim-event-list">
          <button v-for="event in attention" :key="event.node.id" @click="select(event.node.id, true)">
            <span :class="event.reading.status">{{ eventLabel(event.reading) }}</span><strong>{{ event.node.name }}</strong><small :title="event.detail">{{ event.detail }}</small>
          </button>
        </div>
        <p v-else>{{summary.live ? '当前未检测到越限或数据异常' : '当前没有实时读数'}}<span>·</span>未绑定对象单独计数</p>
      </section>
      <div class="dcim-release-meta">发布版本 {{ doc.sceneVersionId?.slice(0,8) || '预览草稿' }}<span>最后接收 {{ lastReceived ? new Date(lastReceived).toLocaleTimeString('zh-CN', { hour12: false }) : '—' }}</span></div>
    </main>
  </div>
</template>
