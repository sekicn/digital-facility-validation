<script setup lang="ts">
import { computed, ref } from 'vue'
import AlarmPanel from './components/AlarmPanel.vue'
import AssetPanel from './components/AssetPanel.vue'
import DeviceInfoPanel from './components/DeviceInfoPanel.vue'
import Device2DPanel from './components/Device2DPanel.vue'
import RoomScene from './components/RoomScene.vue'
import { cabinetAlarms } from './data/alarms'
import { cabinetAssets, deviceById } from './data/assets'
import { useVerificationStore } from './stores/verification'
import type { CabinetAlarm } from './types'

const store = useVerificationStore()
const roomScene = ref<InstanceType<typeof RoomScene> | null>(null)
const focusToken = ref(0)
const deviceFocusToken = ref(0)
const resetToken = ref(0)
const selectedDeviceId = ref('A-01-SV')
const deviceDetailMode = ref(false)
const presentationMode = ref(false)
const lastAction = ref('验证状态已就绪')
const acknowledgedIds = computed(
  () => cabinetAlarms.filter((alarm) => store.isAcknowledged(alarm.id)).map((alarm) => alarm.id),
)
const selectedAlarms = computed(
  () => cabinetAlarms.filter((alarm) => alarm.cabinetId === store.selectedCabinetId.value),
)
const selectedDevice = computed(
  () => deviceById.get(selectedDeviceId.value) ?? cabinetAssets[0].devices[1],
)

function selectCabinet(cabinetId: string) {
  store.selectCabinet(cabinetId)
  deviceDetailMode.value = false
  selectedDeviceId.value = `${cabinetId}-SV`
  lastAction.value = `已选择机柜 ${cabinetId}，资产详情已同步`
}

function locateAlarm(alarm: CabinetAlarm) {
  store.selectCabinet(alarm.cabinetId)
  deviceDetailMode.value = false
  selectedDeviceId.value = alarm.cabinetId === 'B-04' ? 'B-04-ST' : `${alarm.cabinetId}-SV`
  focusToken.value += 1
  lastAction.value = `已定位 ${alarm.cabinetId} · ${alarm.title}`
}

function selectDevice(cabinetId: string, deviceId: string) {
  store.selectCabinet(cabinetId)
  selectedDeviceId.value = deviceId
  deviceDetailMode.value = true
  deviceFocusToken.value += 1
  lastAction.value = `已在三维场景抽离 ${deviceId}，接口与电源状态已呈现`
}

function inspectDevice(deviceId: string) {
  selectDevice(store.selectedCabinetId.value, deviceId)
}

function closeDeviceDetail() {
  deviceDetailMode.value = false
  roomScene.value?.resetView()
  lastAction.value = '已返回机房总览'
}

function acknowledgeAlarm(alarmId: string) {
  const alarm = cabinetAlarms.find((item) => item.id === alarmId)
  if (!alarm || store.isAcknowledged(alarmId)) return
  store.acknowledgeAlarm(alarmId)
  lastAction.value = `${alarm.cabinetId} 告警已确认，设备状态保持不变`
}

async function togglePresentation() {
  if (presentationMode.value) {
    presentationMode.value = false
    lastAction.value = '已恢复悬浮控制台'
    return
  }
  const entered = await roomScene.value?.enterPresentation()
  if (entered === false) {
    lastAction.value = '当前为列表验证模式，无法进入三维纯享模式'
    return
  }
  presentationMode.value = true
  lastAction.value = '纯享模式：双击机柜开门，点击设备抽拉，双击空白恢复全景'
}

async function resetView() {
  const restored = await roomScene.value?.resetView()
  lastAction.value = restored === false ? '当前为列表验证模式，无需重置三维视角' : '视角已恢复至机房全景'
}

function resetValidationState() {
  store.resetValidationState()
  deviceDetailMode.value = false
  selectedDeviceId.value = 'A-01-SV'
  resetToken.value += 1
  roomScene.value?.resetValidationView()
  lastAction.value = '验证状态已重置，可重新执行验证流程'
}
</script>

<template>
  <a class="skip-link" href="#asset-details">跳至资产详情</a>
  <div class="app-shell canvas-console" :class="{ 'presentation-mode': presentationMode, 'device-detail-mode': deviceDetailMode }">
    <RoomScene
      ref="roomScene"
      :selected-cabinet-id="store.selectedCabinetId.value"
      :selected-device-id="selectedDeviceId"
      :focus-token="focusToken"
      :device-focus-token="deviceFocusToken"
      @select="selectCabinet"
      @select-device="selectDevice"
    />

    <header class="app-header">
      <div class="brand-block">
        <div class="brand-mark" aria-hidden="true"><svg viewBox="0 0 40 40"><path d="M10 7h20v26H10zM15 13h10M15 19h10M15 25h6" /><circle cx="25" cy="26" r="1" /></svg></div>
        <div><p class="brand-overline">DIGITAL FACILITY / VALIDATION</p><h1>数字机房业务验证台</h1></div>
        <span class="environment-badge"><i />验证环境 · 模拟数据</span>
      </div>
      <div class="header-actions">
        <button type="button" class="button-secondary" :aria-pressed="presentationMode" @click="togglePresentation">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" /></svg>纯享模式
        </button>
        <button type="button" class="button-secondary" @click="resetView"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 8a6 6 0 1 1 1 6M4 8V3m0 5h5" /></svg>重置视角</button>
        <button type="button" class="button-primary" @click="resetValidationState"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v3m0 8v3M3 10h3m8 0h3M5 5l2 2m6 6 2 2m0-10-2 2m-6 6-2 2" /></svg>重置验证状态</button>
      </div>
    </header>

    <main class="console-shell">
      <section class="metrics" aria-label="验证指标">
        <article class="metric-card">
          <div class="metric-icon cyan" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 3h12v18H6zM9 7h6M9 11h6M9 15h3" /></svg></div>
          <div class="metric-copy"><p>资产数</p><strong>{{ cabinetAssets.length }}<small>个机柜</small></strong></div><span class="metric-meta">A / B 两排</span>
        </article>
        <article class="metric-card">
          <div class="metric-icon green" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 12h4l2-6 4 12 2-6h4" /></svg></div>
          <div class="metric-copy"><p>在线设备数</p><strong>{{ store.onlineDeviceCount.value }}<small>/ {{ store.totalDeviceCount.value }} 台</small></strong></div><span class="metric-meta"><i class="live-dot" />模拟设备数据</span>
        </article>
        <article class="metric-card alarm-metric">
          <div class="metric-icon amber" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4 3 20h18L12 4Zm0 5v5m0 3v1" /></svg></div>
          <div class="metric-copy"><p>待确认告警数</p><strong>{{ store.pendingAlarmCount.value }}<small>条记录</small></strong></div><span class="metric-meta">确认不等于恢复</span>
        </article>
      </section>

      <div class="workspace">
        <AlarmPanel v-if="!deviceDetailMode" :key="resetToken" :alarms="cabinetAlarms" :selected-cabinet-id="store.selectedCabinetId.value" :acknowledged-ids="acknowledgedIds" @locate="locateAlarm" />
        <DeviceInfoPanel
          v-else
          :cabinet="store.selectedCabinet.value"
          :device="selectedDevice"
          :alarms="selectedAlarms"
          :acknowledged-ids="acknowledgedIds"
          @back="closeDeviceDetail"
          @acknowledge="acknowledgeAlarm"
        />
        <AssetPanel
          v-if="!deviceDetailMode"
          :cabinet="store.selectedCabinet.value"
          :alarms="selectedAlarms"
          :acknowledged-ids="acknowledgedIds"
          :selected-device-id="selectedDeviceId"
          @acknowledge="acknowledgeAlarm"
          @inspect-device="inspectDevice"
        />
        <Device2DPanel
          v-else
          :cabinet="store.selectedCabinet.value"
          :device="selectedDevice"
          @back="closeDeviceDetail"
          @select-device="(deviceId) => selectDevice(store.selectedCabinetId.value, deviceId)"
        />
      </div>
    </main>

    <footer class="app-footer">
      <span><i class="footer-status" />验证环境运行中</span><p role="status" aria-live="polite">{{ lastAction }}</p><span>本地状态 · 不接入生产设备</span>
    </footer>

    <button v-if="presentationMode" type="button" class="presentation-exit" @click="togglePresentation">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7h4V3m6 0v4h4M7 17v-4H3m14 0h-4v4" /></svg>
      退出纯享
    </button>
    <p v-if="presentationMode" class="presentation-help">拖动旋转 · 滚轮缩放 · 双击机柜开门 · 点击设备抽拉 · 双击空白复位</p>
  </div>
</template>
