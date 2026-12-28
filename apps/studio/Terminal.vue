<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Monitor, ShieldOff } from 'lucide-vue-next'
import Viewer from './Viewer.vue'
import { api } from './api'

const props = defineProps<{ id: string }>()
const prefix = 'terminals/' + encodeURIComponent(props.id) + '/'
const titles = {
  checking: '正在验证终端授权', pair: '配对受管终端', offline: '连接中断，正在重连',
  expired: '终端授权已到期', revoked: '终端已撤销', invalid: '终端地址无效',
  replaced: '此终端已在其他页面打开',
}
const state = ref<keyof typeof titles | 'ready'>('checking')
const code = ref('')
const error = ref('')
const busy = ref(false)
const cutoff = ref(0)
let wallEnd = Infinity
let monotonicEnd = Infinity
let pending: AbortController | undefined
let next = 0
let deadline = 0
let failures = 0

function cancel() {
  pending?.abort()
  pending = undefined
  clearTimeout(next)
}

function stop(reason: 'revoked' | 'expired' | 'invalid' | 'replaced') {
  cancel()
  clearTimeout(deadline)
  state.value = reason
  code.value = ''
  cutoff.value = 0
}

function checkDeadline() {
  clearTimeout(deadline)
  const remaining = Math.min(wallEnd - Date.now(), monotonicEnd - performance.now())
  if (remaining <= 0) {
    stop('expired')
    return false
  }
  if (Number.isFinite(remaining)) deadline = window.setTimeout(checkDeadline, Math.min(60000, remaining))
  return true
}

function interrupted() {
  if (!['checking','ready','offline'].includes(state.value) || !checkDeadline()) return
  cancel()
  state.value = 'offline'
  next = window.setTimeout(connect, Math.min(10000, 500 * 2 ** failures++))
}

async function connect() {
  if (!['checking','ready','offline'].includes(state.value) || !checkDeadline()) return
  cancel()
  const request = new AbortController()
  pending = request
  const sentAt = Date.now()
  const started = performance.now()
  try {
    const response = await fetch('/api/' + prefix + 'session', {
      method: 'POST', headers: { 'X-Studio': '1' },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    })
    if (request.signal.aborted) return
    if (response.status === 403) return stop('revoked')
    if (response.status === 410) return stop('expired')
    if (response.status === 401) {
      state.value = 'pair'
      return
    }
    if (!response.ok) throw Error()
    const { serverTime, sessionUntil, authorizedUntil } = await response.json()
    if (request.signal.aborted) return
    // Count the entire round trip against the lease, including device sleep.
    const duration = authorizedUntil - serverTime
    wallEnd = sentAt + duration
    monotonicEnd = started + duration
    if (!checkDeadline()) return
    const lease = sessionUntil - serverTime
    if (performance.now() - started >= lease) throw Error()
    cutoff.value = authorizedUntil
    state.value = 'ready'
    failures = 0
    if (sessionUntil < authorizedUntil)
      next = window.setTimeout(connect, Math.max(0, started + lease * 0.65 - performance.now()))
  } catch {
    if (!request.signal.aborted) interrupted()
  }
}

async function pair() {
  if (!code.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api(prefix + 'pair', 'POST', { code: code.value.trim() })
    state.value = 'checking'
    await connect()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    code.value = ''
    busy.value = false
  }
}

function revoked() {
  stop('revoked')
  // Let the server expire both HttpOnly cookies without reopening the viewer.
  void api(prefix + 'session','POST').catch(() => {})
}
function suspend() {
  cancel()
  if (state.value === 'ready') state.value = 'checking'
}
function resume() {
  if (document.visibilityState === 'visible' && ['checking','ready','offline'].includes(state.value)) void connect()
}
onMounted(() => {
  if (!/^[a-f0-9-]{36}$/.test(props.id)) return stop('invalid')
  window.addEventListener('offline', interrupted)
  window.addEventListener('online', resume)
  window.addEventListener('pagehide', suspend)
  window.addEventListener('pageshow', resume)
  document.addEventListener('visibilitychange', resume)
  void connect()
})
onBeforeUnmount(() => {
  suspend()
  clearTimeout(deadline)
  window.removeEventListener('offline', interrupted)
  window.removeEventListener('online', resume)
  window.removeEventListener('pagehide', suspend)
  window.removeEventListener('pageshow', resume)
  document.removeEventListener('visibilitychange', resume)
})
</script>

<template>
  <Viewer v-if="state==='ready'" :id="id" work terminal @disconnect="interrupted" @revoked="revoked" @replaced="stop('replaced')"/>
  <div v-else class="welcome dcim-gate terminal-gate">
    <form @submit.prevent="pair">
      <small><ShieldOff v-if="state==='revoked' || state==='expired'"/><Monitor v-else/>空间工坊 · 受管终端</small>
      <h2 role="status">{{ titles[state] }}</h2>
      <template v-if="state==='pair'">
        <label>一次性配对码<input v-model="code" type="password" autocomplete="off" maxlength="128" required /></label>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy || !code.trim()">配对并打开作品</button>
      </template>
      <p v-else-if="state==='offline' && cutoff">本地授权截止于 {{ new Date(cutoff).toLocaleString('zh-CN') }}</p>
      <p v-else-if="state==='expired' || state==='revoked'">展示已停止。如需继续，请联系管理员重新配对。</p>
    </form>
  </div>
</template>

<style scoped>
.terminal-gate { overflow:auto; }
.terminal-gate form { width:min(520px,100%); padding:clamp(22px,3vw,44px); border-radius:16px; }
.terminal-gate small { display:flex; align-items:center; gap:10px; font-size:14px; }
.terminal-gate small svg { width:22px; height:22px; }
.terminal-gate h2 { margin:18px 0; font-size:clamp(24px,2vw,34px); font-weight:600; }
.terminal-gate form > p { margin:0; color:#b0c4d3; font-size:16px; }
.terminal-gate form label { display:grid; gap:10px; font-size:15px; }
.terminal-gate input, .terminal-gate form button { width:100%; min-height:44px; font-size:16px; }
.terminal-gate form button { margin:10px 0 0; }
</style>
