<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { cabinetAssets } from '../data/assets'
import { defaultLayerStates } from '../scene/EnvironmentLayers'
import { RoomRenderer } from '../scene/RoomRenderer'
import type { SceneHoverTarget } from '../scene/RoomRenderer'
import type { CabinetState, SceneLayer } from '../types'

const props = defineProps<{
  selectedCabinetId: string
  selectedDeviceId: string
  focusToken: number
  deviceFocusToken: number
}>()

const emit = defineEmits<{
  select: [cabinetId: string]
  selectDevice: [cabinetId: string, deviceId: string]
}>()

const stateLabels: Record<CabinetState, string> = {
  normal: '正常',
  warning: '注意',
  fault: '故障',
  offline: '离线',
}

const layerLabels: { id: SceneLayer; label: string }[] = [
  { id: 'temperature', label: '温度云图' },
  { id: 'airflow', label: '通风气流' },
  { id: 'power', label: '能耗' },
  { id: 'noise', label: '噪音' },
  { id: 'links', label: '设备链路' },
]

const container = ref<HTMLElement | null>(null)
const viewMode = ref<'scene' | 'list'>('scene')
const rendererAvailable = ref(true)
const hoverTarget = ref<SceneHoverTarget | null>(null)
const layerStates = reactive<Record<SceneLayer, boolean>>({ ...defaultLayerStates })
const doorOpen = ref(false)
const deviceExtracted = ref(false)
let roomRenderer: RoomRenderer | null = null

onMounted(() => {
  if (!container.value) return
  try {
    roomRenderer = new RoomRenderer(
      container.value,
      (cabinetId, deviceId) => {
        if (deviceId) emit('selectDevice', cabinetId, deviceId)
        else emit('select', cabinetId)
      },
      (target) => { hoverTarget.value = target },
      () => syncModelControls(),
    )
    roomRenderer.setSelectedCabinet(props.selectedCabinetId)
    syncModelControls()
  } catch {
    rendererAvailable.value = false
    viewMode.value = 'list'
    roomRenderer = null
  }
})

watch(viewMode, (mode) => {
  roomRenderer?.setActive(mode === 'scene')
})

watch(() => props.selectedCabinetId, (cabinetId) => {
  roomRenderer?.setSelectedCabinet(cabinetId)
  syncModelControls()
})

watch(() => props.selectedDeviceId, syncModelControls)

watch(() => props.focusToken, async (token) => {
  if (!token || !rendererAvailable.value) return
  viewMode.value = 'scene'
  await nextTick()
  roomRenderer?.focusCabinet(props.selectedCabinetId)
  syncModelControls()
})

watch(() => props.deviceFocusToken, async (token) => {
  if (!token || !rendererAvailable.value) return
  viewMode.value = 'scene'
  await nextTick()
  roomRenderer?.focusDevice(props.selectedCabinetId, props.selectedDeviceId)
  syncModelControls()
})

onBeforeUnmount(() => {
  roomRenderer?.dispose()
  roomRenderer = null
})

function syncModelControls() {
  doorOpen.value = roomRenderer?.isCabinetDoorOpen(props.selectedCabinetId) ?? false
  deviceExtracted.value = roomRenderer?.isDeviceExtracted(props.selectedCabinetId, props.selectedDeviceId) ?? false
}

function toggleDoor() {
  doorOpen.value = roomRenderer?.toggleCabinetDoor(props.selectedCabinetId) ?? false
}

function toggleDevice() {
  deviceExtracted.value = roomRenderer?.toggleDeviceExtraction(props.selectedCabinetId, props.selectedDeviceId) ?? false
  if (deviceExtracted.value) doorOpen.value = true
}

function toggleLayer(layer: SceneLayer) {
  layerStates[layer] = !layerStates[layer]
  roomRenderer?.setLayer(layer, layerStates[layer])
}

async function resetView() {
  if (!rendererAvailable.value) return false
  viewMode.value = 'scene'
  await nextTick()
  roomRenderer?.resetView()
  return true
}

async function resetValidationView() {
  if (!rendererAvailable.value) return
  viewMode.value = 'scene'
  await nextTick()
  roomRenderer?.resetModelState()
  roomRenderer?.resetView()
  Object.assign(layerStates, defaultLayerStates)
  doorOpen.value = false
  deviceExtracted.value = false
}

async function enterPresentation() {
  if (!rendererAvailable.value) return false
  viewMode.value = 'scene'
  await nextTick()
  roomRenderer?.setActive(true)
  return true
}

defineExpose({ resetView, resetValidationView, enterPresentation })
</script>

<template>
  <section class="scene-panel panel" :class="{ 'list-active': viewMode === 'list' }" aria-labelledby="scene-heading">
    <header class="panel-heading scene-heading">
      <div>
        <p class="section-kicker">SPATIAL ASSET MAP</p>
        <h2 id="scene-heading">机房空间</h2>
      </div>
      <div class="view-switch" aria-label="场景视图">
        <button type="button" :aria-pressed="viewMode === 'scene'" :disabled="!rendererAvailable" @click="viewMode = 'scene'">三维视图</button>
        <button type="button" :aria-pressed="viewMode === 'list'" @click="viewMode = 'list'">资产列表</button>
      </div>
    </header>

    <div v-if="rendererAvailable" v-show="viewMode === 'scene'" class="model-toolbar">
      <div class="model-layers" aria-label="三维模型图层">
        <span>模型图层</span>
        <button
          v-for="layer in layerLabels"
          :key="layer.id"
          type="button"
          :aria-pressed="layerStates[layer.id]"
          @click="toggleLayer(layer.id)"
        >{{ layer.label }}</button>
      </div>
      <div class="model-actions">
        <button type="button" @click="toggleDoor">{{ doorOpen ? '关闭柜门' : '打开柜门' }}</button>
        <button type="button" :aria-label="`${deviceExtracted ? '收回' : '抽离'}设备 ${selectedDeviceId}`" @click="toggleDevice">
          {{ deviceExtracted ? '收回设备' : '抽离设备' }}
        </button>
      </div>
    </div>

    <div v-if="!rendererAvailable" class="webgl-notice" role="status">
      <strong>当前为列表验证模式</strong>
      <span>WebGL 不可用，资产选择、告警定位与确认流程仍可验证。</span>
    </div>

    <div v-show="viewMode === 'scene'" class="scene-stage">
      <div ref="container" class="scene-canvas" />
      <div class="scene-overlay scene-location" aria-hidden="true">
        <span class="location-mark" />
        <span>A / B 区</span>
        <small>两排 · 12 个机柜</small>
      </div>
      <div
        v-if="hoverTarget && viewMode === 'scene'"
        class="scene-tooltip"
        :style="{ left: `${hoverTarget.x + 14}px`, top: `${hoverTarget.y + 14}px` }"
      >
        {{ hoverTarget.deviceId ?? hoverTarget.cabinetId }} · {{ hoverTarget.deviceId ? '抽拉并查看接口' : '点击查看资产' }}
      </div>
      <div class="scene-legend" aria-label="机柜状态图例">
        <span><i class="legend-dot normal" />正常</span>
        <span><i class="legend-dot warning" />注意</span>
        <span><i class="legend-dot fault" />故障</span>
        <span><i class="legend-dot offline" />离线</span>
      </div>
      <p class="scene-help">拖动旋转 · 滚轮缩放 · 双击机柜开门 · 点击设备抽拉 · 双击空白复位</p>
    </div>

    <div v-show="viewMode === 'list'" class="asset-grid-wrap">
      <p class="list-mode-help">选择机柜后，右侧详情与关联告警将同步更新。</p>
      <ul class="asset-grid" aria-label="机柜资产列表">
        <li v-for="cabinet in cabinetAssets" :key="cabinet.id">
          <button
            type="button"
            class="asset-grid-item"
            :class="[`state-${cabinet.state}`, { selected: selectedCabinetId === cabinet.id }]"
            :aria-pressed="selectedCabinetId === cabinet.id"
            @click="emit('select', cabinet.id)"
          >
            <span class="asset-grid-top"><strong>{{ cabinet.id }}</strong><i class="status-dot" aria-hidden="true" /></span>
            <span>{{ cabinet.zone }}</span>
            <span class="asset-grid-bottom">
              <b>{{ stateLabels[cabinet.state] }}</b>
              <span>{{ cabinet.state === 'offline' ? '—' : `${cabinet.temperature.toFixed(1)}°C` }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>

    <footer class="scene-statusbar">
      <span>当前选中 <strong>{{ selectedCabinetId }}</strong><em>{{ selectedDeviceId.split('-').pop() }}</em></span>
      <span class="scene-status-source"><i />模拟设备数据</span>
    </footer>
  </section>
</template>
