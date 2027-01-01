<script setup lang="ts">
import { computed } from 'vue'
import { formatLedgerTime, ledgerReadingValue } from './device-ledger'
import { formatHistoryTime, historySegments, type HistoryBody, type HistoryPoint } from './history-view'

const props = defineProps<{ history: HistoryBody }>()
const width = 640
const height = 220
const left = 48
const right = 16
const top = 16
const bottom = 32
const values = computed(() => props.history.points.filter(point => point.value !== null).map(point => point.value as number))
const limits = computed(() => {
  const min = Math.min(...values.value)
  const max = Math.max(...values.value)
  if (!values.value.length) return { min: 0, max: 1 }
  const margin = min === max ? Math.max(1, Math.abs(max) * 0.1) : (max - min) * 0.1
  return { min: min - margin, max: max + margin }
})
function x(point: HistoryPoint) {
  const from = Date.parse(props.history.from)
  const to = Date.parse(props.history.to)
  const ratio = to > from ? (Date.parse(point.start) - from) / (to - from) : 0
  return left + ratio * (width - left - right)
}
function y(value: number) {
  const { min, max } = limits.value
  return top + (max - value) / (max - min) * (height - top - bottom)
}
const segments = computed(() => historySegments(props.history.points).map(segment => ({
  points: segment.map(point => `${x(point)},${y(point.value as number)}`).join(' '),
  dots: segment,
})))
const value = (point: HistoryPoint) => ledgerReadingValue({ value: point.value }, props.history.unit, props.history.precision)
const statusText = computed(() => ({
  ok: '', empty: '当前时间窗没有真实历史样本',
  stale: '历史来源暂时断线，未返回新样本',
  unavailable: '未配置可信历史来源或上游未提供历史样本',
}[props.history.status]))
const sync = computed(() => props.history.source.lastSuccessAt ? formatLedgerTime(props.history.source.lastSuccessAt) : '尚无成功同步')
</script>
<template>
  <figure class="history-figure">
    <template v-if="history.status==='ok'">
      <svg class="history-chart" :viewBox="`0 0 ${width} ${height}`" role="img" :aria-label="history.label + '历史趋势图，单位' + history.unit">
        <title>{{ history.label }}历史趋势，{{ history.sampleCount }} 个真实样本，完整率 {{ Math.round(history.completeness * 100) }}%</title>
        <line :x1="left" :x2="width-right" :y1="height-bottom" :y2="height-bottom" class="history-axis"/>
        <line :x1="left" :x2="left" :y1="top" :y2="height-bottom" class="history-axis"/>
        <text :x="4" :y="top+4" class="history-axis-label">{{ ledgerReadingValue({value:limits.max},history.unit,history.precision) }}</text>
        <text :x="4" :y="height-bottom" class="history-axis-label">{{ ledgerReadingValue({value:limits.min},history.unit,history.precision) }}</text>
        <g v-for="(segment,index) in segments" :key="index">
          <polyline v-if="segment.dots.length>1" :points="segment.points" fill="none" class="history-line"/>
          <circle v-for="point in segment.dots" :key="point.start" :cx="x(point)" :cy="y(point.value as number)" r="4" class="history-dot" :data-value="point.value" :data-start="point.start">
            <title>{{ formatHistoryTime(point.start,history.timeZone) }} · {{ value(point) }} · {{ point.sampleCount }} 个样本</title>
          </circle>
        </g>
        <text :x="left" :y="height-8" class="history-axis-label">{{ formatHistoryTime(history.from,history.timeZone) }}</text>
        <text :x="width-right" :y="height-8" text-anchor="end" class="history-axis-label">{{ formatHistoryTime(history.to,history.timeZone) }}</text>
      </svg>
      <div class="history-table-scroll" tabindex="0" role="region" aria-label="历史样本点，可滚动">
        <table>
          <caption>真实历史样本点 · 空桶不插值</caption>
          <thead><tr><th scope="col">开始</th><th scope="col">结束</th><th scope="col">数值</th><th scope="col">样本数</th></tr></thead>
          <tbody><tr v-for="point in history.points" :key="point.start">
            <td><time :datetime="point.start">{{ formatHistoryTime(point.start,history.timeZone) }}</time></td>
            <td><time :datetime="point.end">{{ formatHistoryTime(point.end,history.timeZone) }}</time></td>
            <td>{{ value(point) }}</td><td>{{ point.sampleCount }}</td>
          </tr></tbody>
        </table>
      </div>
    </template>
    <p v-else class="history-state" :class="'history-'+history.status" role="status">{{ statusText }}<small v-if="history.source.reason">{{ history.source.reason }}</small></p>
    <figcaption>
      <span>{{ history.sampleCount }} 个真实样本 · 完整率 {{ Math.round(history.completeness * 100) }}% · 末次同步 {{ sync }}</span>
      <small>{{ formatHistoryTime(history.from,history.timeZone) }}–{{ formatHistoryTime(history.to,history.timeZone) }} · {{ history.timeZone }} · {{ history.intervalSeconds }} 秒 · {{ history.aggregation }} · {{ history.source.source }}</small>
    </figcaption>
  </figure>
</template>
<style scoped>
.history-figure { display:grid; gap:10px; margin:0; }
.history-chart { width:100%; height:auto; min-height:180px; background:#0b1623; border:1px solid #263d52; border-radius:8px; }
.history-axis { stroke:#49647c; stroke-width:1; }
.history-axis-label { fill:#a7bdd1; font-size:10px; }
.history-line { stroke:#55d6f5; stroke-width:2; stroke-linejoin:round; stroke-linecap:round; }
.history-dot { fill:#90e5ff; stroke:#0b1623; stroke-width:1; }
.history-table-scroll { max-height:180px; overflow:auto; }
table { width:100%; border-collapse:collapse; font-size:12px; }
caption { text-align:left; color:#c4d8e8; padding:4px 0; }
th,td { padding:6px 8px; border-bottom:1px solid #263d52; text-align:left; white-space:nowrap; }
thead { position:sticky; inset-block-start:0; z-index:1; background:#101c2b; }
th { color:#90b5ca; font-weight:500; }
.history-state { display:grid; gap:6px; margin:0; padding:18px 12px; border:1px solid #3b526b; border-radius:8px; color:#c4d8e8; background:#132235; }
.history-state small { color:#a7bdd1; }
.history-stale { color:#f2c879; }
.history-error,.history-unavailable { color:#ffa79f; }
figcaption { display:grid; gap:4px; color:#c4d8e8; font-size:12px; line-height:1.5; }
figcaption small { color:#a7bdd1; overflow-wrap:anywhere; }
</style>
