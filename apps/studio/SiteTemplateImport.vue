<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import type { ProjectDocument } from '../../packages/project-contract'
import {
  bindSiteTemplate, parseSiteTemplate, siteTemplateContent, siteTemplateLimit,
  type SiteMappings, type SiteTemplateFile,
} from '../../packages/project-contract/site-template'
import { api } from './api'
import { templateNames } from './work-layout'

const props = defineProps<{ sceneId: string; sceneName: string; dirty: boolean }>()
const emit = defineEmits<{ imported: [work: { id: string; document: ProjectDocument }] }>()
type Target = { id: string; name: string; fields: { id: string; label: string; unit: string }[] }
const dialog = ref<HTMLDialogElement>()
const template = shallowRef<SiteTemplateFile>()
const targets = shallowRef<Target[]>([])
const mapping = ref<SiteMappings>({})
const busy = ref(false)
const error = ref('')
const pending = computed(() => (template.value?.slots ?? []).filter(slot => !mapped(slot.id)).length)

function mapped(id: string) {
  const entry = mapping.value[id]
  return entry.deviceRef && entry.fields.every(Boolean)
}

async function open(file: File) {
  if (file.size > siteTemplateLimit) throw Error('跨站作品包超过 64 KiB')
  let candidate: unknown
  try { candidate = JSON.parse(await file.text()) }
  catch { throw Error('跨站作品包 JSON 格式错误') }
  const next = parseSiteTemplate(candidate)
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(siteTemplateContent(next)))
    const checksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    if (checksum !== next.checksum) throw Error('跨站作品包校验值不符，文件可能已被改动')
  }
  targets.value = await api<Target[]>('manage/work-templates/targets?scene=' + encodeURIComponent(props.sceneId))
  mapping.value = Object.fromEntries(next.slots.map(slot => [slot.id, {
    deviceRef: '', fields: Array<string>(slot.metrics).fill(''),
  }]))
  template.value = next
  error.value = ''
  dialog.value?.showModal()
}

function changeDevice(id: string, event: Event) {
  const entry = mapping.value[id]
  entry.deviceRef = (event.target as HTMLSelectElement).value
  entry.fields.fill('')
}
function options(id: string, index: number) {
  const entry = mapping.value[id]
  return targets.value.find(target => target.id === entry.deviceRef)?.fields.filter(field =>
    (index === 0 ? field.id === 'value' : field.id !== 'value') &&
    !entry.fields.some((used, i) => i !== index && used === field.id)) ?? []
}
async function submit() {
  if (!template.value || busy.value || pending.value) return
  busy.value = true
  error.value = ''
  try {
    bindSiteTemplate(template.value, props.sceneId, mapping.value)
    for (const entry of Object.values(mapping.value)) {
      const target = targets.value.find(target => target.id === entry.deviceRef)
      if (!target || entry.fields.some(id => !target.fields.some(field => field.id === id)))
        throw Error('请选择当前目标场景已授权的设备与指标')
    }
    const work = await api<{ id: string; document: ProjectDocument }>('manage/work-templates/import', 'POST', {
      scene: props.sceneId, template: template.value, mapping: mapping.value, confirmed: true,
    })
    dialog.value?.close()
    emit('imported', work)
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="app-dialog site-template-dialog" aria-label="导入跨站作品包"
    @cancel="busy && $event.preventDefault()">
    <template v-if="template">
      <h2>导入跨站作品包</h2>
      <p>目标场景　{{ sceneName }} · {{ templateNames[template.layout.page.template!.id] }}</p>
      <p>确认后创建独立作品。请把每个槽位绑定到当前场景的设备和指标。</p>
      <p v-if="dirty">当前作品的未保存改动会保留为本地草稿。</p>
      <p v-if="!targets.length" class="work-warning">此场景暂无可发布设备。请先绑定数据来源、可见模型和主指标。</p>
      <p role="status">{{ pending ? pending + ' 个设备槽位待绑定' : '所有槽位已绑定，可以创建新作品' }}</p>
      <form @submit.prevent="submit">
        <fieldset v-for="(slot, i) in template.slots" :key="slot.id" :disabled="busy">
          <legend>设备槽位 {{ i + 1 }} · {{ mapped(slot.id) ? '已绑定' : '待绑定' }}</legend>
          <label>目标设备 {{ i + 1 }}
            <select :value="mapping[slot.id].deviceRef" @change="changeDevice(slot.id, $event)">
              <option value="">选择已授权设备</option>
              <option v-for="target in targets" :key="target.id" :value="target.id"
                :disabled="target.fields.length < slot.metrics || Object.entries(mapping).some(([id, entry]) => id !== slot.id && entry.deviceRef === target.id)">
                {{ target.name }}{{ target.fields.length < slot.metrics ? '（已配置字段不足）' : '' }}
              </option>
            </select>
          </label>
          <label v-for="metric in slot.metrics" :key="metric">
            {{ metric === 1 ? '主指标' : '附加指标 ' + (metric - 1) }} · 槽位 {{ i + 1 }}
            <select v-model="mapping[slot.id].fields[metric - 1]" :disabled="!mapping[slot.id].deviceRef">
              <option value="">待绑定</option>
              <option v-for="field in options(slot.id, metric - 1)" :key="field.id" :value="field.id">
                {{ field.label }} {{ field.unit }}
              </option>
            </select>
          </label>
        </fieldset>
        <p v-if="error" class="work-warning" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="dialog?.close()">取消</button>
          <button class="primary" :disabled="busy || !!pending">确认导入为新作品</button>
        </div>
      </form>
    </template>
  </dialog>
</template>

<style scoped>
.site-template-dialog { width: min(610px, 94vw); max-height: 85dvh; }
fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 12px 0; padding: 12px; }
label { display: grid; grid-template-columns: 10em minmax(0, 1fr); align-items: center; gap: 8px; margin: 6px 0; }
select { width: 100%; min-height: 36px; padding-inline: 8px; }
@media (max-width: 480px) { label { grid-template-columns: 1fr; } }
</style>
