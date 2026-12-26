<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import type { Asset, Model, Scene } from '../../packages/scene-contract'
import Canvas from './Canvas.vue'
import { api } from './api'

interface Diff {
  from: Asset
  to: Asset
  migrationAllowed: boolean
  changes: { key: string; from: unknown; to: unknown; delta: number | null }[]
}
const emit = defineEmits<{ migrate: [scene: Scene] }>()
const dialog = ref<HTMLDialogElement>()
const root = ref(''), from = ref(''), to = ref('')
const versions = ref<Asset[]>([]), scene = ref<Scene>()
const diff = ref<Diff>(), selected = ref<string[]>([])
const busy = ref(false), error = ref('')
const candidates = computed(() => scene.value?.nodes.filter((node) => node.assetVersionId === from.value) ?? [])
const sortedVersions = computed(() => [...versions.value].sort((a, b) => (a.version ?? 1) - (b.version ?? 1)))
async function load() {
  if (!from.value || !to.value) return
  busy.value = true
  error.value = ''
  try {
    diff.value = await api<Diff>(`manage/assets/${root.value}/diff?from=${from.value}&to=${to.value}`)
    selected.value = candidates.value.map((node) => node.id)
  } catch (cause) {
    diff.value = undefined
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
watch([from, to], () => { if (dialog.value?.open) void load() })
function open(asset: Asset, allVersions: Asset[], current: Scene) {
  root.value = asset.asset_root_id ?? asset.id
  versions.value = allVersions.filter((version) => (version.asset_root_id ?? version.id) === root.value)
  from.value = asset.id
  to.value = [...versions.value].filter((version) => version.id !== asset.id).sort((a, b) => (b.version ?? 1) - (a.version ?? 1))[0]?.id ?? asset.id
  scene.value = current
  dialog.value?.showModal()
  void load()
}
function camera(asset: Asset): Scene['defaultCamera'] {
  const bounds = asset.bounds ?? [-1, -1, -1, 1, 1, 1]
  const center = bounds.slice(0, 3).map((value, index) => (value + bounds[index + 3]) / 2) as [number, number, number]
  const span = Math.max(1, ...(asset.size ?? [2, 2, 2]))
  const eye = center.map((value, index) => value + [2.2, 1.5, 2.6][index] * span) as [number, number, number]
  return { eye, target: center }
}
function node(asset: Asset): Model {
  return { id: asset.id, assetVersionId: asset.id, name: asset.name, bindingId: null, position: [0, 0, 0], rotationRadiansXYZ: [0, 0, 0], scale: [1, 1, 1] }
}
async function migrate() {
  if (!scene.value || !selected.value.length) return
  busy.value = true
  error.value = ''
  try {
    const result = await api<Scene>(`manage/assets/${root.value}/migrate`, 'POST', {
      sceneId: scene.value.sceneId,
      revision: scene.value.revision,
      from: from.value,
      to: to.value,
      nodes: selected.value,
    })
    emit('migrate', result)
    dialog.value?.close()
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
function closed() {
  diff.value = undefined
  error.value = ''
}
defineExpose({ open, close: () => dialog.value?.close() })
</script>
<template>
  <dialog ref="dialog" class="app-dialog asset-diff-dialog" aria-labelledby="asset-diff-title" @close="closed">
    <h2 id="asset-diff-title">模型版本差异</h2>
    <div class="row diff-selectors">
      <label>来源版本<select aria-label="来源版本" v-model="from"><option v-for="version in sortedVersions" :key="version.id" :value="version.id">v{{version.version}} · {{version.name}}</option></select></label>
      <label>目标版本<select aria-label="目标版本" v-model="to"><option v-for="version in sortedVersions" :key="version.id" :value="version.id">v{{version.version}} · {{version.name}}</option></select></label>
    </div>
    <p v-if="busy">正在比较模型版本…</p>
    <p v-if="error" role="alert">{{error}}</p>
    <template v-if="diff">
      <div class="diff-canvases">
        <section v-for="asset in [diff.from, diff.to]" :key="asset.id">
          <h3>v{{asset.version}} · {{asset.name}}</h3>
          <Canvas :nodes="[node(asset)]" selected="" :camera="camera(asset)" prefix="/api/manage/assets/" />
          <p>{{asset.triangles}} 面 · {{asset.meshes}} Mesh · {{asset.materials}} 材质 · {{asset.textures}} 纹理</p>
          <small>{{asset.size.map(value=>value.toFixed(3)).join(' × ')}} m · SHA-256 {{asset.hash.slice(0,12)}}…</small>
        </section>
      </div>
      <table class="diff-table">
        <thead><tr><th scope="col">指标</th><th scope="col">来源</th><th scope="col">目标</th><th scope="col">变化</th></tr></thead>
        <tbody><tr v-for="change in diff.changes.filter(item=>!['hash','size','bounds'].includes(item.key))" :key="change.key"><th scope="row">{{change.key}}</th><td>{{change.from}}</td><td>{{change.to}}</td><td>{{change.delta! > 0 ? '+' : ''}}{{change.delta}}</td></tr></tbody>
      </table>
      <section v-if="diff.migrationAllowed && candidates.length" class="migration-panel">
        <h3>迁移当前草稿对象</h3>
        <p>只修改当前草稿，命名版本和已发布快照保持不变。需要重新发布才会影响访客。</p>
        <label v-for="candidate in candidates" :key="candidate.id" class="row"><input type="checkbox" :value="candidate.id" v-model="selected" />{{candidate.name}}</label>
        <button class="primary" :disabled="busy || !selected.length" @click="migrate">迁移所选对象</button>
      </section>
      <p v-else-if="diff.migrationAllowed">当前草稿没有使用来源版本的对象。</p>
    </template>
    <div class="dialog-actions"><button @click="dialog?.close()">关闭</button></div>
  </dialog>
</template>
