<script setup lang="ts">
import { computed } from 'vue'
import type { CabinetAsset, CabinetDevice, DevicePortState, DeviceState } from '../types'

const props = defineProps<{
  cabinet: CabinetAsset
  device: CabinetDevice
}>()

const emit = defineEmits<{
  back: []
  selectDevice: [deviceId: string]
}>()

const stateLabels: Record<DeviceState, string> = {
  normal: '运行正常',
  fault: '设备故障',
  offline: '设备离线',
}

const portStateLabels: Record<DevicePortState, string> = {
  connected: '接通',
  alarm: '告警',
  disconnected: '断开',
}

const stateColor = computed(() => ({
  normal: '#58dfb1',
  fault: '#ff7076',
  offline: '#b87986',
}[props.device.state]))

function portColor(state: DevicePortState) {
  return {
    connected: '#63efb5',
    alarm: '#ff6570',
    disconnected: '#56343c',
  }[state]
}
</script>

<template>
  <aside class="asset-panel panel device-2d-panel" aria-labelledby="device-2d-heading">
    <header class="panel-heading device-detail-heading">
      <div>
        <p class="section-kicker">DEVICE ELEVATION</p>
        <h2 id="device-2d-heading">设备 2D 视图</h2>
      </div>
      <button type="button" class="back-button" @click="emit('back')">← 返回总览</button>
    </header>

    <section class="device-front-section" aria-labelledby="device-front-heading">
      <div class="subsection-heading">
        <h3 id="device-front-heading">{{ device.name }}</h3>
        <span>{{ device.unit }}</span>
      </div>
      <svg
        class="device-front-svg"
        viewBox="0 0 640 220"
        role="img"
        :aria-label="`${device.id} 前面板，${stateLabels[device.state]}，${device.powerConnected ? '电源已接通' : '电源未接通'}`"
      >
        <defs>
          <linearGradient id="device-metal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#334b58" />
            <stop offset="0.45" stop-color="#1b303c" />
            <stop offset="1" stop-color="#0c1b25" />
          </linearGradient>
          <linearGradient id="device-face" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#0b1820" />
            <stop offset="0.5" stop-color="#142a35" />
            <stop offset="1" stop-color="#0b1820" />
          </linearGradient>
        </defs>
        <rect x="5" y="5" width="630" height="210" rx="12" fill="url(#device-metal)" :stroke="stateColor" stroke-width="2" />
        <rect x="28" y="28" width="584" height="164" rx="7" fill="url(#device-face)" stroke="#49636f" />
        <rect x="10" y="67" width="20" height="82" rx="4" fill="#526d79" />
        <rect x="610" y="67" width="20" height="82" rx="4" fill="#526d79" />
        <circle cx="20" cy="42" r="3" fill="#8aa0a9" />
        <circle cx="620" cy="42" r="3" fill="#8aa0a9" />
        <circle cx="20" cy="178" r="3" fill="#8aa0a9" />
        <circle cx="620" cy="178" r="3" fill="#8aa0a9" />
        <text x="45" y="57" fill="#d9e9ed" font-size="18" font-weight="650">{{ device.id }}</text>
        <text x="590" y="57" text-anchor="end" :fill="stateColor" font-size="14">{{ stateLabels[device.state] }}</text>
        <path d="M45 67H490" stroke="#2b424e" />

        <g v-for="(port, index) in device.ports" :key="port.id">
          <rect :x="52 + index * 112" y="84" width="88" height="48" rx="5" fill="#050c11" stroke="#4a606b" />
          <path
            :d="`M${62 + index * 112} 94h68M${62 + index * 112} 103h68M${62 + index * 112} 112h68`"
            stroke="#263c47"
            stroke-width="3"
          />
          <rect :x="62 + index * 112" y="119" width="66" height="5" rx="2" fill="#324a56" />
          <circle :cx="65 + index * 112" cy="145" r="6" :fill="portColor(port.state)" />
          <text :x="80 + index * 112" y="150" fill="#b5c9d1" font-size="13">{{ port.label }}</text>
          <text :x="96 + index * 112" y="174" text-anchor="middle" :fill="portColor(port.state)" font-size="12">{{ portStateLabels[port.state] }}</text>
        </g>

        <circle cx="558" cy="108" r="24" fill="#08131b" :stroke="device.powerConnected ? '#63efb5' : '#82424d'" stroke-width="2" />
        <path d="M558 90v18m-10-12a15 15 0 1 0 20 0" :stroke="device.powerConnected ? '#63efb5' : '#82424d'" stroke-width="3" fill="none" />
        <text x="558" y="151" text-anchor="middle" :fill="device.powerConnected ? '#63efb5' : '#b87986'" font-size="12">{{ device.powerConnected ? '电源接通' : '电源断开' }}</text>
        <text x="45" y="202" fill="#68848f" font-size="11">{{ device.unit }} · {{ device.powerConsumption.toFixed(2) }} kW · {{ device.noise }} dB</text>
      </svg>
      <p class="front-panel-note">接口与电源灯使用当前模拟设备状态，红色表示告警，暗红色表示断开。</p>
    </section>

    <section class="rack-2d-section" aria-labelledby="rack-2d-heading">
      <div class="subsection-heading"><h3 id="rack-2d-heading">机柜 U 位分布</h3><span>点击切换设备</span></div>
      <div class="rack-2d-frame">
        <span class="rack-rail rack-rail-left" aria-hidden="true" />
        <span class="rack-rail rack-rail-right" aria-hidden="true" />
        <button
          v-for="item in cabinet.devices"
          :key="item.id"
          type="button"
          class="rack-2d-device"
          :class="{ selected: item.id === device.id }"
          :aria-pressed="item.id === device.id"
          @click="emit('selectDevice', item.id)"
        >
          <span class="rack-2d-unit"><code>{{ item.unit }}</code></span>
          <span class="rack-2d-body">
            <span class="rack-2d-name">{{ item.name }}</span>
            <span class="rack-2d-mini-face" aria-hidden="true">
              <i v-for="port in item.ports" :key="port.id" :style="{ backgroundColor: portColor(port.state) }" />
            </span>
          </span>
          <span :class="['rack-2d-state', `state-${item.state}`]">{{ stateLabels[item.state] }}</span>
        </button>
      </div>
      <p class="rack-2d-note">切换设备后，左侧详情与三维模型同步更新。</p>
    </section>
  </aside>
</template>
