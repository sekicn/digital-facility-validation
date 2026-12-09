<script setup lang="ts">
import { computed, ref } from 'vue'
import type { CabinetAlarm } from '../types'

const props = defineProps<{
  alarms: CabinetAlarm[]
  selectedCabinetId: string
  acknowledgedIds: string[]
}>()

const emit = defineEmits<{
  locate: [alarm: CabinetAlarm]
}>()

type AlarmFilter = 'all' | 'pending' | 'acknowledged'
const filter = ref<AlarmFilter>('all')
const filteredAlarms = computed(() => props.alarms.filter((alarm) => {
  const acknowledged = props.acknowledgedIds.includes(alarm.id)
  if (filter.value === 'pending') return !acknowledged
  if (filter.value === 'acknowledged') return acknowledged
  return true
}))

function acknowledgedCount() {
  return props.acknowledgedIds.length
}
</script>

<template>
  <aside class="alarm-panel panel" aria-labelledby="alarm-heading">
    <header class="panel-heading">
      <div>
        <p class="section-kicker">ALARM QUEUE</p>
        <h2 id="alarm-heading">告警列表</h2>
      </div>
      <span class="count-badge">{{ alarms.length - acknowledgedIds.length }} 待处理</span>
    </header>

    <div class="alarm-filters" aria-label="告警筛选">
      <button type="button" :aria-pressed="filter === 'all'" @click="filter = 'all'">
        全部 <span>{{ alarms.length }}</span>
      </button>
      <button type="button" :aria-pressed="filter === 'pending'" @click="filter = 'pending'">
        待确认 <span>{{ alarms.length - acknowledgedCount() }}</span>
      </button>
      <button type="button" :aria-pressed="filter === 'acknowledged'" @click="filter = 'acknowledged'">
        已确认 <span>{{ acknowledgedCount() }}</span>
      </button>
    </div>

    <p class="panel-instruction">选择告警，定位关联机柜</p>
    <ul v-if="filteredAlarms.length" class="alarm-list">
      <li v-for="alarm in filteredAlarms" :key="alarm.id">
        <button
          type="button"
          class="alarm-card"
          :class="[`severity-${alarm.severity}`, { selected: selectedCabinetId === alarm.cabinetId }]"
          :aria-pressed="selectedCabinetId === alarm.cabinetId"
          @click="emit('locate', alarm)"
        >
          <span class="alarm-card-top">
            <span class="severity-label">
              <i aria-hidden="true" />{{ alarm.severity === 'critical' ? '严重' : '注意' }}
            </span>
            <time>{{ alarm.occurredAt }}</time>
          </span>
          <span class="alarm-title-row">
            <strong>{{ alarm.title }}</strong>
            <span class="alarm-asset">{{ alarm.cabinetId }}</span>
          </span>
          <span class="alarm-description">{{ alarm.description }}</span>
          <span class="alarm-card-bottom">
            <code>{{ alarm.id }}</code>
            <span :class="['ack-state', { acknowledged: acknowledgedIds.includes(alarm.id) }]">
              {{ acknowledgedIds.includes(alarm.id) ? '已确认 · 状态保持' : '待确认' }}
            </span>
          </span>
        </button>
      </li>
    </ul>
    <div v-else class="empty-state">
      <span class="empty-state-icon" aria-hidden="true">✓</span>
      <strong>当前筛选下无告警</strong>
      <p>可切换筛选条件查看其他记录。</p>
    </div>
    <footer class="alarm-panel-footer">
      <span class="keyboard-hint">点击列表项</span>
      <span aria-hidden="true">→</span>
      <span>同步场景与详情</span>
    </footer>
  </aside>
</template>
