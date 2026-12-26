<script setup lang="ts">
import type { CabinetAlarm, CabinetAsset, CabinetState, DeviceState } from '../types'

const props = defineProps<{
  cabinet: CabinetAsset
  alarms: CabinetAlarm[]
  acknowledgedIds: string[]
  selectedDeviceId: string
}>()

const emit = defineEmits<{
  acknowledge: [alarmId: string]
  inspectDevice: [deviceId: string]
}>()

const cabinetStateLabels: Record<CabinetState, string> = {
  normal: '运行正常',
  warning: '注意',
  fault: '故障',
  offline: '离线',
}

const deviceStateLabels: Record<DeviceState, string> = {
  normal: '正常',
  fault: '故障',
  offline: '离线',
}

function isAcknowledged(alarmId: string) {
  return props.acknowledgedIds.includes(alarmId)
}
</script>

<template>
  <aside id="asset-details" class="asset-panel panel" aria-labelledby="asset-heading">
    <header class="panel-heading">
      <div>
        <p class="section-kicker">ASSET PROFILE</p>
        <h2 id="asset-heading">资产详情</h2>
      </div>
      <span :class="['asset-state', `state-${cabinet.state}`]"><i aria-hidden="true" />{{ cabinetStateLabels[cabinet.state] }}</span>
    </header>

    <div class="asset-identity">
      <div><p>当前机柜</p><strong>{{ cabinet.id }}</strong></div>
      <div class="asset-temperature" :class="{ unavailable: cabinet.state === 'offline' }">
        <p>进风温度</p>
        <strong>{{ cabinet.state === 'offline' ? '—' : cabinet.temperature.toFixed(1) }}<small v-if="cabinet.state !== 'offline'">°C</small></strong>
      </div>
    </div>

    <dl class="asset-metadata">
      <div><dt>所属区域</dt><dd>{{ cabinet.zone }}</dd></div>
      <div><dt>设备状态</dt><dd :class="`text-${cabinet.state}`">{{ cabinetStateLabels[cabinet.state] }}</dd></div>
      <div><dt>柜内设备</dt><dd>{{ cabinet.devices.length }} 台 · {{ cabinet.devices.filter(device => device.state === 'offline').length }} 台离线</dd></div>
    </dl>

    <section class="device-section" aria-labelledby="device-heading">
      <div class="subsection-heading"><h3 id="device-heading">柜内设备 U 位</h3><span>点击定位三维设备</span></div>
      <div class="device-table-wrap">
        <table class="device-table">
          <caption class="visually-hidden">{{ cabinet.id }} 柜内设备及 U 位</caption>
          <thead><tr><th scope="col">U 位</th><th scope="col">设备</th><th scope="col">状态</th></tr></thead>
          <tbody>
            <tr v-for="device in cabinet.devices" :key="device.id" :class="{ selected: selectedDeviceId === device.id }">
              <td><code>{{ device.unit }}</code></td>
              <td>
                <button
                  type="button"
                  class="device-inspect"
                  :aria-pressed="selectedDeviceId === device.id"
                  @click="emit('inspectDevice', device.id)"
                >
                  <strong>{{ device.name }}</strong>
                  <small>{{ device.id }} · 三维查看</small>
                </button>
              </td>
              <td><span :class="['device-state', `state-${device.state}`]"><i aria-hidden="true" />{{ deviceStateLabels[device.state] }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="related-alarms" aria-labelledby="related-alarm-heading">
      <div class="subsection-heading"><h3 id="related-alarm-heading">关联告警</h3><span>{{ alarms.length }} 项</span></div>
      <article v-for="alarm in alarms" :key="alarm.id" :class="['related-alarm', `severity-${alarm.severity}`]">
        <div class="related-alarm-heading"><strong>{{ alarm.title }}</strong><span>{{ alarm.severity === 'critical' ? '严重' : '注意' }}</span></div>
        <p>{{ alarm.reading }}</p>
        <div class="alarm-action-row">
          <span :class="{ acknowledged: isAcknowledged(alarm.id) }">{{ isAcknowledged(alarm.id) ? '已确认 · 故障未恢复' : '等待处置确认' }}</span>
          <button type="button" class="acknowledge-button" :disabled="isAcknowledged(alarm.id)" @click="emit('acknowledge', alarm.id)">
            {{ isAcknowledged(alarm.id) ? '已确认' : '确认告警' }}
          </button>
        </div>
      </article>
      <div v-if="!alarms.length" class="no-related-alarm"><span aria-hidden="true">✓</span><p>当前机柜无关联告警</p></div>
    </section>

    <p class="acknowledge-note"><i aria-hidden="true">i</i>确认仅记录处置进度，不会恢复设备状态。</p>
  </aside>
</template>
