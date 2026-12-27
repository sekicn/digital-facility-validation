<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { labels, matchedComparison, unavailable, type Readings, type Reading } from '../../packages/data-contract'
import type { Manifest, Model, Scene } from '../../packages/scene-contract'
import { visibleSceneNodes } from '../../packages/scene-contract/visibility'
import { api } from './api'
import './display.css'
import { disconnectReadings, refreshReadings } from './readings'
import Canvas from './Canvas.vue'
import Choice from './Choice.vue'
import { distribution, isLiveMetric, metricFields, metricLayers, palette, type MetricGroup } from './metric-layer'
import { buildSpaces } from './spaces'
import { createStoryPlayback, storyDwellSeconds, type StoryPlaybackState } from './story-playback'
import { buildInspectionQueue, inspectionIndex } from './inspection'
import { createInspectionCsv, inspectionCsvFilename, scopeInspectionEvents } from './inspection-export'
import { filterDeviceLedger, formatLedgerTime, ledgerReadingValue, summarizeDeviceLedger, type DeviceLedgerFilters, type DeviceLedgerRow } from './device-ledger'
import {
  Activity, Layers,
  CircleCheck, Unplug,
  AlertTriangle,
  ClipboardList,
  Box,
  Boxes,
  Clock3,
  Database,
  Download,
  List,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Presentation,
  Play,
  Pause,
  RotateCcw,
  Search,
  Folder,
  ChevronLeft,
  ChevronRight,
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
const inspectionExportMessage = ref('')
const listOpen = ref(true)
const ledgerDialog = ref<HTMLDialogElement>()
const ledgerQuery = ref('')
const ledgerBinding = ref<DeviceLedgerFilters['binding']>('all')
const ledgerQuality = ref<DeviceLedgerFilters['quality']>('all')
const showAllObjects = ref(false)
const objectQuery = ref('')
const objectFilter = ref<'bound' | 'attention' | 'all'>('bound')
const groupFilter = ref('')
const showHint = ref(true)
const storyState = ref<StoryPlaybackState>({ status: 'idle', index: 0, remainingMs: 0 })
const storyOrigin = ref<Scene['defaultCamera']>()
const storyBookmarks = computed(() => doc.value?.cameraBookmarks ?? [])
const storyActive = computed(() => storyState.value.status !== 'idle')
const storyIndex = computed(() => storyState.value.index)
const storyBookmark = computed(() => storyBookmarks.value[storyIndex.value])
const storyRemainingSeconds = computed(() => Math.ceil(storyState.value.remainingMs / 1000))
const storyPlayback = createStoryPlayback({
  now: () => Date.now(),
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: handle => window.clearTimeout(handle as number),
}, {
  onStation(index) {
    const bookmark = storyBookmarks.value[index]
    if (!bookmark) return
    canvas.value?.stopCruise()
    canvas.value?.applyView(bookmark)
  },
  onState(value) {
    storyState.value = value
  },
})
const now = ref(new Date())
let stream: EventSource | undefined
let disposed = false
let attempt = 0
let retry = 0
let clock = 0

function format(value: number | string | boolean | null, precision?: number) {
  return typeof value === 'number' && precision !== undefined ? value.toFixed(precision) : value ?? '—'
}
const nodeLookup = computed(() => new Map((doc.value?.nodes ?? []).map(node => [node.id, node])))
const visibleNodes = computed(() => visibleSceneNodes(doc.value?.nodes ?? []))
const sceneObjects = computed(() => visibleNodes.value.filter((node) => node.kind !== 'group'))
function bindingId(node?: Model) {
  if (!node || !doc.value) return null
  return node.bindingId ?? (node.inherit && node.parentId ? nodeLookup.value.get(node.parentId)?.bindingId : null) ?? null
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
const boundNodes = computed(() => sceneObjects.value.filter(node => bindingId(node)))
const otherNodes = computed(() => sceneObjects.value.filter(node => !bindingId(node)))
const otherNodeIds = computed(() => new Set(otherNodes.value.map(node => node.id)))
const spaces = computed(() => buildSpaces(visibleNodes.value))
const visibleGroups = computed(() => spaces.value.groups)
function groupPath(node: Model) {
  return spaces.value.path(node.id).map(group => group.name).join(' / ')
}
function inGroup(node: Model, id: string) {
  return !id || spaces.value.path(node.id).some(group => group.id === id)
}
const trail = computed(() => spaces.value.path(groupFilter.value))
const children = computed(() => spaces.value.children.get(groupFilter.value) ?? [])
const objectList = ref<HTMLElement>()
const hasObjectFilters = computed(() => !!objectQuery.value || !!groupFilter.value || objectFilter.value !== 'bound')
watch(objectFilter, value => {
  if (value === 'bound') showAllObjects.value = false
  if (value === 'all') showAllObjects.value = true
})
function clearObjectFilters() {
  objectQuery.value = ''
  groupFilter.value = ''
  objectFilter.value = 'bound'
  showAllObjects.value = false
}
const displayed = computed(() => Object.fromEntries(sceneObjects.value.map(node => [node.id, readingFor(node)])))
const captions = computed(() => Object.fromEntries(sceneObjects.value.map(node => {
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
function issueFor(value: Reading, field?: { label: string; unit: string; precision?: number }) {
  const unit = field?.unit ?? ''
  return {
    label: field?.label ?? '主指标',
    unit,
    precision: field?.precision,
    value,
    measurement: matchedComparison(value, unit, field?.precision) ||
      (value.value === null ? '—' : [format(value.value, field?.precision), unit].join(' ').trim()),
    cause: [eventLabel(value), value.reason].filter(Boolean).join(' · '),
  }
}
function issuePriority(issue: ReturnType<typeof issueFor>) {
  return issue.value.status === 'critical' ? 2 : issue.value.status === 'warning' ? 1 : 0
}
const attention = computed(() => {
  const events = boundNodes.value.flatMap(node => {
    const primary = readingFor(node)
    const card = cardFor(node)
    const issues = needsAttention(primary) ? [issueFor(primary, card)] : []
    for (const [index, field] of (card?.fields ?? []).entries()) {
      const value = primary.fields?.[index] ?? (primary.quality === 'live' ? unavailable('no_data') : undefined)
      if (value && needsAttention(value)) issues.push(issueFor(value, field))
    }
    return issues.length ? [{ node, issues: issues.sort((a, b) => issuePriority(b) - issuePriority(a)) }] : []
  })
  return events.sort((a, b) => issuePriority(b.issues[0]) - issuePriority(a.issues[0]))
})
const alertsByNode = computed(() => new Map(attention.value.map(event => [event.node.id, event.issues[0]])))
const ledgerScopeRows = computed<DeviceLedgerRow[]>(() => sceneObjects.value.filter(node => inGroup(node, groupFilter.value)).map(node => {
  const linked = !!bindingId(node)
  const card = cardFor(node)
  const reading = readingFor(node)
  return {
    id: node.id,
    name: node.name,
    path: groupPath(node) || '未分组',
    alias: card?.displayAlias ?? '',
    bound: linked,
    label: card?.label ?? '未配置',
    value: card ? ledgerReadingValue(reading, card.unit, card.precision) : '—',
    quality: reading.quality,
    status: reading.status,
    receivedAt: reading.receivedAt,
    attention: alertsByNode.value.has(node.id),
  }
}))
const filteredLedger = computed(() => filterDeviceLedger(ledgerScopeRows.value, {
  query: ledgerQuery.value,
  binding: ledgerBinding.value,
  quality: ledgerQuality.value,
}))
const ledgerSummary = computed(() => summarizeDeviceLedger(ledgerScopeRows.value, filteredLedger.value))
const ledgerScope = computed(() => {
  const group = groupFilter.value ? nodeLookup.value.get(groupFilter.value) : undefined
  return group ? groupPath(group) : '全部空间'
})
function resetLedgerFilters() {
  ledgerQuery.value = ''
  ledgerBinding.value = 'all'
  ledgerQuality.value = 'all'
}
async function locateLedger(id: string) {
  ledgerDialog.value?.close()
  await reveal(id, true)
}
const inspectionActive = ref(false)
const inspectionCurrentId = ref('')
const inspectionPosition = ref(0)
const inspectionOrigin = ref<{
  camera?: Scene['defaultCamera']
  selected: string
  space: string
  query: string
  filter: typeof objectFilter.value
  all: boolean
  open: boolean
}>()
const inspectionQueue = computed(() => buildInspectionQueue(attention.value))
const inspectionCurrentIndex = computed(() => inspectionIndex(inspectionQueue.value, inspectionCurrentId.value, inspectionPosition.value))
const inspectionCurrent = computed(() => inspectionCurrentIndex.value >= 0 ? inspectionQueue.value[inspectionCurrentIndex.value] : undefined)
const inspectionIssue = computed(() => inspectionCurrent.value?.issues[0])
watch(inspectionQueue, syncInspection)
const spaceCounts = computed(() => spaces.value.count(boundNodes.value, alertsByNode.value))
const localCounts = computed(() => spaceCounts.value.get(groupFilter.value)!)
const listedNodes = computed(() => {
  const nodes = objectFilter.value === 'attention'
    ? attention.value.map(event => event.node)
    : [
      ...attention.value.map(event => event.node),
      ...boundNodes.value.filter(node => !alertsByNode.value.has(node.id)),
      ...(objectFilter.value === 'all' || showAllObjects.value ? otherNodes.value : []),
    ]
  const query = objectQuery.value.trim().toLowerCase()
  if (query && objectFilter.value === 'all') nodes.push(...visibleGroups.value)
  return nodes.filter(node => (!query || node.name.toLowerCase().includes(query)) && inGroup(node, groupFilter.value))
})
const inspectionExportEvents = computed(() => {
  const events = inspectionActive.value ? inspectionQueue.value : scopeInspectionEvents(
    attention.value,
    new Set(listedNodes.value.map(node => node.id)),
  )
  return events.map(event => ({
    path: groupPath(event.node) || '未分组',
    name: event.node.name,
    issues: event.issues,
  }))
})
const inspectionExportScope = computed(() => {
  if (inspectionActive.value) return '当前巡检队列'
  const group = groupFilter.value ? nodeLookup.value.get(groupFilter.value) : undefined
  return group ? groupPath(group) : '全部空间'
})
const inspectionExportFilter = computed(() => {
  if (inspectionActive.value) return '当前巡检队列'
  const filter = { bound: '已绑定设备', attention: '仅异常', all: '全部对象' }[objectFilter.value]
  return ['显示范围=' + filter, objectQuery.value.trim() ? '搜索=' + objectQuery.value.trim() : ''].filter(Boolean).join('；')
})
function exportInspectionCsv() {
  if (!doc.value) return
  const exportedAt = new Date().toISOString()
  const csv = createInspectionCsv({
    sceneName: doc.value.name,
    scope: inspectionExportScope.value,
    filter: inspectionExportFilter.value,
    exportedAt,
    events: inspectionExportEvents.value,
  })
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = inspectionCsvFilename(doc.value.name, exportedAt)
  link.hidden = true
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
  inspectionExportMessage.value = '已生成本地 CSV 快照，未写入服务端或确认记录'
}
const layerKey = ref('')
const layerChoice = computed({ get: () => layerKey.value, set: changeLayer })
const hoverId = ref('')
const layerOrigin = ref<{
  camera?: Scene['defaultCamera']
  selected: string
  space: string
  query: string
  filter: typeof objectFilter.value
  all: boolean
  open: boolean
}>()
const layers = computed(() => doc.value && !props.offline
  ? metricLayers(boundNodes.value.filter(node => inGroup(node, groupFilter.value)), doc.value, bindingId, readingFor)
  : [])
const layer = computed(() => layers.value.find(group => group.key === layerKey.value))
const scale = computed(() => layer.value && distribution(layer.value))
const layerReadings = computed<Readings>(() => Object.fromEntries(
  layer.value?.entries.map(({node, reading}) => [node.id, reading]) ?? [],
))
const layerText = computed<Record<string, string>>(() => Object.fromEntries(
  layer.value?.entries.map(({node, reading, precision}) => [
    node.id, isLiveMetric(reading)
      ? [format(reading.value, precision), layer.value?.unit].join(' ').trim()
      : labels[reading.quality] + ' · —',
  ]) ?? [],
))
function changeLayer(key: string) {
  if (key && inspectionActive.value) endInspection()
  hoverId.value = ''
  if (key && !layerKey.value) {
    layerOrigin.value = {
      camera: canvas.value?.currentCamera(), selected: selected.value, space: groupFilter.value,
      query: objectQuery.value, filter: objectFilter.value, all: showAllObjects.value, open: listOpen.value,
    }
    canvas.value?.stopCruise()
    listOpen.value = true
  }
  layerKey.value = key
  const origin = layerOrigin.value
  if (!key && origin) {
    canvas.value?.stopCruise()
    selected.value = origin.selected
    groupFilter.value = origin.space
    objectQuery.value = origin.query
    objectFilter.value = origin.filter
    showAllObjects.value = origin.all
    listOpen.value = origin.open
    if (origin.camera) canvas.value?.applyView(origin.camera)
    layerOrigin.value = undefined
  }
}
function pickDevice(id: string) {
  void reveal(id, false, !!layerKey.value)
}
const selectedMetricKey = ref('')
const comparisonGroups = computed(() => {
  const groups = new Map<string, MetricGroup>()
  for (const node of visibleNodes.value) {
    if (node.kind === 'group' || !bindingId(node) || !inGroup(node, groupFilter.value)) continue
    const card = cardFor(node)
    if (!card) continue
    for (const field of metricFields(card, readingFor(node))) {
      if (!field.label) continue
      const key = JSON.stringify([field.label, field.unit])
      const group = groups.get(key) ?? { key, label: field.label, unit: field.unit, entries: [] }
      group.entries.push({ node, reading: field.reading, precision: field.precision })
      groups.set(key, group)
    }
  }
  return [...groups.values()].filter(group => {
    if (new Set(group.entries.map(entry => entry.node.id)).size < 2) return false
    const types = new Set(group.entries.filter(entry => entry.reading.value !== null).map(entry => typeof entry.reading.value))
    return types.size === 1 && types.has('number')
  })
})
const currentComparison = computed(() => comparisonGroups.value.find(group => group.key === selectedMetricKey.value) ?? comparisonGroups.value[0])
watch(comparisonGroups, groups => {
  if (!groups.some(group => group.key === selectedMetricKey.value)) selectedMetricKey.value = groups[0]?.key ?? ''
})
const comparisonLiveCount = computed(() => currentComparison.value?.entries.filter(entry => isLiveMetric(entry.reading)).length ?? 0)
const comparisonMax = computed(() => Math.max(0, ...(currentComparison.value?.entries ?? []).filter(entry => isLiveMetric(entry.reading)).map(entry => Math.abs(entry.reading.value as number))))
const rankedComparisonEntries = computed(() => [...(currentComparison.value?.entries ?? [])].sort((a, b) => {
  const live = Number(isLiveMetric(b.reading)) - Number(isLiveMetric(a.reading))
  return live || (isLiveMetric(a.reading) && isLiveMetric(b.reading) ? Number(b.reading.value) - Number(a.reading.value) : 0)
}))
function comparisonBarWidth(reading: Reading) {
  return isLiveMetric(reading) && comparisonMax.value ? Math.abs(reading.value as number) / comparisonMax.value * 100 : 0
}
const summary = computed(() => {
  const readings = boundNodes.value.map(node => ({ node, reading: readingFor(node) }))
  return {
    total: sceneObjects.value.length,
    live: readings.filter(({ reading }) => reading.quality === 'live').length,
    normal: readings.filter(({ node, reading }) =>
      reading.quality === 'live' && reading.status === 'normal' && !alertsByNode.value.has(node.id)).length,
    attention: attention.value.length,
    pending: sceneObjects.value.length - boundNodes.value.length,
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
function enterSpace(id: string) {
  groupFilter.value = id
  if (objectList.value) objectList.value.scrollTop = 0
  const current = item.value
  if (!current || current.kind === 'group' || !inGroup(current, id)) {
    selected.value = listedNodes.value.find(node => node.kind !== 'group')?.id
      ?? sceneObjects.value.find(node => inGroup(node, id))?.id ?? ''
  }
  if (!storyActive.value) canvas.value?.locate(id)
}
function selectFromList(node: Model) {
  if (node.kind === 'group') {
    objectQuery.value = ''
    enterSpace(node.id)
  } else if (layerKey.value) {
    select(node.id, true)
  } else if (visibleGroups.value.length && !objectQuery.value) {
    reveal(node.id, true)
  } else {
    select(node.id)
  }
}
function select(id: string, focus = false) {
  const node = visibleNodes.value.find(node => node.id === id)
  if (!node) return
  if (node.kind === 'group') return enterSpace(id)
  selected.value = id
  if (otherNodeIds.value.has(id)) showAllObjects.value = true
  if (focus && !storyActive.value) canvas.value?.locate(id)
}
async function reveal(id: string, focus = false, keepScope = false) {
  const node = sceneObjects.value.find(node => node.id === id)
  if (!node) return
  if (!keepScope || !inGroup(node, groupFilter.value)) groupFilter.value = spaces.value.path(id).at(-1)?.id ?? ''
  if (visibleGroups.value.length || keepScope) listOpen.value = true
  if (!listedNodes.value.includes(node)) {
    objectQuery.value = ''
    objectFilter.value = bindingId(node) ? 'bound' : 'all'
  }
  select(id, focus)

  await nextTick()
  const list = objectList.value
  const row = list?.querySelector<HTMLElement>('.node[aria-pressed="true"]:not([data-kind="group"])')
  if (list && row) {
    const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (top < 0 || top + row.offsetHeight > list.clientHeight) list.scrollTop += top - list.clientHeight / 2
  }
}
function syncInspection() {
  if (!inspectionActive.value) return
  const queue = inspectionQueue.value
  if (!queue.length) {
    inspectionCurrentId.value = ''
    inspectionPosition.value = 0
    return
  }
  const index = inspectionIndex(queue, inspectionCurrentId.value, inspectionPosition.value)
  const next = queue[index]
  inspectionPosition.value = index
  if (next.node.id !== inspectionCurrentId.value) {
    inspectionCurrentId.value = next.node.id
    void reveal(next.node.id, true)
  }
}
function goInspection(offset: number) {
  const index = inspectionIndex(inspectionQueue.value, inspectionCurrentId.value, inspectionPosition.value, offset)
  if (index < 0) return
  const next = inspectionQueue.value[index]
  inspectionPosition.value = index
  if (next.node.id !== inspectionCurrentId.value) {
    inspectionCurrentId.value = next.node.id
    void reveal(next.node.id, true)
  }
}
function startInspection() {
  if (props.offline || inspectionActive.value || !inspectionQueue.value.length) return
  if (storyActive.value) endStory()
  if (layerKey.value) changeLayer('')
  inspectionOrigin.value = {
    camera: canvas.value?.currentCamera(), selected: selected.value, space: groupFilter.value,
    query: objectQuery.value, filter: objectFilter.value, all: showAllObjects.value, open: listOpen.value,
  }
  inspectionActive.value = true
  inspectionCurrentId.value = ''
  inspectionPosition.value = 0
  canvas.value?.stopCruise()
  objectQuery.value = ''
  groupFilter.value = ''
  objectFilter.value = 'attention'
  showAllObjects.value = false
  listOpen.value = true
  syncInspection()
}
function endInspection() {
  if (!inspectionActive.value) return
  const origin = inspectionOrigin.value
  inspectionActive.value = false
  inspectionCurrentId.value = ''
  inspectionPosition.value = 0
  inspectionOrigin.value = undefined
  canvas.value?.stopCruise()
  if (!origin) return
  selected.value = origin.selected
  groupFilter.value = origin.space
  objectQuery.value = origin.query
  objectFilter.value = origin.filter
  showAllObjects.value = origin.all
  listOpen.value = origin.open
  if (origin.camera) canvas.value?.applyView(origin.camera)
}
async function nodeKeys(event: KeyboardEvent, id: string) {
  const nodes = listedNodes.value
  const index = nodes.findIndex((node) => node.id === id)
  const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  let next = index + offset
  if (event.key === 'Home') next = 0
  if (event.key === 'End') next = nodes.length - 1
  if (!offset && !['Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const node = nodes[Math.max(0, Math.min(nodes.length - 1, next))]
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
function goStory(index: number) {
  storyPlayback.go(index)
}
function startStory() {
  if (inspectionActive.value) endInspection()
  if (layerKey.value) changeLayer('')
  const origin = canvas.value?.currentCamera()
  if (!origin || storyBookmarks.value.length < 2) return
  storyOrigin.value = origin
  storyPlayback.start(storyBookmarks.value)
}
function toggleStoryPlayback() {
  if (storyState.value.status === 'playing') storyPlayback.pause()
  else if (storyState.value.status === 'paused') storyPlayback.resume()
  else if (storyState.value.status === 'completed') storyPlayback.start(storyBookmarks.value)
}
function endStory() {
  storyPlayback.stop()
  if (storyOrigin.value) canvas.value?.applyView(storyOrigin.value)
  storyOrigin.value = undefined
}
function viewerKeys(event: KeyboardEvent) {
  if (ledgerDialog.value?.open) return
  const target = event.target
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
    return
  if (storyActive.value && ['Escape', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.key === 'Escape') endStory()
    else goStory(storyIndex.value + (event.key === 'ArrowRight' ? 1 : -1))
    return
  }
  if (event.key === 'Escape' && inspectionActive.value) {
    endInspection()
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  if (event.key === 'Escape' && layerKey.value) {
    changeLayer('')
    event.preventDefault()
    return
  }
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
    selected.value=(boundNodes.value[0] ?? sceneObjects.value[0])?.id??''
    message.value='离线快照 · 非实时'
   }catch{message.value='离线包缺少清单或读数'}
   return
  }
  const token = props.preview ? '' : location.hash.slice(1)
  if (!props.preview) history.replaceState(null, '', location.pathname + location.search)
  try {
    if (token) await api(prefix + 'session', 'POST', { token })
    doc.value = await api<Manifest>(prefix + 'manifest')
    selected.value = (boundNodes.value[0] ?? sceneObjects.value[0])?.id ?? ''
    if (!disposed) subscribe()
  } catch {
    message.value = '无法打开，请检查网络与分享权限'
  }
})
onBeforeUnmount(() => {
  disposed = true
  storyPlayback.dispose()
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
      <button class="dcim-ledger-open" @click="ledgerDialog?.showModal()"><ClipboardList />设备台账</button>
      <button class="dcim-fullscreen" :aria-label="fullscreen ? '退出全屏' : '进入全屏'" :title="fullscreen ? '退出全屏 · Esc' : '进入全屏 · F'" @click="toggleFullscreen">
        <Minimize2 v-if="fullscreen" /><Maximize2 v-else />{{ fullscreen ? '退出全屏' : '全屏' }}
      </button>
    </header>

    <section class="dcim-summary" aria-label="场景运行摘要">
      <div data-metric="total"><span><Boxes/>监测设备</span><strong>{{ boundNodes.length }}</strong><small>已绑定数据源的对象</small></div>
      <div data-metric="attention" :class="{ active: summary.attention }"><span><AlertTriangle/>异常设备</span><strong>{{ summary.attention }}</strong><small>越限或数据异常</small></div>
      <div data-metric="normal"><span><CircleCheck/>业务正常</span><strong>{{ summary.normal }}</strong><small>主指标正常且无异常</small></div>
      <div data-metric="live"><span><Activity/>主读数实时</span><strong>{{ summary.live }}</strong><small>按新鲜度统计，可含异常</small></div>
    </section>

    <section v-if="!offline && !storyActive && !inspectionActive" class="layer-bar" aria-label="实时数据专题">
      <label><Layers />专题图层
        <select aria-label="专题图层" v-model="layerChoice" :disabled="!layers.length && !layerKey">
          <option value="">普通总览</option>
          <option v-if="layerKey && !layer" :value="layerKey" disabled>当前空间无此指标</option>
          <option v-for="group in layers" :key="group.key" :value="group.key">{{ group.label }}</option>
        </select>
      </label>
      <button v-if="layerKey" @click="changeLayer('')">退出专题</button>
      <div v-if="layer && scale" class="layer-legend">
        <span class="layer-scope">{{ trail.at(-1)?.name ?? '全部空间' }}</span>
        <span>实时 {{ scale.live }} / {{ layer.entries.length }}</span>
        <template v-if="scale.min !== scale.max">
          <span>低 {{ scale.min }}</span>
          <span class="layer-bins" aria-label="从低到高等距分段，数字为设备数">
            <b v-for="(color, index) in palette" :key="color" :style="{background: color}">{{ scale.counts[index] }}</b>
          </span>
          <span>{{ scale.max }} {{ layer.unit }} 高</span>
        </template>
        <span v-else-if="scale.min !== null" :style="{color:palette[2]}">{{ scale.live === 1 ? '单点' : '同值' }} {{ scale.min }} {{ layer.unit }}</span>
        <span v-else>暂无实时数值</span>
        <span v-if="scale.live < layer.entries.length" class="layer-missing">灰色 · 非实时 {{ layer.entries.length - scale.live }}</span>
      </div>
      <small v-else-if="!layers.length">当前空间暂无数值指标</small>
    </section>
    <main class="viewer dcim-main" :style="{ background: doc.environment?.background ?? '#050e17' }">
      <Canvas
        ref="canvas"
        :key="doc.sceneId"
        class="dcim-canvas"
        :nodes="visibleNodes"
        :environment="doc.environment"
        :camera="doc.defaultCamera"
        :bookmarks="doc.cameraBookmarks"
        :selected="selected"
        :prefix="offline ? 'release/models/' : '/api/' + prefix + 'models/'"
        :asset-suffix="offline ? '.glb' : ''"
        :readings="layerKey ? layerReadings : displayed"
        :captions="layerKey ? layerText : captions"
        :layer-colors="layerKey ? scale?.colors ?? {} : undefined"
        :hover-id="hoverId"
        @hover="hoverId = $event"
        :story-active="storyActive || inspectionActive"
        presentation
        @pick="pickDevice"
        @interact="showHint = false"
      >
        <button :disabled="storyBookmarks.length < 2" :title="storyBookmarks.length < 2 ? '至少保存两个相机书签后开始汇报' : '按保存顺序自动汇报，Esc 结束'" @click="startStory"><Presentation />汇报演示</button>
      </Canvas>
      <section v-if="storyActive" class="dcim-story-controls" aria-label="汇报演示" :data-playback="storyState.status">
        <span class="story-progress">第 {{ storyIndex + 1 }} / {{ storyBookmarks.length }} 站</span>
        <strong class="story-title">{{ storyBookmark?.name }}</strong>
        <small v-if="storyState.status==='playing'" class="story-playback-state">自动播放 · 本站 {{ storyBookmark ? storyDwellSeconds(storyBookmark) : 0 }} 秒</small>
        <small v-else-if="storyState.status==='paused'" class="story-playback-state">已暂停 · 剩余 {{ storyRemainingSeconds }} 秒</small>
        <small v-else class="story-playback-state">演示完成 · 停在末站</small>
        <button :disabled="storyIndex===0" @click="goStory(storyIndex-1)"><ChevronLeft />上一站</button>
        <button class="story-play-toggle" @click="toggleStoryPlayback"><Pause v-if="storyState.status==='playing'" /><Play v-else-if="storyState.status==='paused'" /><RotateCcw v-else />{{ storyState.status==='playing'?'暂停':storyState.status==='paused'?'继续':'重新演示' }}</button>
        <button :disabled="storyIndex===storyBookmarks.length-1" :title="storyIndex===storyBookmarks.length-1?'已到最后一站，可结束演示':''" @click="goStory(storyIndex+1)">下一站<ChevronRight /></button>
        <button class="story-end" @click="endStory">结束演示</button>
        <p v-if="storyBookmark?.description" class="story-description">{{ storyBookmark.description }}</p>
      </section>
      <div v-if="showHint" class="dcim-scene-label"><small>拖动旋转 · 滚轮缩放 · 双击聚焦 · F 全屏</small></div>
      <button class="dcim-list-toggle" :aria-label="listOpen ? '收起对象列表' : '展开对象列表'" :title="listOpen ? '收起对象列表' : '展开对象列表'" @click="listOpen = !listOpen">
        <PanelLeftClose v-if="listOpen" /><PanelLeftOpen v-else />
      </button>
      <aside v-if="listOpen" class="viewer-tree dcim-objects" aria-label="场景对象">
        <div class="dcim-panel-heading"><span><List />{{ visibleGroups.length ? '全场监测设备' : '监测设备' }}</span><small>{{ boundNodes.length }}</small></div>
        <div class="dcim-object-filters">
          <label class="dcim-object-search"><Search/><input type="search" aria-label="搜索可见对象" placeholder="搜索名称" v-model="objectQuery" @keydown.esc.stop="!$event.isComposing && (objectQuery = '')" /></label>
          <Choice compact label="显示范围" v-model="objectFilter" :options="[{value:'bound',label:'已绑定设备'},{value:'attention',label:'仅异常'},{value:'all',label:'全部对象'}] as const"/>
          <Choice v-if="visibleGroups.length" compact label="空间分组" :model-value="groupFilter" @update:model-value="enterSpace" :options="[{value:'',label:'全部分组'},...visibleGroups.map(node=>({value:node.id,label:groupPath(node)}))]"/>
        </div>
        <nav v-if="visibleGroups.length" class="space-nav" aria-label="空间导航">
          <div class="space-trail">
            <button :aria-current="!trail.length ? 'location' : undefined" @click="enterSpace('')">全部空间</button>
            <template v-for="group in trail" :key="group.id">
              <ChevronRight />
              <button :aria-current="group.id === groupFilter ? 'location' : undefined" @click="enterSpace(group.id)">{{ group.name }}</button>
            </template>
          </div>
          <div class="space-summary" aria-live="polite">
            <span>监测设备 {{ localCounts.total }}</span>
            <span :class="{ 'space-alert': localCounts.alerts }">异常 {{ localCounts.alerts }}</span>
          </div>
        </nav>
        <div ref="objectList" class="dcim-object-list" role="group" aria-label="选择场景对象">
          <button v-for="group in (objectQuery.trim() ? [] : children)" :key="group.id" class="space-child" :aria-label="'进入空间 ' + group.name" @click="enterSpace(group.id)">
            <Folder /><span>{{ group.name }}</span>
            <small :class="{ 'space-alert': spaceCounts.get(group.id)?.alerts }">{{ spaceCounts.get(group.id)?.total }} 台 · {{ spaceCounts.get(group.id)?.alerts }} 异常</small>
            <ChevronRight />
          </button>
          <template v-for="(node, index) of listedNodes" :key="node.id">
            <div v-if="otherNodeIds.has(node.id) && (index===0 || !otherNodeIds.has(listedNodes[index-1].id))" class="dcim-other-label">其他对象</div>
          <button
            class="node"
            :data-node-id="node.id"
            :class="{ 'layer-hover': layerKey && hoverId === node.id }"
            @pointerenter="$event.pointerType === 'mouse' && layerKey && (hoverId = node.id)"
            @pointerleave="hoverId = ''"
            :data-kind="node.kind"
            :aria-pressed="node.kind==='group' ? groupFilter===node.id : selected === node.id"
            @click="selectFromList(node)"
            @dblclick="select(node.id, true)"
            @keydown="nodeKeys($event, node.id)"
          >
            <Folder v-if="node.kind==='group'" class="node-group-icon" />
            <span v-else-if="layerKey" class="layer-dot" :style="{ background: scale?.colors[node.id] }" />
            <span v-else class="dcim-node-marker" :class="(alertsByNode.get(node.id)?.value ?? readingFor(node)).status" :data-quality="(alertsByNode.get(node.id)?.value ?? readingFor(node)).quality" />
            <span class="node-label">{{ node.name }}<small v-if="groupPath(node)" class="node-path">{{ groupPath(node) }}</small></span>
            <small v-if="node.kind==='group'">分组</small>
            <small v-else-if="layerKey" class="layer-value" :style="{color:scale?.colors[node.id]}">{{ layerText[node.id] ?? '无此指标' }}</small>
            <small v-else>{{ alertsByNode.has(node.id) ? '异常' : labels[readingFor(node).quality] }}</small>
          </button>
          </template>
          <p v-if="!listedNodes.length && !children.length && groupFilter && !objectQuery && objectFilter === 'bound'" class="dcim-empty">此空间暂无监测设备</p>
          <p v-else-if="!listedNodes.length && (!children.length || objectQuery || objectFilter === 'attention')" class="dcim-empty"><span>{{ hasObjectFilters ? '没有符合当前条件的对象。' : '当前没有已绑定设备' }}</span><button v-if="hasObjectFilters" @click="clearObjectFilters">清除搜索与筛选</button></p>
        </div>
        <button v-if="otherNodes.length && objectFilter==='bound'" class="dcim-object-overview" :aria-expanded="showAllObjects" @click="showAllObjects = !showAllObjects">
          <span><Unplug />对象总览 · {{ summary.total }}</span><small data-metric="pending">未绑定 <strong>{{ summary.pending }}</strong></small>
        </button>
      </aside>

      <aside class="viewer-details dcim-detail" aria-label="设备详情">
        <div class="dcim-detail-kicker">对象详情 <span :class="reading.status">主指标 · {{ statusLabel(reading) }}</span></div>
        <h2><Box />{{ item?.name || '对象详情' }}</h2>
        <div v-if="layer && item" class="layer-selection">
          <span>{{ layer.label }}</span>
          <strong :style="{color:scale?.colors[item.id]}">{{ layerText[item.id] ?? '无此指标' }}</strong>
        </div>
        <p v-if="!item" class="dcim-empty">此空间暂无可选对象</p>
        <article v-else :class="reading.status">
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
                <small>{{ reading.fields?.[index] ? eventLabel(reading.fields[index]) : labels[reading.quality==='live'?'no_data':reading.quality] }}</small>
              </dd>
            </template>
          </dl>
          <nav v-if="card?.links?.length" aria-label="设备相关链接">
            <a v-for="link in card.links" :key="link.url" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.label }}</a>
          </nav>
          <div class="dcim-timestamp"><Database /><span>本次接收<small>{{ reading.receivedAt ? new Date(reading.receivedAt).toLocaleString('zh-CN', { hour12: false }) : '尚无接收记录' }}</small></span></div>
          <p v-if="reading.observedAt" class="dcim-observed">采集时间 {{ new Date(reading.observedAt).toLocaleString('zh-CN', { hour12: false }) }}</p>
        </article>
        <details class="dcim-compare">
          <summary>指标对比</summary>
          <div v-if="comparisonGroups.length && currentComparison" class="comparison-content">
            <Choice compact label="对比指标" v-model="selectedMetricKey" :options="comparisonGroups.map(group=>({value:group.key,label:group.label+(group.unit?' · '+group.unit:'')}))"/>
            <small>同标签同单位 · 实时 {{ comparisonLiveCount }} / {{ currentComparison.entries.length }} 个读数</small>
            <div class="comparison-list">
              <button v-for="entry in rankedComparisonEntries" :key="entry.node.id" class="comparison-row" :data-status="entry.reading.status" @click="reveal(entry.node.id, true)">
                <span class="comparison-name">{{ entry.node.name }}</span>
                <strong>{{ format(entry.reading.value, entry.precision) }} <small v-if="entry.reading.value !== null">{{ currentComparison.unit }}</small></strong>
                <small>{{ labels[entry.reading.quality] }}<template v-if="['warning','critical'].includes(entry.reading.status)"> · {{ statusLabel(entry.reading) }}</template></small>
                <i class="comparison-bar" :style="{ width: comparisonBarWidth(entry.reading) + '%' }" />
              </button>
            </div>
          </div>
          <p v-else class="comparison-empty">当前没有同标签、同单位的可比较数值指标。</p>
        </details>
      </aside>

      <section class="dcim-events" :class="{attention:attention.length}" aria-label="越限与数据质量">
        <div class="dcim-event-title"><AlertTriangle /><span>越限与数据质量</span><b>{{ attention.length }}</b></div>
        <div class="inspection-export">
          <button title="仅导出当前授权与范围，不代表确认或正式验收" @click="exportInspectionCsv"><Download />导出当前巡检快照</button>
          <small>当前截面 · CSV</small>
        </div>
        <p v-if="inspectionExportMessage" class="inspection-export-message" role="status">{{ inspectionExportMessage }}</p>
        <template v-if="inspectionActive">
          <div v-if="inspectionCurrent && inspectionIssue" class="inspection-panel">
            <div class="inspection-heading">
              <span class="inspection-progress" aria-live="polite" aria-atomic="true">巡检第 {{ inspectionCurrentIndex + 1 }} / {{ inspectionQueue.length }} 项</span>
              <strong>{{ inspectionCurrent.node.name }}</strong>
            </div>
            <div class="inspection-badges">
              <span :data-status="inspectionIssue.value.status">严重度：{{ inspectionIssue.value.status === 'critical' ? '严重' : inspectionIssue.value.status === 'warning' ? '告警' : '数据异常' }}</span>
              <span :data-quality="inspectionIssue.value.quality">数据质量：{{ labels[inspectionIssue.value.quality] }}</span>
            </div>
            <p class="inspection-reading">{{ inspectionIssue.label }} · {{ inspectionIssue.measurement }}<small v-if="inspectionIssue.cause">{{ inspectionIssue.cause }}</small></p>
            <div class="inspection-actions">
              <button :disabled="inspectionCurrentIndex <= 0" @click="goInspection(-1)"><ChevronLeft />上一项</button>
              <button :disabled="inspectionCurrentIndex >= inspectionQueue.length - 1" @click="goInspection(1)">下一项<ChevronRight /></button>
              <button class="inspection-end" @click="endInspection">退出巡检</button>
            </div>
          </div>
          <div v-else class="inspection-empty" role="status">
            <p>当前异常已清零，没有待巡检对象。</p>
            <button @click="endInspection">退出并恢复</button>
          </div>
        </template>
        <template v-else>
          <div v-if="attention.length" class="dcim-event-list">
            <button v-for="event in attention" :key="event.node.id" @click="reveal(event.node.id, true)">
              <strong>{{ event.node.name }}</strong>
              <span class="dcim-event-issues">
                <span v-for="(issue, index) in event.issues" :key="index" class="dcim-event-issue" :data-status="issue.value.status">
                  <span>{{ issue.label }} {{ issue.measurement }}</span><small>{{ issue.cause }}</small>
                </span>
              </span>
            </button>
          </div>
          <button v-if="attention.length && !offline" class="inspection-start" @click="startInspection">定位最高优先级异常</button>
          <p v-else>{{ summary.live ? '当前未检测到越限或数据异常' : '当前没有实时读数' }}</p>
        </template>
      </section>
      <div class="dcim-release-meta">发布版本 {{ doc.sceneVersionId?.slice(0,8) || '预览草稿' }}<span>最后接收 {{ lastReceived ? new Date(lastReceived).toLocaleTimeString('zh-CN', { hour12: false }) : '—' }}</span></div>
    </main>
    <dialog ref="ledgerDialog" class="device-ledger-dialog" aria-labelledby="device-ledger-title">
      <div class="ledger-header">
        <h1 id="device-ledger-title">设备台账</h1>
        <button type="button" @click="ledgerDialog?.close()">关闭</button>
      </div>
      <p class="ledger-scope">当前授权范围：{{ ledgerScope }} · 只读当前截面</p>
      <form class="ledger-filters" role="search" aria-label="台账筛选" @submit.prevent>
        <label for="ledger-search">搜索对象、路径、别名或指标</label>
        <input id="ledger-search" name="query" type="search" v-model="ledgerQuery" autocomplete="off" autofocus />
        <label for="ledger-binding">绑定状态</label>
        <select id="ledger-binding" name="binding" v-model="ledgerBinding">
          <option value="all">全部绑定状态</option><option value="bound">已绑定</option><option value="unbound">未绑定</option>
        </select>
        <label for="ledger-quality">数据质量</label>
        <select id="ledger-quality" name="quality" v-model="ledgerQuality">
          <option value="all">全部质量</option><option value="attention">仅异常（含质量异常）</option>
          <option value="live">实时</option><option value="stale">过期</option><option value="offline">离线</option>
          <option value="no_data">无数据</option><option value="error">数据错误</option><option value="unauthorized">未授权</option>
        </select>
        <button type="button" @click="resetLedgerFilters">清除筛选</button>
      </form>
      <div class="ledger-summary">当前空间 {{ ledgerSummary.scopeTotal }} 台 · 筛选 {{ ledgerSummary.shown }} 台 · 已绑定 {{ ledgerSummary.bound }} · 未绑定 {{ ledgerSummary.unbound }} · 异常 {{ ledgerSummary.attention }}</div>
      <div v-if="filteredLedger.length" class="ledger-table-wrapper" tabindex="0" role="region" aria-labelledby="ledger-table-caption">
        <table>
          <caption id="ledger-table-caption">当前空间设备与实例清单</caption>
          <thead><tr><th scope="col">设备 / 对象</th><th scope="col">全路径</th><th scope="col">绑定状态</th><th scope="col">主指标</th><th scope="col">当前读数</th><th scope="col">数据质量</th><th scope="col">最后接收</th><th scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="row in filteredLedger" :key="row.id">
              <th scope="row"><strong>{{ row.name }}</strong><small>别名：{{ row.alias || '—' }}</small></th>
              <td data-label="全路径">{{ row.path }}</td>
              <td data-label="绑定状态">{{ row.bound ? '已绑定' : '未绑定' }}</td>
              <td data-label="主指标">{{ row.label }}</td>
              <td data-label="当前读数">{{ row.value }}</td>
              <td data-label="数据质量"><span :data-quality="row.quality">{{ labels[row.quality] }}</span><small v-if="['critical', 'warning'].includes(row.status)">{{ row.status === 'critical' ? '严重' : '告警' }}</small></td>
              <td data-label="最后接收">{{ formatLedgerTime(row.receivedAt) }}</td>
              <td data-label="操作"><button type="button" @click="locateLedger(row.id)">定位</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="ledger-empty">
        <p>{{ ledgerSummary.scopeTotal ? '没有符合筛选条件的设备。' : '当前空间没有设备或对象。' }}</p>
        <button v-if="ledgerSummary.scopeTotal" type="button" @click="resetLedgerFilters">清除筛选</button>
      </div>
    </dialog>
  </div>
</template>
