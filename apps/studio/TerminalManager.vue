<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from './api'
import ConfirmDialog from './ConfirmDialog.vue'

const props = defineProps<{ release: { id:string; number:number; expires:number } }>()
defineEmits<{ close: [] }>()
type Terminal = {
  id: string; release: string; label: string; authorizedUntil: number
  revoked: number; paired: number; pairExpires: number
}
const dialog = ref<HTMLDialogElement>()
const confirm = ref<InstanceType<typeof ConfirmDialog>>()
const list = ref<Terminal[]>([])
const label = ref('')
const issued = ref<{ id:string; code:string; pairExpires:number }>()
const busy = ref(false)
const error = ref('')
const format = (time:number) => new Date(time).toLocaleString('zh-CN', { hour12:false })
function local(time:number) {
  return new Date(time - new Date(time).getTimezoneOffset()*60000).toISOString().slice(0,19)
}
const cutoff = ref(local(Math.min(Date.now()+8*3600000,props.release.expires)))
const address = (id:string) => location.origin + '/?terminal=' + id
function status(t:Terminal) {
  if (t.revoked) return '已撤销'
  if (t.authorizedUntil <= Date.now()) return '已到期'
  if (t.paired) return '已配对'
  return t.pairExpires <= Date.now() ? '配对码已过期' : '等待配对'
}
async function update(task?: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await task?.()
    const rows = await api<Terminal[]>('manage/terminals')
    list.value = rows.filter(t => t.release === props.release.id)
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
function register() {
  void update(async () => {
    issued.value = await api('manage/terminals','POST',{
      release:props.release.id, label:label.value.trim(), authorizedUntil:Date.parse(cutoff.value),
    })
    label.value = ''
  })
}
async function change(t:Terminal, revoke:boolean) {
  const authorizedUntil = Date.parse(cutoff.value)
  if (!revoke && !(authorizedUntil > t.authorizedUntil)) {
    error.value = '请先将本地授权截止时间调至当前期限之后'
    return
  }
  if (!await confirm.value!.open({
    title: (revoke ? '撤销终端 · ' : '延长授权 · ') + t.label,
    description: revoke ? '在线终端将立即清屏。离线终端最晚在原授权截止时停止展示。' : '授权截止时间将延长至 ' + format(authorizedUntil),
    danger:revoke,
  })) return
  void update(async () => {
    const path = 'manage/terminals/' + t.id
    if (revoke) {
      await api(path,'DELETE')
      if (issued.value?.id === t.id) issued.value = undefined
    } else await api(path+'/authorization','PUT',{authorizedUntil})
  })
}
onMounted(() => {
  dialog.value!.showModal()
  void update()
})
</script>

<template>
  <dialog ref="dialog" class="app-dialog terminal-manager" aria-label="受管终端" @close="$emit('close')" @cancel="busy && $event.preventDefault()">
    <h2>受管终端 · R{{ release.number }}</h2>
    <p>终端只读展示此版本。发布有效至 {{ format(release.expires) }}</p>
    <form @submit.prevent="register">
      <label>终端名称<input v-model="label" required maxlength="80" placeholder="如 大厅东屏" /></label>
      <label>本地授权截止时间<input v-model="cutoff" type="datetime-local" step="1" :max="local(release.expires)" required /></label>
      <button class="primary" :disabled="busy || !label.trim()">生成配对码</button>
    </form>
    <section v-if="issued" class="issued">
      <label>终端地址<input readonly :value="address(issued.id)" @focus="($event.target as HTMLInputElement).select()"/></label>
      <label>一次性配对码 · 仅本次显示 · {{ format(issued.pairExpires) }} 失效
        <input readonly :value="issued.code" @focus="($event.target as HTMLInputElement).select()"/>
      </label>
    </section>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-for="item in list" :key="item.id" class="work-history">
      <span><strong>{{ item.label }}</strong> · {{ status(item) }}<br/><small>截止 {{ format(item.authorizedUntil) }}</small></span>
      <template v-if="!item.revoked && item.authorizedUntil>Date.now()">
        <a :href="address(item.id)" target="_blank" rel="noopener">终端地址</a>
        <button v-if="item.paired" :disabled="busy" @click="change(item,false)">续至上方时间</button>
        <button :disabled="busy" @click="change(item,true)">撤销</button>
      </template>
    </div>
    <div class="dialog-actions">
      <button :disabled="busy" @click="update()">刷新状态</button>
      <button :disabled="busy" @click="dialog?.close()">关闭</button>
    </div>
    <ConfirmDialog ref="confirm"/>
  </dialog>
</template>

<style scoped>
.terminal-manager { width:min(680px,94vw); max-height:88vh; overflow:auto; }
form { display:flex; flex-wrap:wrap; align-items:end; gap:12px; }
label { display:grid; gap:6px; flex:1; }
.issued { display:grid; gap:14px; padding:14px; background:var(--surface); border:1px solid var(--line); }
.issued input { width:100%; font-family:monospace; }
.work-history span { flex:1; overflow-wrap:anywhere; line-height:1.7; }
.work-history a { color:var(--accent); }
[role=alert] { color:#f99; }
</style>
