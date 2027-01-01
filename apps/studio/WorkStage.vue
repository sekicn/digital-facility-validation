<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Box, ChevronDown, GripHorizontal, X } from 'lucide-vue-next'
import { activePage, design, position, type Frame, type ProjectPage, type ProjectWidget } from '../../packages/project-contract'
import type { Manifest, Model, Scene } from '../../packages/scene-contract'
import { labels, type Readings } from '../../packages/data-contract'
import Canvas from './Canvas.vue'
import TerminalPlayback from './TerminalPlayback.vue'
import type { ProjectPublicManifest } from '../../packages/project-contract'
import { arrange, moveFrame, titleOf } from './work-layout'
import { createViewerQuery, formatViewerValue, viewerStatusLabel } from './viewer-query'
import { isLiveMetric, metricFields } from './metric-layer'
import { formatLedgerTime, ledgerReadingValue } from './device-ledger'
import './work.css'

const props = defineProps<{
  page: ProjectPage; doc: Manifest; values: Readings; selected: string; prefix: string
  editing: boolean; widgetId?: string; bindings?: Record<string,string>
  terminalLoop?: ProjectPublicManifest['terminalLoop']
  terminalStatus?: string
  readerStatus?: string
  multiLayout?: boolean
  multiScene?: boolean
  initialCamera?: Scene['defaultCamera']
}>()
const emit = defineEmits<{ choose: [id:string]; select: [id:string]; move: [id:string,box:Frame] }>()
const host = ref<HTMLElement>()
const board = ref<HTMLElement>()
const canvas = ref<InstanceType<typeof Canvas>>()
const scale = ref(1)
const active = computed(() => activePage(props.page.template ? props.page :
  arrange({ projectSchema:1, modules:[], page:props.page }, 'overlay').page))
const frames = computed(() => active.value.widgets.filter(w => w.frame))
const terminal = computed(() => props.terminalStatus !== undefined)
const responsive = computed(() => terminal.value || props.readerStatus !== undefined)
const narrow = ref(responsive.value && window.innerWidth <= 768)
const showScene = ref(false)
const expanded = ref('')
const degraded = computed(() => terminal.value && !!canvas.value && canvas.value.renderState !== 'ready')
const stacked = computed(() => narrow.value || degraded.value)
const visibleFrames = computed(() => stacked.value
  ? frames.value.filter(widget => widget.sceneRef && (!terminal.value || !narrow.value || showScene.value))
  : frames.value)
const query = computed(() => createViewerQuery(props.doc))
const triggered = ref('')
const popup = ref<{id:string; node:string; left:number; top:number}>()
const dialog = computed(() => active.value.widgets.find(w => w.id === popup.value?.id))
// Pin projections and frame positions are both in unscaled viewport pixels.
const tagLayout = computed(() => {
  if (!terminal.value && !props.multiLayout) return
  const scene = frames.value.find(widget => widget.sceneRef)
  if (!scene?.frame) return
  const origin = position(scene.frame)
  const obstacles = frames.value.filter(widget => !widget.sceneRef).map(widget => {
    const frame = widget.frame!
    return { ...position(frame), width: frame.width, height: frame.height }
  })
  if (popup.value) obstacles.push({ ...popup.value, width: 472, height: 448 })
  return {
    compact: narrow.value,
    top: (scene.title || props.editing) && !narrow.value ? 88 : 0,
    bottom: props.terminalLoop ? (narrow.value ? 56 : 100) : 0,
    obstacles: narrow.value ? [] : obstacles.map(box => ({
      ...box, left: box.left - origin.left, top: box.top - origin.top,
    })),
  }
})
const readings = computed(() => Object.fromEntries(query.value.sceneObjects.map(node =>
  [node.id, query.value.readingFor(node, props.values)])))
const captions = computed(() => Object.fromEntries(query.value.sceneObjects.map(node => {
  const card = query.value.cardFor(node)
  const value = formatViewerValue(readings.value[node.id].value, card?.precision)
  return [node.id, [value, card?.unit].join(' ').trim()]
})))
function device(node: Model) {
  const key = query.value.bindingId(node)
  return key && (props.bindings ? props.bindings[key] : key)
}
const devices = computed(() => query.value.sceneObjects.filter(node => device(node)))
const terminalRows = computed(() => {
  const seen = new Set<string>()
  return devices.value.flatMap(node => {
    const id = device(node)!
    const card = query.value.cardFor(node)
    if (!card || seen.has(id)) return []
    seen.add(id)
    const reading = readings.value[node.id]
    return [{ node, reading, fields: metricFields(card, reading) }]
  })
})
function toggleDevice(id: string) {
  expanded.value = expanded.value === id ? '' : id
  if (expanded.value) emit('select', id)
}
function byDevice(id: string) { return devices.value.find(node => device(node) === id) }
function nodes(widget: ProjectWidget) {
  if (widget.deviceRefs) return devices.value.filter(node => widget.deviceRefs!.includes(device(node)!))
  if (widget.input === 'scope.devices') return devices.value
  const id = widget.input === 'event.device' ? triggered.value :
    widget.input === 'dialog.device' ? popup.value?.node : props.selected
  const node = widget.deviceRef ? byDevice(widget.deviceRef) : query.value.nodeLookup.get(id ?? '')
  return node ? [node] : []
}
const issues = computed(() => query.value.attention(props.values))
function rows(widget: ProjectWidget) {
  const items = nodes(widget)
  if (widget.type === 'attention@1') return issues.value.filter(event => items.includes(event.node)).map(event => ({
    node:event.node, fields:event.issues.map(issue => ({...issue,reading:issue.value})), bar:0,
  }))
  const primary = items.map(node => readings.value[node.id])
  const max = Math.max(0,...primary.map(value => isLiveMetric(value) ? Math.abs(value.value) : 0))
  const comparable = widget.chart === 'bars' && new Set(items.map(node => {
    const card = query.value.cardFor(node)
    return JSON.stringify([card?.label,card?.unit])
  })).size === 1
  return items.map((node,index) => {
    const card = query.value.cardFor(node)
    const reading = primary[index]
    const fields = card ? metricFields(card,reading) : [{label:'主指标',unit:'',precision:undefined,reading}]
    return {
      node, fields:widget.type === 'metric@1' ? fields.slice(0,1) : fields,
      bar:comparable && max && isLiveMetric(reading) ? Math.abs(reading.value) / max * 100 : 0,
    }
  })
}
function empty(widget: ProjectWidget) {
  if (widget.type === 'attention@1' && nodes(widget).length) {
    return nodes(widget).every(node => readings.value[node.id].quality === 'live') ? (props.multiScene ? '当前楼层无异常' : '当前无异常') : '— 等待有效数据'
  }
  if (widget.input === 'event.device') return '— 等待触发'
  if (widget.input === 'selection.device') return '— 请选择设备'
  if (widget.input === 'dialog.device') return '— 尚未打开详情'
  return '— 无可用设备'
}

function dispatch(widget: ProjectWidget, event: string, id: string, pointer?: MouseEvent) {
  if (!id) return
  if (stacked.value) {
    expanded.value = id
    emit('select', id)
    return
  }
  triggered.value = id
  for (const rule of active.value.rules.filter(rule => rule.on === widget.id + '.' + event)) {
    for (const step of rule.do) {
      const node = step.deviceRef ? byDevice(step.deviceRef)?.id :
        step.device === 'selection.device' ? props.selected : step.device === 'dialog.device' ? popup.value?.node : id
      if (!node) continue
      if (step.action === 'select') emit('select',node)
      if (step.action === 'focus') canvas.value?.locate(node)
      if (step.action === 'open' && pointer) {
        const rect = board.value!.getBoundingClientRect()
        const left = (pointer.clientX - rect.left) / scale.value + 24
        const top = (pointer.clientY - rect.top) / scale.value + 24
        popup.value = {id:step.target,node,left:Math.max(8,Math.min(1440,left)),top:Math.max(8,Math.min(624,top))}
      }
    }
  }
}

let origin: { camera?: Scene['defaultCamera']; selected:string; triggered:string } | undefined
watch(() => props.editing, editing => {
  popup.value = undefined
  if (!editing) origin = { camera:canvas.value?.currentCamera(), selected:props.selected, triggered:triggered.value }
  else if (origin) {
    emit('select',origin.selected)
    triggered.value = origin.triggered
    if (origin.camera) canvas.value?.applyView(origin.camera)
    origin = undefined
  }
})
watch(() => props.page, () => { popup.value = undefined })
watch(() => props.page.id, () => {
  origin = undefined
  drag.value = undefined
  triggered.value = ''
  expanded.value = ''
  emit('select', '')
})
watch([() => props.page.id, () => props.initialCamera], () => {
  canvas.value?.applyView(props.initialCamera ?? props.doc.defaultCamera)
}, { flush: 'post' })
watch(stacked, () => { popup.value = undefined })
defineExpose({
  prepare(nodes:Scene['nodes'], signal:AbortSignal) {
    if (!canvas.value) throw Error('三维视图尚未就绪')
    return canvas.value.prepare(nodes,signal)
  },
  snapshot() {
    const panels = [...(board.value?.querySelectorAll('.work-readings') ?? [])]
    return {
      camera:canvas.value?.currentCamera(), projection:canvas.value?.projection(), scroll:host.value?.scrollTop ?? 0,
      panels:panels.map(panel=>panel.scrollTop), expanded:expanded.value,
    }
  },
  restore(view?:{camera?:Scene['defaultCamera'];projection?:{zoom:number;aspect:number};scroll:number;panels:number[];expanded:string}, node?:string) {
    expanded.value = view?.expanded ?? ''
    if (host.value) host.value.scrollTop = view?.scroll ?? 0
    board.value?.querySelectorAll('.work-readings').forEach((panel,i)=>panel.scrollTop=view?.panels[i] ?? 0)
    if (view?.camera) {
      canvas.value?.applyView(view.camera)
      canvas.value?.restoreProjection(view.projection)
    }
    else if (node) canvas.value?.locate(node)
  },
})
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape' && popup.value) {
    event.preventDefault()
    popup.value = undefined
  }
}
const observer = new ResizeObserver(([{contentRect}]) => {
  narrow.value = responsive.value && contentRect.width <= 768
  scale.value = Math.min(contentRect.width / design.width, contentRect.height / design.height)
})
onMounted(() => {
  observer.observe(host.value!)
  window.addEventListener('keydown',escape,true)
})
onBeforeUnmount(() => {
  observer.disconnect()
  window.removeEventListener('keydown',escape,true)
})

const drag = ref<{id:string; x:number; y:number; box:Frame}>()
function start(event: PointerEvent, widget: ProjectWidget) {
  if (event.button !== 0) return
  emit('choose',widget.id)
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  drag.value = { id:widget.id, x:event.clientX, y:event.clientY, box:widget.frame! }
}
function move(event: PointerEvent, widget: ProjectWidget) {
  const state = drag.value
  if (!state || state.id !== widget.id) return
  const others = frames.value.filter(w => w !== widget).map(w => w.frame!)
  state.box = moveFrame(widget.frame!, event.clientX - state.x, event.clientY - state.y, others, scale.value)
}
function finish() {
  if (drag.value) emit('move',drag.value.id,drag.value.box)
  drag.value = undefined
}
function style(widget: ProjectWidget) {
  const box = drag.value?.id === widget.id ? drag.value.box : widget.frame!
  const {left,top} = position(box)
  return { left:left+'px', top:top+'px', width:box.width+'px', height:box.height+'px', zIndex:box.z }
}
</script>
<template>
  <div class="work-host" ref="host" :data-scale="scale" :data-selected="selected" :data-page="page.id"
    :class="{'terminal-stage':terminal || multiLayout, 'terminal-stack':stacked, 'terminal-degraded':degraded}">
    <div class="work-board dcim-main" ref="board" :style="stacked ? {} : {transform:'translate(-50%, -50%) scale('+scale+')'}">
      <div v-if="stacked" class="terminal-heading">
        <div>{{ terminal ? '受管终端' : page.name ?? page.id }} · 只读 <span role="status">{{ terminalStatus ?? readerStatus }}</span></div>
        <button v-if="terminal && narrow && frames.some(w => w.sceneRef)" :aria-expanded="showScene" @click="showScene = !showScene">
          <Box/>{{ showScene ? '收起' : '开启' }} 3D
        </button>
      </div>
      <div v-for="widget in visibleFrames" :key="widget.sceneRef ? 'viewport' : page.id+'.'+widget.id" class="work-widget" :style="stacked ? {} : style(widget)"
        :class="{chosen:editing && widget.id===widgetId, quiet:widget.surface==='quiet', space:widget.sceneRef}"
        :data-widget="widget.id" @pointerdown.capture="editing && emit('choose',widget.id)">
        <Canvas v-if="widget.sceneRef" :ref="el=>canvas=el as InstanceType<typeof Canvas> | undefined" :nodes="query.visibleNodes" :selected="selected"
          :terminal-layout="tagLayout"
          :camera="initialCamera ?? doc.defaultCamera" :environment="doc.environment" :prefix="prefix" :readings="readings" :captions="captions"
          presentation story-active @pick="id=>dispatch(widget,'tap',id)" @double-pick="(id,e)=>dispatch(widget,'doubleTap',id,e)"/>
        <TerminalPlayback v-if="widget.sceneRef && terminalLoop && canvas && !degraded && (canvas.assetState === 'ready' || canvas.assetState === 'partial')"
          :stations="terminalLoop" :canvas="canvas"/>
        <div v-if="!stacked && (editing || !widget.sceneRef || widget.title)" class="work-caption" :class="{draggable:editing}"
          @pointerdown="editing && start($event,widget)" @pointermove="move($event,widget)" @pointerup="finish"
          @pointercancel="drag=undefined">
          {{ widget.type === 'attention@1' && multiScene ? '当前楼层异常' : titleOf(widget) }} <GripHorizontal v-if="editing"/>
        </div>
        <template v-if="!widget.sceneRef">
          <div class="work-readings">
            <button v-for="row in rows(widget)" :key="row.node.id" :aria-pressed="row.node.id===selected"
              @click="dispatch(widget,'activate',row.node.id,$event)">
              <b>{{ row.node.name }}</b>
              <div v-for="(field,i) in row.fields" :key="i" :data-quality="field.reading.quality" :data-status="field.reading.status">
                <span>{{ field.label }} · {{ labels[field.reading.quality] }} · {{ viewerStatusLabel(field.reading) }}</span>
                <strong>{{ formatViewerValue(field.reading.value,field.precision) }} <small v-if="field.reading.value!==null">{{ field.unit }}</small></strong>
              </div>
              <div v-if="row.bar" class="work-bar" :style="{width:row.bar+'%'}"/>
            </button>
            <p v-if="!rows(widget).length">{{ empty(widget) }}</p>
          </div>
        </template>
      </div>
      <section v-if="stacked" class="terminal-devices" :aria-label="multiScene ? '当前场景设备' : '已授权设备'">
        <h2>{{ multiScene ? '当前场景设备' : '已授权设备' }} <span>{{ terminalRows.length }} 台</span></h2>
        <p v-if="!terminalRows.length">{{ multiScene ? '当前场景暂无获准展示的模型' : '暂无已授权设备' }}</p>
        <article v-for="{node,reading,fields} in terminalRows" :key="node.id"
          :data-quality="reading.quality" :data-status="reading.status">
          <button :aria-expanded="expanded === node.id" :aria-controls="'details-'+node.id" @click="toggleDevice(node.id)">
            <b>{{ node.name }}</b><ChevronDown/>
            <span>{{ fields[0].label }} · {{ labels[reading.quality] }} · {{ viewerStatusLabel(reading) }}</span>
            <strong>{{ ledgerReadingValue(reading,fields[0].unit,fields[0].precision) }}</strong>
          </button>
          <dl v-show="expanded === node.id" :id="'details-'+node.id">
            <dt>接收时间</dt><dd>{{ formatLedgerTime(reading.receivedAt) }}</dd>
            <template v-if="reading.reason"><dt>读数说明</dt><dd>{{ reading.reason }}</dd></template>
            <template v-for="(field,i) in fields.slice(1)" :key="i">
              <dt>{{ field.label }}</dt>
              <dd>{{ ledgerReadingValue(field.reading,field.unit,field.precision) }} · {{ labels[field.reading.quality] }} · {{ viewerStatusLabel(field.reading) }}</dd>
            </template>
          </dl>
        </article>
      </section>
      <div v-if="popup && dialog" class="work-widget work-popup" role="dialog" :aria-label="titleOf(dialog)"
        :class="{quiet:dialog.surface==='quiet'}" :style="{left:popup.left+'px',top:popup.top+'px'}">
        <div class="work-caption">{{ titleOf(dialog) }}<button aria-label="关闭详情" @click="popup=undefined"><X/></button></div>
        <div class="work-readings">
          <button v-for="row in rows(dialog)" :key="row.node.id" @click="dispatch(dialog,'activate',row.node.id,$event)">
            <b>{{ row.node.name }}</b>
            <div v-for="(field,i) in row.fields" :key="i" :data-quality="field.reading.quality" :data-status="field.reading.status">
              <span>{{ field.label }} · {{ labels[field.reading.quality] }} · {{ viewerStatusLabel(field.reading) }}</span>
              <strong>{{ formatViewerValue(field.reading.value,field.precision) }} <small v-if="field.reading.value!==null">{{ field.unit }}</small></strong>
            </div>
          </button>
          <p v-if="!rows(dialog).length">{{ empty(dialog) }}</p>
        </div>
      </div>
    </div>
  </div>
</template>
