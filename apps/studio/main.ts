import { createApp } from 'vue'
import './style.css'
import './controls.css'
const params = new URLSearchParams(location.search)
const id = params.get('view')
if (params.has('offline')) import('./Viewer.vue').then((m) => createApp(m.default, { id: 'offline', offline: true }).mount('#app'))
else if (id) import('./Viewer.vue').then((m) => createApp(m.default, { id }).mount('#app'))
else import('./Editor.vue').then((m) => createApp(m.default).mount('#app'))
