<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Choice from './Choice.vue'
import MultiChoice from './MultiChoice.vue'
import { anchors, frameOrigin, position, projectComponentRegistry, type ProjectWidget, type ProjectPage, type ProjectQuery, type Frame } from '../../packages/project-contract'
import { titleOf } from './work-layout'

const props = defineProps<{
  widget: ProjectWidget
  page: ProjectPage
  devices: { id: string; name: string }[]
  scene: string
}>()
const emit = defineEmits<{
  patch: [value: Partial<ProjectWidget>]
  toggle: [index: number]
  recipe: [kind: 'select' | 'open' | 'focus']
  remove: []
  try: []
}>()
const anchorNames = { topLeft: '左上', topRight: '右上', bottomLeft: '左下', bottomRight: '右下', center: '中心' }
const dimensions = { x: 'X', y: 'Y', width: '宽度', height: '高度', z: '层级' }
const queries = {
  'selection.device': '当前选中设备', 'event.device': '触发对象', 'scope.devices': '当前空间',
  'dialog.device': '弹窗对象', fixed: '固定设备', collection: '指定集合',
}
type Source = keyof typeof queries
const mode = ref<Source>()
const refs = ref<string[]>([])
const error = ref('')
const sources = computed(() => {
  const registry = projectComponentRegistry[props.widget.type as keyof typeof projectComponentRegistry]
  const modes: Source[] = [...registry.inputs]
  if (registry.deviceRef) modes.push('fixed')
  if (modes.includes('scope.devices')) modes.push('collection')
  return modes.map(value => ({ value, label: queries[value] }))
})
watch(() => props.widget, widget => {
  mode.value = widget.deviceRef ? 'fixed' : widget.deviceRefs ? 'collection' : widget.input
  refs.value = widget.deviceRefs ?? []
  error.value = ''
}, { immediate: true })

function applyBinding(input?: ProjectQuery, deviceRef?: string, deviceRefs?: string[]) {
  error.value = ''
  if (deviceRefs && !deviceRefs.length) {
    error.value = '集合至少需要一台设备，原绑定仍生效'
    return
  }
  emit('patch', { input, deviceRef, deviceRefs })
}
function setMode(next: Source) {
  mode.value = next
  error.value = ''
  if (next === 'fixed' || next === 'collection') {
    refs.value = props.widget.deviceRefs ?? []
    if (!props.devices.length) error.value = '当前空间没有可绑定设备，原绑定仍生效'
    return
  }
  applyBinding(next)
}
function anchor(value: Frame['anchor']) {
  const box = props.widget.frame!
  const { left, top } = position(box)
  const origin = frameOrigin({ ...box, anchor: value })
  emit('patch', { frame: { ...box, anchor: value, x: Math.round(left - origin.x), y: Math.round(top - origin.y) } })
}
function dimension(key: keyof typeof dimensions, event: Event) {
  const input = event.target as HTMLInputElement
  const box = props.widget.frame!
  const value = input.valueAsNumber
  input.value = String(box[key])
  emit('patch', { frame: { ...box, [key]: value } })
}
const events: Record<string, string> = { tap: '单击', doubleTap: '双击', activate: '单击' }
const actions = { select: '选择', open: '打开详情', focus: '定位' }
const rules = computed(() => props.page.rules.map((rule, index) => ({ ...rule, index }))
  .filter(rule => rule.on.startsWith(props.widget.id + '.')))
const recipes = computed(() => [
  { value:'select', label:'选择设备' },
  { value:'focus', label:'选择并定位模型' },
  { value:'open', label:'选择并打开详情', disabled:!props.page.widgets.some(w=>w.type==='detailDialog@1') },
] as const)
const recipe = computed(() => {
  if (rules.value.length !== 1) return
  const steps = rules.value[0].do
  if (steps.length > 2 || steps[0].action !== 'select' || steps.some(s=>s.device !== 'event.device')) return
  return steps.at(-1)?.action
})
</script>
<template>
  <div class="work-panel work-properties">
    <div class="work-heading"><strong>组件属性</strong><code>{{ widget.id }}</code></div>
    <div class="work-group">
      <h3>内容</h3>
      <label>标题<input :value="widget.title || ''" :placeholder="titleOf(widget)" maxlength="48"
        @change="emit('patch', { title: ($event.target as HTMLInputElement).value.trim() || undefined })" /></label>
      <Choice v-if="widget.type === 'metric@1'" label="图表" :model-value="widget.chart ?? 'values'"
        :options="[{value:'values',label:'指标数值'}, {value:'bars',label:'同单位条形图'}] as const"
        @update:model-value="emit('patch', {chart:$event})"/>
    </div>
    <div class="work-group">
      <h3>数据</h3>
      <div v-if="widget.sceneRef">当前空间 · {{ scene }}</div>
      <template v-else>
        <Choice label="数据范围" :options="sources" :model-value="mode" @update:model-value="setMode"/>
        <Choice v-if="mode === 'fixed'" label="选择设备" :model-value="widget.deviceRef"
          :options="devices.map(d => ({value:d.id,label:d.name}))" @update:model-value="applyBinding(undefined,$event)"/>
        <template v-if="mode === 'collection'">
          <MultiChoice label="集合设备" :options="devices" v-model="refs"/>
          <button class="outline" @click="applyBinding(undefined,undefined,refs)">应用集合</button>
        </template>
        <div v-if="error" class="work-warning" role="alert">{{ error }}</div>
        <small v-else-if="mode === 'fixed' && !widget.deviceRef || mode === 'collection' && !widget.deviceRefs">确认设备前沿用原绑定</small>
        <small v-else>缺值显示 — 和实际数据状态</small>
      </template>
    </div>
    <div class="work-group">
      <h3>外观</h3>
      <Choice v-if="!widget.sceneRef" label="面板" :model-value="widget.surface ?? 'solid'"
        :options="[{value:'solid',label:'石墨灰'}, {value:'quiet',label:'半透明'}] as const"
        @update:model-value="emit('patch', {surface:$event})"/>
      <template v-if="widget.frame">
        <Choice label="锚点" :model-value="widget.frame.anchor" :options="anchors.map(value=>({value,label:anchorNames[value]}))" @update:model-value="anchor"/>
        <div class="work-numbers">
          <label v-for="(name,key) in dimensions" :key="key">{{ name }}
            <input type="number" :step="key==='z'?1:8" :value="widget.frame[key]" @change="dimension(key,$event)"/>
          </label>
        </div>
      </template>
      <small v-else>跟随双击位置，靠边时自动内收</small>
    </div>
    <div class="work-group">
      <h3>交互</h3>
      <template v-if="widget.type==='metric@1' || widget.type==='attention@1'">
        <Choice label="单击联动配方" :options="recipes" :model-value="recipe" @update:model-value="emit('recipe',$event)"/>
        <small>替换本组件单击规则，可撤销</small>
      </template>
      <label v-for="rule in rules" :key="rule.index" class="row">
        <input type="checkbox" :checked="!rule.disabled" @change="emit('toggle',rule.index)" />
        {{ events[rule.on.split('.')[1]] }} · {{ rule.do.map(step=>actions[step.action]).join('、') }}
      </label>
      <small v-if="!rules.length">跟随数据范围更新</small>
      <button class="outline" @click="emit('try')">试一下</button>
      <button v-if="!widget.sceneRef" @click="emit('remove')">移除组件</button>
    </div>
  </div>
</template>
