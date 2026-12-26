<script setup lang="ts">
import { ref, computed } from 'vue'
const props = defineProps<{ label: string; options: { id: string; name: string }[] }>()
const selected = defineModel<string[]>({ required: true })
const query = ref('')
const matches = computed(() =>
  props.options.filter((item) => item.name.toLowerCase().includes(query.value.trim().toLowerCase())),
)
</script>
<template>
  <fieldset class="multi-choice">
    <legend>{{ label }} · 已选 {{ selected.length }} / {{ options.length }}</legend>
    <input type="search" v-model="query" :aria-label="'搜索' + label" placeholder="按名称搜索" />
    <div class="multi-list">
      <label v-for="item in matches" :key="item.id" class="row">
        <input type="checkbox" :value="item.id" v-model="selected" />{{ item.name }}
      </label>
      <p role="status" v-if="!matches.length">没有匹配项</p>
    </div>
  </fieldset>
</template>
