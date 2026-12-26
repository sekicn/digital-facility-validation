<script setup lang="ts" generic="T extends string | number | null">
import { computed, ref, useId } from 'vue'
import {
  ComboboxRoot,
  ComboboxInput,
  ComboboxAnchor,
  ComboboxTrigger,
  ComboboxContent,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxEmpty,
} from 'reka-ui'
import { Check, ChevronsUpDown } from 'lucide-vue-next'

const props = defineProps<{
  label: string
  compact?: boolean
  disabled?: boolean
  options: readonly { value: T; label: string; disabled?: boolean }[]
  modelValue?: T
}>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()
const inputId = useId()
const open = ref(false)
// Keep the empty, null and numeric choices distinct in the listbox.
const items = computed(() => props.options.map((item) => ({ ...item, key: JSON.stringify(item.value) })))
const selected = computed(() => items.value.find((item) => item.value === props.modelValue))
function choose(key: unknown) {
  const item = items.value.find((item) => item.key === key)
  if (item && !item.disabled) emit('update:modelValue', item.value)
}
</script>
<template>
  <div class="choice">
    <label v-if="!compact" :for="inputId">{{ label }}</label>
    <ComboboxRoot
      v-model:open="open"
      :model-value="selected?.key ?? null"
      :disabled="disabled"
      open-on-click
      @update:model-value="choose"
    >
      <ComboboxAnchor class="choice-anchor">
        <ComboboxInput
          :id="inputId"
          :aria-label="label"
          :disabled="disabled"
          :display-value="() => selected?.label ?? ''"
          placeholder="输入搜索…"
          @focus="($event.target as HTMLInputElement).select()"
          @click="($event.target as HTMLInputElement).select()"
        />
        <ComboboxTrigger :aria-label="'展开' + label" :disabled="disabled" tabindex="-1"
          ><ChevronsUpDown
        /></ComboboxTrigger>
      </ComboboxAnchor>
      <ComboboxContent position="popper" :side-offset="5" :collision-padding="10" class="choice-menu">
        <ComboboxEmpty role="status">没有匹配项</ComboboxEmpty>
        <ComboboxItem
          v-for="item in items"
          :key="item.key"
          :value="item.key"
          :disabled="item.disabled"
          :text-value="item.label"
        >
          {{ item.label }}<ComboboxItemIndicator><Check /></ComboboxItemIndicator>
        </ComboboxItem>
      </ComboboxContent>
    </ComboboxRoot>
  </div>
</template>
