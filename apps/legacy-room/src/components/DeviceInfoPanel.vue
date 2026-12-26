<script setup lang="ts">
import type { CabinetAlarm, CabinetAsset, CabinetDevice, DevicePortState, DeviceState } from '../types'

const props = defineProps<{
  cabinet: CabinetAsset
  device: CabinetDevice
  alarms: CabinetAlarm[]
  acknowledgedIds: string[]
}>()

const emit = defineEmits<{
  back: []
  acknowledge: [alarmId: string]
}>()

const stateLabels: Record<DeviceState, string> = {
  normal: '运行正常',
  fault: '设备故障',
  offline: '设备离线',
}

const portStateLabels: Record<DevicePortState, string> = {
  connected: '已接通',
  alarm: '接口告警',
  disconnected: '接口断开',
}

function isAcknowledged(alarmId: string) {
  return props.acknowledgedIds.includes(alarmId)
}
</script>

<template>
  <aside class="alarm-panel panel device-info-panel" aria-labelledby="device-info-heading">
    <header class="panel-heading device-detail-heading">
      <div>
        <p class="section-kicker">DEVICE CONTEXT</p>
        <h2 id="device-info-heading">设备当前详情</h2>
      </div>
      <button type="button" class="back-button" @click="emit('back')">← 返回总览</button>
    </header>

    <div class="device-info-identity">
      <p>{{ cabinet.id }} · {{ device.unit }}</p>
      <h3>{{ device.name }}</h3>
      <code>{{ device.id }}</code>
      <span :class="['device-detail-state', `state-${device.state}`]"><i aria-hidden="true" />{{ stateLabels[device.state] }}</span>
    </div>

    <dl class="device-info-metadata">
      <div><dt>所属区域</dt><dd>{{ cabinet.zone }}</dd></div>
      <div><dt>设备 U 位</dt><dd><code>{{ device.unit }}</code></dd></div>
      <div><dt>电源状态</dt><dd :class="device.powerConnected ? 'power-on-text' : 'power-off-text'">{{ device.powerConnected ? '电源已接通' : '电源未接通' }}</dd></div>
      <div><dt>当前功耗</dt><dd>{{ device.powerConsumption.toFixed(2) }} kW</dd></div>
      <div><dt>噪音水平</dt><dd>{{ device.noise }} dB</dd></div>
    </dl>

    <section class="device-interface-section" aria-labelledby="interface-heading">
      <div class="subsection-heading"><h3 id="interface-heading">接口状态</h3><span>{{ device.ports.length }} 个接口</span></div>
      <ul class="device-interface-list">
        <li v-for="port in device.ports" :key="port.id">
          <span><i :class="`port-${port.state}`" aria-hidden="true" /><strong>{{ port.label }}</strong><small>{{ port.id }}</small></span>
          <span :class="`port-${port.state}`">{{ portStateLabels[port.state] }}</span>
        </li>
      </ul>
    </section>

    <section class="related-alarms device-related-alarms" aria-labelledby="device-alarm-heading">
      <div class="subsection-heading"><h3 id="device-alarm-heading">关联告警</h3><span>{{ alarms.length }} 项</span></div>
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
      <div v-if="!alarms.length" class="no-related-alarm"><span aria-hidden="true">✓</span><p>当前设备无关联告警</p></div>
    </section>

    <p class="acknowledge-note"><i aria-hidden="true">i</i>设备状态与告警确认状态独立，确认不会恢复设备。</p>
  </aside>
</template>
