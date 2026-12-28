<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-vue-next'
import { projectStations, type TerminalLoop } from '../../packages/project-contract'
import type { Scene } from '../../packages/scene-contract'
import Choice from './Choice.vue'
import { storyDwellSeconds } from './story-playback'

type Bookmark = NonNullable<Scene['cameraBookmarks']>[number]
const props = defineProps<{ bookmarks: Bookmark[]; loop?: TerminalLoop }>()
const emit = defineEmits<{ apply: [loop: TerminalLoop] }>()
const dialog = ref<HTMLDialogElement>()
const enabled = ref(false)
const stations = ref<TerminalLoop['stations']>([])
const next = computed(() => props.bookmarks.find(b => !stations.value.some(s => s.bookmarkId === b.id)))
const projected = computed(() => projectStations({ enabled: enabled.value, stations: stations.value }, props.bookmarks))
const seconds = Array.from({ length: 59 }, (_, i) => ({ value: i + 2, label: (i + 2) + ' 秒' }))

function station(bookmark: Bookmark) {
  return { bookmarkId: bookmark.id, dwellSeconds: storyDwellSeconds(bookmark) }
}
function open() {
  enabled.value = props.loop?.enabled ?? false
  stations.value = props.loop?.stations.map(item => ({ ...item })) ?? props.bookmarks.slice(0, 2).map(station)
  dialog.value?.showModal()
}
function options(index: number) {
  const items = props.bookmarks.map(b => ({
    value: b.id, label: b.name,
    disabled: stations.value.some((s, i) => i !== index && s.bookmarkId === b.id),
  }))
  const value = stations.value[index].bookmarkId
  if (!items.some(item => item.value === value)) items.unshift({ value, label: '书签已删除', disabled: true })
  return items
}
function move(index: number, offset: number) {
  const [item] = stations.value.splice(index, 1)
  stations.value.splice(index + offset, 0, item)
}
function apply() {
  emit('apply', { enabled: enabled.value, stations: stations.value.map(item => ({ ...item })) })
  dialog.value?.close()
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="app-dialog loop-settings" aria-label="终端轮播">
    <h2>终端轮播</h2>
    <p>选择当前场景的 2–3 个相机书签。发布后，受管终端按顺序循环播放，交互结束 10 秒后恢复。</p>
    <p v-if="bookmarks.length < 2" class="work-warning">请先返回场景，调整视角并用「保存相机书签」保存至少两个镜头。</p>
    <template v-if="stations.length >= 2">
      <button class="loop-switch" role="switch" :aria-checked="enabled" aria-label="开启循环播放" @click="enabled = !enabled">
        <span/>循环播放 · {{ enabled ? '已开启' : '已关闭' }}
      </button>
      <div v-for="(item, i) in stations" :key="item.bookmarkId" class="loop-station">
        <Choice :label="'第 ' + (i + 1) + ' 站'" :options="options(i)" v-model="item.bookmarkId"/>
        <Choice :label="'停留时间 ' + (i + 1)" :options="seconds" v-model="item.dwellSeconds"/>
        <button :disabled="!i" :aria-label="'上移第 ' + (i + 1) + ' 站'" @click="move(i, -1)"><ArrowUp/></button>
        <button :disabled="i === stations.length - 1" :aria-label="'下移第 ' + (i + 1) + ' 站'" @click="move(i, 1)"><ArrowDown/></button>
        <button v-if="stations.length === 3" :aria-label="'移除第 ' + (i + 1) + ' 站'" @click="stations.splice(i, 1)"><X/></button>
        <small v-if="!projected[i]" class="work-warning">第 {{ i + 1 }} 站已失效，播放时将跳过。全部失效时显示默认全景。</small>
      </div>
      <button v-if="stations.length === 2 && next" class="outline" @click="stations.push(station(next))"><Plus/>添加第三站</button>
      <p v-else-if="stations.length === 2">在场景中再保存一个书签即可添加第三站。</p>
    </template>
    <div class="dialog-actions">
      <button @click="dialog?.close()">取消</button>
      <button class="primary" :disabled="stations.length < 2" @click="apply">应用配置</button>
    </div>
  </dialog>
</template>

<style scoped>
dialog.loop-settings { width: min(600px, 94vw); }
p { color: var(--muted); line-height: 1.6; }
.loop-station { display: grid; grid-template-columns: minmax(0,1fr) 116px 36px 36px 36px; align-items: end; gap: 8px; margin: 16px 0; }
.loop-station small { grid-column: 1 / -1; }
.loop-station :deep(.choice) { margin-bottom: 0; }
.loop-switch span { display: flex; width: 32px; border-radius: 12px; background: var(--line); padding: 3px; }
.loop-switch span::before { content: ''; width: 13px; height: 13px; background: var(--ink); border-radius: 50%; }
.loop-switch[aria-checked=true] span { justify-content: end; background: var(--accent); }
</style>
