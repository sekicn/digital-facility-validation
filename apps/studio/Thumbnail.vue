<script lang="ts">
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { release } from '../../packages/scene-engine'
const cache = new Map<string, string>()
let queue = Promise.resolve()
let renderer: T.WebGLRenderer | undefined
let idle = 0
async function thumbnail(id: string) {
  const cached = cache.get(id)
  if (cached) return cached
  const { scene: root } = await new GLTFLoader().loadAsync('/api/manage/assets/' + id)
  try {
    renderer ??= new T.WebGLRenderer({ alpha: true, antialias: true })
    renderer.setSize(320, 256)
    const scene = new T.Scene()
    const light = new T.DirectionalLight(0xffffff, 2.3)
    light.position.set(3, 6, 4)
    scene.add(root, light, new T.HemisphereLight(0xffffff, 0xb1bbc9, 2))
    const sphere = new T.Box3().setFromObject(root).getBoundingSphere(new T.Sphere())
    const camera = new T.PerspectiveCamera(32, 1.25, sphere.radius / 100, sphere.radius * 10)
    camera.position
      .set(1, 0.65, 1.35)
      .normalize()
      .multiplyScalar(sphere.radius * 4)
      .add(sphere.center)
    camera.lookAt(sphere.center)
    renderer.render(scene, camera)
    const data = renderer.domElement.toDataURL()
    cache.set(id, data)
    if (cache.size > 80) cache.delete(cache.keys().next().value!)
    return data
  } finally {
    release(root)
    clearTimeout(idle)
    idle = window.setTimeout(() => {
      renderer?.dispose()
      renderer?.forceContextLoss()
      renderer = undefined
    }, 5000)
  }
}
</script>
<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
const props = defineProps<{ id: string }>()
const src = ref(''),
  failed = ref(false),
  el = ref<HTMLElement>()
let observer: IntersectionObserver,
  disposed = false
onMounted(() => {
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    observer.disconnect()
    queue = queue
      .then(async () => {
        if (!disposed) src.value = await thumbnail(props.id)
      })
      .catch(() => {
        failed.value = true
      })
  })
  observer.observe(el.value!)
})
onBeforeUnmount(() => {
  disposed = true
  observer.disconnect()
})
</script>
<template>
  <span ref="el" class="thumb"
    ><img v-if="src" :src="src" alt="模型预览" /><small v-else>{{
      failed ? '预览不可用' : '载入中…'
    }}</small></span
  >
</template>
