<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Spherical, Vector3 } from 'three'
import type { TerminalStation } from '../../packages/project-contract'
import type Canvas from './Canvas.vue'
import { createTerminalPlayback, TERMINAL_IDLE_SECONDS } from './story-playback'

const props = defineProps<{ stations: (TerminalStation | null)[]; canvas: InstanceType<typeof Canvas> }>()
const valid = props.stations.flatMap((station, i) => station ? [{ ...station, number: i + 1 }] : [])
const skipped = props.stations.flatMap((station, i) => station ? [] : [i + 1])
const current = ref(valid[0])
const status = ref<'playing' | 'paused' | 'moving' | 'fallback'>('fallback')
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const pointers = new Set<number>()
let frame = 0

function move(index: number, arrived: () => void) {
  const from = props.canvas.currentCamera()
  const to = valid[index]
  current.value = to
  function finish() {
    props.canvas.applyView(to)
    status.value = 'playing'
    arrived()
  }
  if (!from || status.value === 'fallback' || motion.matches) return finish()

  // Orbit along the short arc so opposite views never pass through the target.
  const startTarget = new Vector3(...from.target)
  const endTarget = new Vector3(...to.target)
  const start = new Spherical().setFromVector3(new Vector3(...from.eye).sub(startTarget))
  const end = new Spherical().setFromVector3(new Vector3(...to.eye).sub(endTarget))
  const delta = end.theta - start.theta
  const arc = Math.atan2(Math.sin(delta), Math.cos(delta))
  status.value = 'moving'
  const began = performance.now()
  let lastDraw = began
  function step(now: number) {
    const elapsed = Math.max(0, now - began) / 650
    if (elapsed >= 1 || motion.matches) return finish()
    frame = requestAnimationFrame(step)
    // Keep camera motion responsive on terminals using software WebGL.
    if (now - lastDraw < 1000 / 24) return
    lastDraw = now
    const t = elapsed * elapsed * (3 - 2 * elapsed)
    const target = startTarget.clone().lerp(endTarget, t)
    const eye = new Vector3().setFromSphericalCoords(
      start.radius + (end.radius - start.radius) * t,
      start.phi + (end.phi - start.phi) * t,
      start.theta + arc * t,
    ).add(target)
    props.canvas.applyView({ eye: eye.toArray(), target: target.toArray() })
  }
  frame = requestAnimationFrame(step)
}

const playback = createTerminalPlayback({
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: id => window.clearTimeout(id as number),
}, valid, move)

function interact(event: Event) {
  if (event instanceof PointerEvent) {
    if (event.type === 'pointerdown') pointers.add(event.pointerId)
    else if (event.type !== 'click') pointers.delete(event.pointerId)
  }
  if (event.type === 'blur') pointers.clear()
  cancelAnimationFrame(frame)
  status.value = 'paused'
  playback.interact(pointers.size > 0)
}
const listeners = new AbortController()
onMounted(() => {
  if (!valid.length) {
    props.canvas.fit()
    return
  }
  for (const event of ['pointerdown', 'pointerup', 'pointercancel', 'wheel', 'click', 'keydown', 'blur']) {
    window.addEventListener(event, interact, { capture: event !== 'blur', passive: true, signal: listeners.signal })
  }
  playback.start()
})
onBeforeUnmount(() => {
  listeners.abort()
  cancelAnimationFrame(frame)
  playback.dispose()
})
</script>

<template>
  <div class="terminal-playback" :data-playback="status" :data-station="current?.number">
    <template v-if="current">
      <span v-if="status === 'paused'">已暂停 · 闲置 {{ TERMINAL_IDLE_SECONDS }} 秒后恢复</span>
      <template v-else>
        <span>{{ valid.length > 1 ? '轮播' : '定点' }}　{{ current.number }} / {{ stations.length }}</span>
        <strong>{{ current.name }}</strong>
      </template>
      <small v-if="skipped.length">第 {{ skipped.join('、') }} 站失效，已跳过</small>
    </template>
    <small v-else>全部站位失效，已返回默认全景</small>
  </div>
</template>

<style scoped>
.terminal-playback {
  position: absolute;
  z-index: 2;
  bottom: 28px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 12px 22px;
  width: max-content;
  max-width: 94%;
  border: 1px solid #435468;
  border-radius: 8px;
  background: #111c29ed;
  color: #badbff;
  font-size: 21px;
  pointer-events: none;
}
strong { color: #edf5ff; max-width: 340px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
small { color: #ffcf87; font-size: 19px; }
</style>
