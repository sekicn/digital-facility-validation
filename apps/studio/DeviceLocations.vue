<script setup lang="ts">
import { computed, ref } from 'vue'
import { deviceModels, type DeviceLocation } from '../../packages/project-contract'
import type { Scene } from '../../packages/scene-contract'
import Choice from './Choice.vue'

const props = defineProps<{ floors:Scene[]; locations:DeviceLocation[] }>()
const emit = defineEmits<{ change:[locations:DeviceLocation[]] }>()
const device = ref('')
const devices = computed(() => {
  const options = new Map<string,string>()
  for (const floor of props.floors) for (const binding of floor.bindings) {
    const id = binding.deviceInstanceId
    if (!options.has(id)) options.set(id, binding.title + ' · ' + id.slice(0, 8))
  }
  return [...options].map(([value,label]) => ({value,label}))
})
const current = computed(() => props.locations.find(item=>item.deviceRef===device.value))
const models = computed(() => props.floors.flatMap(floor=>deviceModels(floor,device.value).map(node=>({
  sceneRef:floor.sceneId, nodeRef:node.id, value:floor.sceneId + '/' + node.id,
  label:floor.name + ' · ' + node.name + ' · ' + node.id.slice(0,8),
}))))
const bookmarks = computed(() => props.floors.find(floor=>floor.sceneId===current.value?.sceneRef)?.cameraBookmarks ?? [])
function update(location?: DeviceLocation) {
  const other = props.locations.filter(item=>item.deviceRef!==device.value)
  emit('change',location ? [...other,location] : other)
}
function locate(key:string) {
  const model = models.value.find(item=>item.value===key)
  update(model && { deviceRef:device.value, sceneRef:model.sceneRef, nodeRef:model.nodeRef })
}
</script>
<template>
  <Choice label="定位设备" v-model="device" :options="devices"/>
  <template v-if="devices.some(item=>item.value===device)">
    <small>{{ device }}</small>
    <Choice v-if="models.length" label="首选位置" :model-value="current ? current.sceneRef+'/'+current.nodeRef : ''"
      :options="[{value:'',label:'位置未配置'},...models]" @update:model-value="locate"/>
    <small v-else>位置未配置 · 无绑定模型，定位时仅展示设备详情。</small>
    <Choice v-if="current && bookmarks.length" label="定位书签" :model-value="current.bookmarkId ?? ''"
      :options="[{value:'',label:'聚焦模型'},...bookmarks.map(b=>({value:b.id,label:b.name}))]"
      @update:model-value="id=>current && update({...current,bookmarkId:id || undefined})"/>
  </template>
</template>
