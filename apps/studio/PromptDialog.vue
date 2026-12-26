<script setup lang="ts">
import { ref } from 'vue'

interface PromptField {
  key: string
  label: string
  value?: string
  placeholder?: string
  required?: boolean
}
interface PromptOptions {
  title: string
  fields: PromptField[]
}

const dialog = ref<HTMLDialogElement>()
const title = ref('')
const fields = ref<PromptField[]>([])
const values = ref<Record<string, string>>({})
let settle: ((values: Record<string, string> | null) => void) | undefined

function open(options: PromptOptions) {
  title.value = options.title
  fields.value = options.fields
  values.value = Object.fromEntries(options.fields.map((field) => [field.key, field.value ?? '']))
  return new Promise<Record<string, string> | null>((resolve) => {
    settle = resolve
    dialog.value!.showModal()
  })
}
function submit() {
  dialog.value!.close('confirm')
}
function closed() {
  const result = dialog.value!.returnValue === 'confirm' ? { ...values.value } : null
  dialog.value!.returnValue = ''
  settle?.(result)
  settle = undefined
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="app-dialog prompt-dialog" aria-labelledby="prompt-dialog-title" @close="closed">
    <h2 id="prompt-dialog-title">{{ title }}</h2>
    <form @submit.prevent="submit">
      <label v-for="(field, index) in fields" :key="field.key">
        {{ field.label }}
        <input
          v-model="values[field.key]"
          :autofocus="index === 0"
          :placeholder="field.placeholder"
          :required="field.required !== false"
          maxlength="80"
        />
      </label>
      <div class="dialog-actions">
        <button type="button" @click="dialog?.close('cancel')">取消</button>
        <button type="submit" class="primary">确定</button>
      </div>
    </form>
  </dialog>
</template>
