import { createApp } from 'vue'
import StartupFailure from './StartupFailure.vue'
import { loadStartup, startupRoute } from './startup'
import './style.css'
import './controls.css'
const params = new URLSearchParams(location.search)
const id = params.get('view')
const workId = params.get('work')
const route = startupRoute(location.search, window.matchMedia('(max-width: 950px)').matches)
function showStartupFailure(){
 const host=document.querySelector<HTMLElement>('#app')
 if(!host)return
 host.replaceChildren()
 createApp(StartupFailure,{onRetry:()=>window.location.reload()}).mount(host)
}
const start=<T>(load:()=>Promise<T>,mount:(module:T)=>void)=>{
 void loadStartup(load,mount,showStartupFailure)
}
if (location.pathname==='/interview') start(()=>import('./InterviewDemo.vue'),m=>createApp(m.default).mount('#app'))
else if (params.has('terminal')) start(()=>import('./Terminal.vue'),m=>createApp(m.default,{id:params.get('terminal')!}).mount('#app'))
else if (route==='offline') start(()=>import('./Viewer.vue'),m=>createApp(m.default, { id: 'offline', offline: true }).mount('#app'))
else if (route==='release') start(()=>import('./Viewer.vue'),m=>createApp(m.default, { id: id! }).mount('#app'))
else if (route==='work') start(()=>import('./Viewer.vue'),m=>createApp(m.default, { id: workId!, work: true }).mount('#app'))
else if (route==='mobile') start(()=>import('./MobileGate.vue'),m=>createApp(m.default).mount('#app'))
else start(()=>import('./Editor.vue'),m=>createApp(m.default).mount('#app'))
