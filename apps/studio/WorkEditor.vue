<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, Box, ChartColumn, Download, PanelLeft, PanelBottom, PanelRight, PanelsTopLeft, Play, Undo2, Redo2, Save, Upload, Eye, EyeOff, Layers } from 'lucide-vue-next'
import { activePage, checkProjectResources, compileProject, parseProjectDocument, position, templateIds, widgetModule, type ProjectDocument, type ProjectModule, type ProjectWidget, type TemplateId } from '../../packages/project-contract'
import type { Scene } from '../../packages/scene-contract'
import { viewerScene } from '../../packages/scene-contract/visibility'
import { api } from './api'
import { arrange, copyPage, moduleNames, newWork, templateNames, titleOf } from './work-layout'
import { pageScene, projectPages, projectScenes, selectReleasePages, type ProjectPage } from '../../packages/project-contract'
import DeviceLocations from './DeviceLocations.vue'
import Choice from './Choice.vue'
import MultiChoice from './MultiChoice.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import WorkProperties from './WorkProperties.vue'
import Viewer from './Viewer.vue'
import TerminalManager from './TerminalManager.vue'
import TerminalLoopSettings from './TerminalLoopSettings.vue'
import SiteTemplateImport from './SiteTemplateImport.vue'
import type { SiteTemplateFile } from '../../packages/project-contract/site-template'
import './work.css'

const props = defineProps<{ scene: Scene; selected: string; owner: boolean; actor: string; initialWork?: string; multipage: boolean
  multiscene: boolean; availableScenes: { id:string; name:string }[] }>()
const emit = defineEmits<{ exit: [names: string[]] }>()
const templates = { overlay: PanelsTopLeft, columns: PanelLeft, bottom: PanelBottom, side: PanelRight }
const scene = viewerScene(props.scene)
const sources = new Map([[scene.sceneId, scene]])
async function ensureScene(id:string) {
  if (sources.has(id)) return
  if (!props.availableScenes.some(item => item.id === id)) throw Error('页面场景不可用')
  const result = await api<{draft:Scene}>('manage/workspace?scene=' + encodeURIComponent(id))
  sources.set(id, viewerScene(result.draft))
}
async function ensureSources(doc: ProjectDocument) {
  if (doc.multiScene) await Promise.all(projectScenes(doc).map(ensureScene))
}
function accessFor(doc: ProjectDocument) {
  const ids = doc.multiScene ? projectScenes(doc) : [scene.sceneId]
  return {
    sources,
    scenes: Object.fromEntries(ids.map(id => [id,id])),
    devices: Object.fromEntries(ids.flatMap(id => sources.get(id)?.bindings.map(b => [b.deviceInstanceId, b.deviceInstanceId]) ?? [])),
  }
}
type Work = { id: string; document: ProjectDocument }
type Listing = { id: string; revision: number; page: string; pageNames?: string[] }
const listings = ref<Listing[]>([])
const workId = ref('')
const documentState = shallowRef<ProjectDocument>(newWork(scene.sceneId))
const pages = computed(() => projectPages(documentState.value))
const currentId = ref('')
const page = computed(() => pages.value.find(item => item.id === currentId.value) ?? documentState.value.page)
const multi = computed(() => documentState.value.multiScene)
const activeScene = computed(() => sources.get(pageScene(page.value)) ?? scene)
const floors = computed(() => projectScenes(documentState.value).map(id => sources.get(id)!))
const bindings = computed(() => Object.fromEntries(activeScene.value.bindings.map(b => [b.id, b.deviceInstanceId])))
function optionsFor(floor:Scene) {
  return floor.bindings.map(b => ({
    id:b.deviceInstanceId, name:b.title + ' · ' + b.externalDeviceId + (multi.value ? ' · ' + b.deviceInstanceId.slice(0,8) : ''),
  }))
}
const devices = computed(() => floors.value.flatMap(optionsFor))
const entryPageId = ref('')
const pageIds = ref<string[]>([])
const site = computed(() => documentState.value.siteTemplate)
const mappedFields = computed(() => site.value && Object.fromEntries(site.value.bindings.map(item => [item.deviceRef, item.fields])))
const workDevices = computed(() => optionsFor(activeScene.value).filter(device => !mappedFields.value || Object.hasOwn(mappedFields.value, device.id)))
const bookmarks = computed(() => site.value?.bookmarks ?? activeScene.value.cameraBookmarks ?? [])
const saved = ref('')
function content(doc: ProjectDocument) { return JSON.stringify([doc.modules, doc.page, doc.additionalPages, doc.siteTemplate, doc.multiScene]) }
const dirty = computed(() => saved.value !== content(documentState.value))
type Step = { document: ProjectDocument; current: string; selected: string }
const undoStack = shallowRef<Step[]>([])
const redoStack = shallowRef<Step[]>([])
const selectedId = ref('metrics')
const selectedWidget = computed(() => page.value.widgets.find(w => w.id === selectedId.value))
const previewId = ref('')
const trying = ref(false)
const confirmDialog = ref<InstanceType<typeof ConfirmDialog>>()
const releaseDialog = ref<HTMLDialogElement>()
const audience = ref<string[]>([])
const extras = ref<Record<string,string[]>>({})
const inspectionExport = ref(false)
const alertEvents = ref(false)
const historyEnabled = ref(false)
const historyDialog = ref<HTMLDialogElement>()
const loopSettings = ref<InstanceType<typeof TerminalLoopSettings>>()
const managedRelease = ref<Release>()
type Release = { id:string; number:number; revision:number; expires:number; revoked:number; restorable:number; entry?:string; multiScene?:boolean }
const releases = ref<Release[]>([])
const publishedNumber = ref(0)
const copied = ref(false)
async function copyLink() {
  try {
    await navigator.clipboard.writeText(link.value)
    copied.value = true
  } catch { error.value = '请右键点击“打开只读作品”复制链接' }
}
const importFile = ref<HTMLInputElement>()
const siteFile = ref<HTMLInputElement>()
const siteImport = ref<InstanceType<typeof SiteTemplateImport>>()
const link = ref('')
const busy = ref(false)
const error = ref('')
const cacheKey = 'studio:work:' + props.actor + ':' + scene.sceneId
const draftKey = computed(() => cacheKey + ':draft:' + workId.value)
const recovery = ref('')
const compareDialog = ref<HTMLDialogElement>()
const remote = shallowRef<ProjectDocument>()
const backupWarning = ref('')
// Per-tab backup prevents another editor tab's successful save from clearing a conflict.
watch(documentState, () => {
  try {
    if (dirty.value) sessionStorage.setItem(draftKey.value, JSON.stringify(documentState.value))
    else sessionStorage.removeItem(draftKey.value)
    backupWarning.value = ''
  } catch { backupWarning.value = '本地草稿不可用，请保持当前页面打开' }
})
let disposed = false

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await task() }
  catch (e) { locateError(e) }
  finally { busy.value = false }
}

function locateError(e: unknown, candidate = page.value) {
  const message = (e as Error).message
  const widget = message.match(/page\.widgets\.([\w:-]+)/)?.[1]
  const rule = message.match(/page\.rules\.([\w:-]+)/)?.[1]
  const source = rule && (candidate.rules[Number(rule)]?.on.split('.')[0] ?? rule)
  const id = widget ? candidate.widgets[Number(widget)]?.id ?? widget : source
  if (id && page.value.widgets.some(w => w.id === id)) selectedId.value = id
  error.value = (id ? '组件 ' + id + ' · ' : '') + message
}
function snapshot(): Step {
  return { document: documentState.value, current: page.value.id, selected: selectedId.value }
}
function change(next: ProjectDocument, current = page.value.id) {
  error.value = ''
  try {
    checkProjectResources(next, accessFor(next))
    if (current === page.value.id && content(next) === content(documentState.value)) return
    undoStack.value = [...undoStack.value.slice(-49), snapshot()]
    redoStack.value = []
    documentState.value = next
    currentId.value = current
    if (!selectedWidget.value) selectedId.value = page.value.widgets[0].id
  } catch (e) { locateError(e,next.page) }
}
function editPage(updates: Partial<ProjectPage>) {
  const doc = documentState.value
  const updated = { ...page.value, ...updates }
  if (page.value === doc.page) change({ ...doc, page: updated })
  else change({ ...doc, additionalPages: doc.additionalPages!.map(item => item === page.value ? updated : item) })
}
function switchPage(id: string) {
  if (trying.value) currentId.value = id
  else change(documentState.value, id)
}
function pruneLocations(doc: ProjectDocument) {
  if (!doc.multiScene) return doc
  const ids = projectScenes(doc)
  return { ...doc, multiScene:{ locations:doc.multiScene.locations.filter(item=>ids.includes(item.sceneRef)) } }
}
async function mapScene(id:string) {
  const doc = documentState.value
  const target = page.value
  if (target === doc.page || !doc.multiScene || pageScene(target) === id) return
  await ensureScene(id)
  const widgets = target.widgets.map(widget => widget.sceneRef ? { ...widget, sceneRef:id } : widget)
  const replacement = { ...target, widgets, initialBookmarkId:undefined, terminalLoop:undefined }
  change(pruneLocations({ ...doc, additionalPages:doc.additionalPages!.map(item=>item===target ? replacement : item) }))
}
function addPage(duplicate: boolean) {
  if (!props.multipage || pages.value.length >= 4) return
  const doc = documentState.value
  const id = 'p-' + crypto.randomUUID().slice(0, 8)
  const base = duplicate ? '页面副本' : '页面'
  let number = pages.value.length + 1
  while (pages.value.some(item => item.name === base + ' ' + number)) number++
  const name = base + ' ' + number
  const source = duplicate ? page.value : newWork(scene.sceneId).page
  if (!duplicate) {
    source.widgets = source.widgets.filter(widget => doc.modules.includes(widgetModule(widget)))
    source.rules = activePage(source).rules
  }
  const added = copyPage(source, id, name)
  change({ ...doc, additionalPages: [...(doc.additionalPages ?? []), added] }, id)
}
async function deletePage() {
  const doc = documentState.value
  if (page.value === doc.page || !doc.additionalPages) return
  if (!await confirmDialog.value!.open({ title:'删除页面「' + (page.value.name ?? page.value.id) + '」？', confirmText:'删除页面', danger:true })) return
  const rest = doc.additionalPages.filter(item => item !== page.value)
  change(pruneLocations({ ...doc, additionalPages: rest.length ? rest : undefined }), doc.page.id)
}
async function exit() {
  const names = listings.value.flatMap(work => work.pageNames ?? [])
  const affected = listings.value.filter(work => work.pageNames).map(work =>
    work.page + ' · ' + work.id.slice(0,8) + '　' + work.pageNames!.join('、'))
  if (names.length && !await confirmDialog.value!.open({
    title:'编辑共享场景？', description:'移动机柜或修改设备将同步影响以下页面草稿：\n' + affected.join('\n'),
    confirmText:'返回场景',
  })) return
  if (await mayLeave()) emit('exit', names)
}
async function importConfig(file: File) {
  if (file.size > 1024 * 1024) throw Error('作品 JSON 超过 1 MiB')
  let candidate: unknown
  try { candidate = JSON.parse(await file.text()) }
  catch { throw Error('作品文件 · JSON 格式错误') }
  const imported = parseProjectDocument(candidate)
  if (!props.multipage && imported.additionalPages) throw Error('多页面新建已关闭')
  if (!imported.page.template) throw Error('作品文件 · page.template 缺少布局模板')
  if (imported.multiScene && !props.multiscene && !multi.value) throw Error('新建多场景作品已关闭')
  if (pageScene(imported.page) !== scene.sceneId) throw Error('作品入口场景不一致')
  await ensureSources(imported)
  checkProjectResources(imported, accessFor(imported))
  if (await confirmDialog.value!.open({
    title:'导入作品配置？',description:summary(imported) + '\n将替换当前画布配置，可撤销。',confirmText:'导入配置',
  })) change({ ...imported, revision:documentState.value.revision }, imported.page.id)
}
async function exportSiteTemplate() {
  const result = await api<SiteTemplateFile>('manage/works/' + workId.value + '/site-template')
  const url = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'site-template-v1.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function removeWidget() {
  editPage({ widgets:page.value.widgets.filter(w=>w.id!==selectedId.value) })
}
function recipe(kind: 'select' | 'focus' | 'open') {
  const on = selectedId.value + '.activate'
  const rules = page.value.rules.filter(r => r.on !== on)
  const rule: ProjectDocument['page']['rules'][number] = {
    on, do:[{action:'select',target:'session',device:'event.device'}],
  }
  if (kind !== 'select') {
    const target = page.value.widgets.find(w => w.type === (kind === 'focus' ? 'viewport@1' : 'detailDialog@1'))
    if (!target) throw Error('请先恢复联动目标')
    rule.do.push({action:kind,target:target.id,device:'event.device'})
  }
  editPage({ rules:[...rules,rule] })
}
function patch(id: string, updates: Partial<ProjectWidget>) {
  const widgets = page.value.widgets.map(widget => widget.id === id ? { ...widget, ...updates } : widget)
  editPage({ widgets })
}
function historyStep(redo = false) {
  const from = redo ? redoStack : undoStack
  const to = redo ? undoStack : redoStack
  const previous = from.value.at(-1)
  if (!previous || busy.value || trying.value) return
  to.value = [...to.value, snapshot()]
  from.value = from.value.slice(0,-1)
  documentState.value = { ...previous.document, revision: documentState.value.revision }
  currentId.value = previous.current
  selectedId.value = previous.selected
  error.value = ''
}
function frameText(widget: ProjectWidget) {
  const box = widget.frame
  if (!box) return '默认位置'
  const { left, top } = position(box)
  return '(' + left + ', ' + top + ') ' + box.width + '×' + box.height + ' · 层 ' + box.z
}
async function apply(id: TemplateId) {
  const next = arrange({ ...documentState.value, page: page.value }, id)
  const lines = next.page.widgets.flatMap((widget, i) => {
    const old = page.value.widgets[i]
    return JSON.stringify(old.frame) === JSON.stringify(widget.frame) ? [] :
      [titleOf(widget) + '\n' + frameText(old) + ' → ' + frameText(widget)]
  })
  if (await confirmDialog.value!.open({
    title: '布局差异 · ' + templateNames[id] + ' v1',
    description: (lines.join('\n\n') || '位置和尺寸一致') + '\n\n保留标题、绑定和交互。应用后可撤销。',
    confirmText: '应用模板',
  })) editPage(next.page)
}
function suspended(module: ProjectModule) { return page.value.suspended?.includes(module) ?? false }
async function toggleModule(module: ProjectModule) {
  const paused = page.value.suspended ?? []
  const resume = suspended(module)
  const next = { ...page.value, suspended: resume ? paused.filter(m => m !== module) : [...paused,module] }
  const affected = page.value.widgets.filter(w => widgetModule(w) === module).map(titleOf)
  const steps = (value: typeof page.value) => activePage(value).rules.reduce((sum, rule) => sum + rule.do.length, 0)
  const verb = resume ? '启用' : '挂起'
  if (await confirmDialog.value!.open({
    title: verb + moduleNames[module] + '？',
    description: '影响组件 · ' + affected.join('、') + '\n生效动作 ' + steps(page.value) + ' → ' + steps(next) +
      '\n挂起期间保留组件 ID、配置及关联规则，预览和发布隐藏这些组件。',
    confirmText: '确认' + verb,
  })) editPage(next)
}
function toggleRule(index: number) {
  const rules = page.value.rules.map((rule,i) => index === i ? { ...rule, disabled: !rule.disabled } : rule)
  editPage({ rules })
}
async function mayLeave() {
  if (!dirty.value) return true
  if (!await confirmDialog.value!.open({title:'放弃未保存的作品改动？',confirmText:'放弃改动',danger:true})) return false
  sessionStorage.removeItem(draftKey.value)
  return true
}
async function load(id: string) {
  const work = id ? await api<Work>('manage/works/' + id) : { id, document: newWork(scene.sceneId) }
  if (!work.document.page.widgets.some(widget => widget.sceneRef === scene.sceneId)) throw Error('作品场景已变更')
  if (!work.document.page.template) {
    if (!await confirmDialog.value!.open({ title:'为已有作品套用全屏浮层 v1？',
      description:'将为已有组件增加位置、尺寸和层级。保留页面、绑定和交互，保存后才会更新草稿。',confirmText:'开始编排' })) return
  }
  await ensureSources(work.document)
  accept(work)
  const backup = sessionStorage.getItem(draftKey.value)
  if (backup) {
    const local = parseProjectDocument(JSON.parse(backup))
    await ensureSources(local)
    checkProjectResources(local, accessFor(local))
    if (local.page.template && content(local) !== saved.value) {
      documentState.value = local
      recovery.value = '已恢复本地草稿'
    }
  }
}
function accept(work: Work, keepHistory = false) {
  const { id } = work
  documentState.value = work.document.page.template ? work.document : arrange(work.document,'overlay')
  workId.value = id
  saved.value = content(work.document)
  recovery.value = ''
  remote.value = undefined
  if (!keepHistory) {
    currentId.value = work.document.page.id
    undoStack.value = []
    redoStack.value = []
    selectedId.value = page.value.widgets.find(w => w.type === 'metric@1')?.id ?? page.value.widgets[0].id
  }
  localStorage.setItem(cacheKey,id)
  const pageNames = work.document.additionalPages && pages.value.filter(item=>pageScene(item)===scene.sceneId).map(item => item.name ?? item.id)
  if (id) listings.value = [{id,page:work.document.page.id,pageNames,revision:work.document.revision!}, ...listings.value.filter(w => w.id !== id)]
}
async function save(asNew = false, revision = documentState.value.revision) {
  checkProjectResources(documentState.value, accessFor(documentState.value))
  const id = asNew ? '' : workId.value
  const document = { ...documentState.value, revision: id ? revision : 0 }
  try {
    const result = await api<Work>('manage/works' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', { document, revision: document.revision })
    try { sessionStorage.removeItem(draftKey.value) }
    catch { backupWarning.value = '已保存，无法清除本地副本' }
    accept(result, !asNew)
  } catch (e) {
    const status = (e as {status?:number}).status
    if (status === 409) recovery.value = '版本冲突'
    else if (!status) recovery.value = '离线草稿'
    throw e
  }
}
async function compare() {
  remote.value = (await api<Work>('manage/works/' + workId.value)).document
  await ensureSources(remote.value)
  compareDialog.value!.showModal()
}
async function copy() {
  const result = await api<Work>('manage/works/' + workId.value + '/copies','POST',{revision:documentState.value.revision})
  accept(result)
}
function summary(doc: ProjectDocument): string {
  if (doc.additionalPages) return projectPages(doc).map(item =>
    (item.name ?? item.id) + '\n' + summary({ ...doc, page:item, additionalPages:undefined })).join('\n\n')
  return [
    doc.page.template ? templateNames[doc.page.template.id] : '默认布局',
    ...(doc.page.terminalLoop ? ['终端轮播 · ' + (doc.page.terminalLoop.enabled ? '开启' : '关闭') + ' · ' +
      doc.page.terminalLoop.stations.map(s => ((doc.siteTemplate?.bookmarks ?? scene.cameraBookmarks)?.find(b => b.id === s.bookmarkId)?.name ?? '书签失效') + ' ' + s.dwellSeconds + ' 秒').join(' → ')] : []),
    ...doc.page.widgets.map(w => titleOf(w) + ' · ' + frameText(w) + ' · ' +
      (w.deviceRefs ?? [w.deviceRef ?? w.input ?? w.sceneRef]).map(ref => devices.value.find(d=>d.id===ref)?.name ?? ref).join('、')),
    '挂起 · ' + (doc.page.suspended?.map(m=>moduleNames[m]).join('、') || '无'),
    '交互 · ' + doc.page.rules.map(r=>r.on + (r.disabled ? ' 已停用' : ' → ' + r.do.map(a=>a.action+' '+a.target).join('、'))).join(' / '),
  ].join('\n')
}
const releaseFloors = computed(() => {
  const ids = new Set(pages.value.filter(item=>pageIds.value.includes(item.id)).map(pageScene))
  return floors.value.filter(floor=>ids.has(floor.sceneId))
})
const releaseDevices = computed(() => {
  if (!multi.value) return workDevices.value
  const entries = releaseFloors.value.flatMap(floor=>optionsFor(floor).map(item=>({
    ...item, name:floor.name + ' · ' + item.name,
  })))
  return [...new Map(entries.map(item=>[item.id,item])).values()]
})
const releaseBindings = computed(() => [...new Map(releaseFloors.value.flatMap(floor=>
  floor.bindings.map(b=>[b.deviceInstanceId,b] as const))).values()])
watch(releaseDevices, list => {
  audience.value = audience.value.filter(id=>list.some(item=>item.id===id))
})
function openRelease() {
  entryPageId.value = documentState.value.page.id
  pageIds.value = [entryPageId.value]
  copied.value = false
  audience.value = []
  extras.value = Object.fromEntries(devices.value.map(d=>[d.id,[]]))
  inspectionExport.value = false
  alertEvents.value = false
  historyEnabled.value = false
  error.value = ''
  link.value = ''
  releaseDialog.value!.showModal()
}
async function publish() {
  const granted = Object.fromEntries(audience.value.map((id,i) => [id,'device-' + (i+1)]))
  const fields = Object.fromEntries(audience.value.map(id => [id,mappedFields.value?.[id] ?? ['value',...extras.value[id]]]))
  const scenes = Object.fromEntries(releaseFloors.value.map((floor,i)=>[floor.sceneId,'scene-' + (i+1)]))
  const selection = documentState.value.additionalPages ? { entryPageId: entryPageId.value, pageIds: pageIds.value } : {}
  const selected = selectReleasePages(documentState.value, selection.entryPageId, selection.pageIds)
  compileProject(selected, {scenes,devices:granted,sources}, bookmarks.value)
  const result = await api<{id:string;token:string;number:number}>('manage/works/' + workId.value + '/releases','POST',{
    revision: documentState.value.revision, days: 1,
    ...selection,
    audience: { scenes, devices:granted, fields, inspectionExport:multi.value ? inspectionExport.value : false,
      alertEvents:multi.value ? alertEvents.value : false, history:multi.value ? historyEnabled.value : false },
  })
  publishedNumber.value = result.number
  link.value = location.origin + '/?work=' + result.id + '#' + result.token
}
async function historyList() {
  releases.value = await api('manage/works/' + workId.value + '/releases')
  historyDialog.value!.showModal()
}
async function restore(release: Release) {
  historyDialog.value?.close()
  if (!await confirmDialog.value!.open({
    title:'恢复 R' + release.number + ' 的作品配置？',
    description:'将生成新草稿，引用当前场景与设备。已发布版本和访问授权保持独立。',
    confirmText:'生成新草稿',
  })) return
  const result = await api<Work>('manage/works/' + workId.value + '/releases/' + release.id + '/restore',
    'POST',{revision:documentState.value.revision})
  await ensureSources(result.document)
  accept(result)
}
function keys(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return
  if (trying.value && event.key === 'Escape') trying.value = false
  if (!(event.ctrlKey || event.metaKey) || trying.value || event.target instanceof HTMLInputElement) return
  const key = event.key.toLowerCase()
  if (!['s','y','z'].includes(key)) return
  event.preventDefault()
  if (key === 's') void run(save)
  else historyStep(key === 'y' || event.shiftKey)
}
function leave(event: BeforeUnloadEvent) { if (dirty.value) event.preventDefault() }
let previewSceneId = ''
async function previewScene() {
  previewSceneId = activeScene.value.sceneId
  previewId.value = ''
  const source = activeScene.value === scene ? props.scene : activeScene.value
  const preview = await api<{id:string}>('manage/previews','POST',source)
  if (disposed) await api('manage/previews/' + preview.id,'DELETE')
  else previewId.value = preview.id
}
watch([activeScene, busy], ([floor,pending]) => {
  if (!pending && previewSceneId && previewSceneId !== floor.sceneId) void run(previewScene)
})
onMounted(() => {
  window.addEventListener('beforeunload', leave)
  window.addEventListener('keydown', keys)
  void run(async () => {
    listings.value = await api('manage/works?scene=' + encodeURIComponent(scene.sceneId))
    const last = localStorage.getItem(cacheKey)
    const id = props.initialWork ?? listings.value.find(w => w.id === last)?.id ?? (last === '' ? '' : listings.value.find(w => w.page === 'overview')?.id)
    await load(id ?? '')
    await previewScene()
  })
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', leave)
  window.removeEventListener('keydown', keys)
  if (previewId.value) void api('manage/previews/' + previewId.value,'DELETE').catch(() => {})
})
</script>
<template>
  <header class="work-header">
    <button :disabled="busy" @click="exit"><ArrowLeft/>场景</button><i/>
    <strong><Layers/>作品编排</strong>
    <span>{{ activeScene.name }}　/　{{ page.name ?? page.id }} {{ trying ? ' · 管理试播' : '' }}</span>
    <small class="save-state" :class="{pending: dirty}">{{ busy ? '处理中…' : dirty ? '尚未保存' : workId ? '已保存 · r' + documentState.revision : '新作品' }}</small>
    <span class="grow"/>
    <button aria-label="撤销" title="撤销 Ctrl Z" :disabled="busy || trying || !undoStack.length" @click="historyStep()"><Undo2/>撤销</button>
    <button aria-label="重做" title="重做 Ctrl Y" :disabled="busy || trying || !redoStack.length" @click="historyStep(true)"><Redo2/>重做</button>
    <button :disabled="busy || trying" @click="run(save)"><Save/>保存</button>
    <button class="outline" :disabled="busy || !previewId" @click="trying=!trying"><Play/>{{ trying ? '退出预览' : '预览' }}</button>
    <button v-if="owner" :disabled="busy || dirty || !workId || trying" @click="run(historyList)">发布记录</button>
    <button v-if="owner" class="primary" :disabled="busy || dirty || !workId || !!recovery" title="请先保存作品" @click="openRelease"><Upload/>发布</button>
  </header>
  <div v-if="error && !releaseDialog?.open" class="work-warning" role="alert">{{ error }}</div>
  <div v-if="backupWarning" class="work-warning">{{ backupWarning }}</div>
  <div v-if="recovery" class="work-warning row">
    {{ recovery }} · 本地 r{{ documentState.revision }}
    <button v-if="workId" :disabled="busy" @click="run(compare)">比较服务器版本</button>
    <button :disabled="busy" @click="run(()=>save(true))">另存为新作品</button>
    <button :disabled="busy" @click="run(save)">重试保存</button>
  </div>
  <div class="work-body" :class="{trying}" :inert="busy">
    <div v-if="!trying" class="work-panel">
      <div class="work-group">
        <Choice label="当前作品" :model-value="workId" :options="[{value:'',label:'新建作品'}, ...listings.map(w=>({value:w.id,label:w.page+' · '+w.id.slice(0,8)}))]"
          @update:model-value="id=>run(async()=>{if(await mayLeave()) await load(id)})"/>
        <div class="row">
          <button :disabled="!workId || dirty || (!!multi && !multiscene)" @click="run(copy)">复制作品</button>
          <button @click="importFile?.click()">导入配置</button>
          <input hidden type="file" accept=".json" ref="importFile" aria-label="作品 JSON"
            @change="()=>{ const file=importFile?.files?.[0]; if(file){importFile!.value='';run(()=>importConfig(file))} }"/>
        </div>
        <button :disabled="!workId || dirty" @click="run(exportSiteTemplate)"><Download/>导出脱敏作品包</button>
        <button @click="siteFile?.click()"><Upload/>导入跨站作品包</button>
        <input hidden type="file" accept=".json,application/json" ref="siteFile" aria-label="跨站作品包 JSON"
          @change="()=>{ const file=siteFile?.files?.[0]; if(file){siteFile!.value='';run(()=>siteImport!.open(file))} }"/>
        <small v-if="site">跨站作品 · {{ workDevices.length }} 台已绑定</small>
        <button v-if="!multi" aria-label="终端轮播" @click="loopSettings?.open()"><Play/>终端轮播<small>{{ page.terminalLoop?.enabled ? page.terminalLoop.stations.length + ' 站' : '关闭' }}</small></button>
      </div>
      <div class="work-group page-settings">
        <h3>当前页面 · {{ page === documentState.page ? '作品入口' : multi ? '多场景' : '共享场景' }}</h3>
        <label>页面名称
          <input :key="page.id" maxlength="40" :value="page.name ?? page.id"
            @change="editPage({name: ($event.target as HTMLInputElement).value.trim() || undefined})"/>
        </label>
        <Choice v-if="bookmarks.length || page.initialBookmarkId" label="初始镜头" :model-value="page.initialBookmarkId ?? ''"
          :options="[{value:'',label:'默认全景'}, ...bookmarks.map(b=>({value:b.id,label:b.name}))]"
          @update:model-value="id=>editPage({initialBookmarkId:id || undefined})"/>
        <div v-if="multipage" class="row">
          <button :disabled="pages.length>=4" @click="addPage(false)">新建页</button>
          <button :disabled="pages.length>=4" @click="addPage(true)">复制页</button>
        </div>
        <button v-if="page !== documentState.page" @click="deletePage">删除页面</button>
      </div>
      <div v-if="!site && (multi || (multiscene && pages.length>1))" class="work-group">
        <button v-if="!multi" @click="change({...documentState,multiScene:{locations:[]}})">启用多场景导航</button>
        <template v-else>
          <h3>多场景导航</h3>
          <small v-if="page === documentState.page">作品入口绑定 {{ scene.name }}，可在附加页选择其他场景。</small>
          <Choice v-else label="页面场景" :model-value="activeScene.sceneId" @update:model-value="id=>run(()=>mapScene(id))"
            :options="availableScenes.map(item=>({value:item.id,label:item.name+' · '+item.id.slice(0,8)}))"/>
          <DeviceLocations :floors="floors" :locations="multi.locations"
            @change="locations=>change({...documentState,multiScene:{locations}})"/>
          <small>多场景作品暂不支持受管终端、离线包和脱敏导出。</small>
          <small v-if="!multiscene">多场景新建已关闭，可继续使用已有作品。</small>
          <button v-if="floors.length===1" @click="change({...documentState,multiScene:undefined})">关闭多场景导航</button>
        </template>
      </div>
      <div class="work-group">
        <h3>布局模板</h3>
        <button v-for="id in templateIds" :key="id" :aria-pressed="page.template?.id===id" @click="apply(id)">
          <component :is="templates[id]"/>{{ templateNames[id] }}<small v-if="page.template?.id===id">v1</small>
        </button>
      </div>
      <div class="work-group">
        <h3>模块</h3>
        <template v-for="module in documentState.modules" :key="module">
          <button v-if="module!=='space'" :aria-label="(suspended(module)?'启用':'挂起')+moduleNames[module]" @click="toggleModule(module)">
            <component :is="suspended(module)?EyeOff:Eye"/>{{ moduleNames[module] }}<small>{{ suspended(module)?'已挂起':'启用中' }}</small>
          </button>
          <div v-else class="row"><Box/>三维空间<small>页面必需</small></div>
        </template>
      </div>
      <div class="work-group">
        <h3>页面组件</h3>
        <button v-for="item in page.widgets" :key="item.id" :aria-pressed="selectedId===item.id" @click="selectedId=item.id">
          <component :is="item.sceneRef?Box:ChartColumn"/>{{ titleOf(item) }}<small>{{ suspended(widgetModule(item))?'挂起':item.frame?.z }}</small>
        </button>
      </div>
    </div>
    <div class="work-center">
      <nav v-if="pages.length>1" class="work-pages" aria-label="作品页面">
        <button v-for="item in pages" :key="item.id" :aria-pressed="page.id===item.id" @click="switchPage(item.id)">{{ item.name ?? item.id }}</button>
      </nav>
      <div v-if="!trying" class="work-ruler"><span>{{ page.template ? templateNames[page.template.id] : '默认布局' }} · v1</span><span>1920 × 1080　网格 8　吸附 6 px</span></div>
      <Viewer v-if="previewId" :key="previewId" :id="previewId" preview :layout="page" :editing="!trying" :widget-id="selectedId"
        :layout-fields="mappedFields" :layout-camera="bookmarks.find(b=>b.id===page.initialBookmarkId)" :multi-layout="pages.length>1"
        :bindings="bindings" :initial-selection="props.selected" @choose="selectedId=$event" @move-widget="(id,frame)=>patch(id,{frame})"/>
      <div v-if="!trying" class="work-ruler"><span>拖动标题调整位置 · 单击选择 · 双击查看详情</span><span>{{ workDevices.length }} 台已绑定</span></div>
    </div>
    <WorkProperties v-if="!trying && selectedWidget" :widget="selectedWidget" :page="page" :devices="workDevices" :scene="activeScene.name"
      @patch="patch(selectedId,$event)" @toggle="toggleRule" @try="trying=true" @recipe="recipe" @remove="removeWidget"/>
  </div>
  <ConfirmDialog ref="confirmDialog"/>
  <SiteTemplateImport ref="siteImport" :scene-id="scene.sceneId" :scene-name="scene.name" :dirty="dirty" @imported="accept"/>
  <TerminalLoopSettings ref="loopSettings" :bookmarks="bookmarks" :loop="page.terminalLoop"
    @apply="terminalLoop=>editPage({ terminalLoop })"/>
  <dialog ref="compareDialog" class="app-dialog work-compare" aria-label="比较草稿">
    <h2>比较草稿</h2>
    <div v-if="remote" class="work-columns">
      <section v-for="(doc,index) in [documentState, remote]" :key="index">
        <strong>{{ index ? '服务器' : '本地' }} · r{{ doc.revision }}</strong>
        <pre>{{ summary(doc) }}</pre>
        <details><summary>完整配置</summary><pre>{{ JSON.stringify(doc,null,2) }}</pre></details>
      </section>
    </div>
    <div class="dialog-actions">
      <button @click="compareDialog?.close()">返回</button>
      <button v-if="remote" @click="compareDialog?.close();accept({id:workId,document:remote})">放弃本地，采用服务器版本</button>
      <button class="primary" @click="compareDialog?.close();run(()=>save(false,remote?.revision))">用本地配置替换 r{{ remote?.revision }}</button>
    </div>
  </dialog>
  <dialog class="app-dialog" ref="historyDialog" aria-label="发布记录" @close="managedRelease=undefined">
    <h2>发布记录</h2>
    <p v-if="!releases.length">此作品尚未发布</p>
    <div v-for="release in releases" :key="release.id" class="work-history">
      <strong>R{{ release.number }} · 草稿 r{{ release.revision }}
        <small v-if="release.entry">受管终端和离线包仅展示入口页「{{ release.entry }}」</small>
      </strong>
      <span>{{ release.revoked ? '已撤销' : release.expires <= Date.now() ? '已过期' : '有效' }}</span>
      <small v-if="release.multiScene">多场景版本暂不支持受管终端和离线包</small>
      <button v-else-if="owner && !release.revoked && release.expires>Date.now()" @click="managedRelease=release">受管终端</button>
      <button v-if="release.restorable" @click="run(()=>restore(release))">恢复 R{{ release.number }}</button>
      <small v-else>旧版本无草稿快照</small>
    </div>
    <button @click="historyDialog?.close()">关闭</button>
    <TerminalManager v-if="managedRelease" :release="managedRelease" @close="managedRelease=undefined"/>
  </dialog>
  <dialog class="app-dialog" ref="releaseDialog" @cancel="busy && $event.preventDefault()" @close="link='';error=''">
    <h2>发布作品 · r{{ documentState.revision }}</h2>
    <template v-if="!link">
      <p v-if="site">只读访问 1 天。授权所选设备的可见模型和导入时绑定的指标。离线导出关闭。</p>
      <p v-else>只读访问 1 天。授权所选设备的可见模型、主指标和勾选的附加字段。离线导出关闭。</p>
      <section v-if="pages.length>1" class="release-pages">
        <strong>发布页面</strong>
        <label v-for="item in pages" :key="item.id" class="row">
          <input type="checkbox" :value="item.id" v-model="pageIds" :disabled="item.id===entryPageId"/>
          {{ item.name ?? item.id }}
        </label>
        <Choice label="发布入口" v-model="entryPageId"
          :options="pages.filter(item=>pageIds.includes(item.id)).map(item=>({value:item.id,label:item.name ?? item.id}))"/>
        <p v-if="!multi">所选页面共用场景和设备授权。受管终端轮播和旧版离线包仅展示发布入口页。</p>
      </section>
      <p v-if="multi">仅冻结已勾选页面的场景。多场景发布暂不支持受管终端和离线导出。</p>
      <MultiChoice label="授权设备" :options="releaseDevices" v-model="audience"/>
      <template v-for="binding in releaseBindings" :key="binding.deviceInstanceId">
        <template v-if="audience.includes(binding.deviceInstanceId)">
          <p v-if="mappedFields">{{ binding.title }} · {{ mappedFields[binding.deviceInstanceId].map(field =>
            field === 'value' ? binding.label : binding.fields?.[Number(field.slice(6))]?.label).join('、') }}</p>
          <template v-else>
            <label v-for="(field,index) in binding.fields" :key="index" class="row">
              <input type="checkbox" :value="'field-'+index" v-model="extras[binding.deviceInstanceId]"/>
              {{ binding.title }} · {{ field.label }}
            </label>
          </template>
        </template>
      </template>
      <section v-if="multi" class="release-pages">
        <label class="row"><input type="checkbox" v-model="alertEvents"/>允许查看上游活动告警</label>
        <small>默认关闭 · 仅可信来源的当前活动事件，与当前异常、离线和 CSV 独立</small>
        <label class="row"><input type="checkbox" v-model="historyEnabled"/>允许查看历史测点趋势</label>
        <small>默认关闭 · 仅显式历史源的真实数值样本，不从当前值或活动告警生成</small>
        <label class="row"><input type="checkbox" v-model="inspectionExport"/>允许导出当前异常巡检CSV</label>
        <small>默认关闭 · 仅当前授权截面，不含历史或确认记录，与离线无关</small>
      </section>
      <div role="alert" class="work-warning" v-if="error">{{ error }}</div>
      <div class="dialog-actions"><button :disabled="busy" @click="releaseDialog?.close()">取消</button>
        <button class="primary" :disabled="busy || !audience.length" @click="run(publish)">确认发布</button></div>
    </template>
    <template v-else>
      <strong>R{{ publishedNumber }} 已发布 · {{ audience.length }} 台设备</strong>
      <a :href="link" target="_blank" rel="noopener">打开只读作品</a>
      <button @click="copyLink">{{ copied ? '已复制' : '复制分享链接' }}</button>
      <div role="alert" v-if="error">{{ error }}</div>
      <button @click="releaseDialog?.close()">关闭</button></template>
  </dialog>
</template>
