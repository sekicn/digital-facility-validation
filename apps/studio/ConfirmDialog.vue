<script setup lang="ts">
import { ref } from 'vue'
import { CircleAlert } from 'lucide-vue-next'

interface ConfirmOptions {
  title: string
  description?: string
  confirmText?: string
  danger?: boolean
}

const dialog = ref<HTMLDialogElement>()
const options = ref<ConfirmOptions>({ title: '' })
let settle: ((confirmed: boolean) => void) | undefined

function open(value: ConfirmOptions) {
  options.value = value
  return new Promise<boolean>((resolve) => {
    settle = resolve
    dialog.value!.showModal()
  })
}
function close(value: string) {
  dialog.value!.close(value)
}
function closed() {
  const confirmed = dialog.value!.returnValue === 'confirm'
  dialog.value!.returnValue = ''
  settle?.(confirmed)
  settle = undefined
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="app-dialog confirm-dialog" aria-labelledby="confirm-dialog-title" @close="closed">
    <div class="dialog-heading">
      <span class="dialog-symbol" :class="{ danger: options.danger }"><CircleAlert /></span>
      <h2 id="confirm-dialog-title">{{ options.title }}</h2>
    </div>
    <p v-if="options.description">{{ options.description }}</p>
    <div class="dialog-actions">
      <button type="button" autofocus @click="close('cancel')">取消</button>
      <button
        type="button"
        class="primary"
        :class="{ danger: options.danger }"
        @click="close('confirm')"
      >
        {{ options.confirmText || '确认' }}
      </button>
    </div>
  </dialog>
</template>
