<script setup lang="ts">
import Choice from './Choice.vue'
import './workbench.css'
import { ref, nextTick, computed, onMounted, watch, onBeforeUnmount } from 'vue'
import {ancestors,reparent,tree} from '../../packages/scene-engine/tree'
import {Eye,EyeOff,Lock,Unlock,MapPin,Folder,Settings2} from 'lucide-vue-next'
import {readDraft,saveDraft,clearDraft} from './drafts'
import Viewer from './Viewer.vue'
import WorkEditor from './WorkEditor.vue'
import Thumbnail from './Thumbnail.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import PromptDialog from './PromptDialog.vue'
import AssetDiff from './AssetDiff.vue'
import {
  Boxes,
  Box,
  Plus,
  Layers,
  LayoutGrid,
  Trash2,
  Upload,
  Play,
  Save,
  Undo2,
  Redo2,
  PanelLeft,
  Move,
  Rotate3D,
  Scaling,
  MousePointer2,
  Copy,
  Search,
  Database,
  Cloud,
  ChevronDown,
  Orbit,
  SlidersHorizontal,
  CircleCheck,
  ScrollText,
  X,
} from 'lucide-vue-next'
import Canvas from './Canvas.vue'
import type { Scene, Model, Asset, Binding } from '../../packages/scene-contract'
import { labels, matchedComparison, type Reading, type DeviceInstance } from '../../packages/data-contract'
import type { Mode } from './gizmo'
import { api } from './api'
import { bindingReuseIssue, canReuseOn, parseBindingReuseImport, reuseBindingBatch, reuseTargetPath } from './binding-reuse'
import { createReleaseClock, getReleaseState } from './release-status'
import { canArrayOn, planArrayPlacement } from './array-placement'

interface Workspace {
  sharedPages: string[]
  multipage: boolean
  multiscene: boolean
  scenes:{id:string,name:string,archived:boolean,deleted:boolean}[]
  versions:{id:string,name:string,created:number}[]
  draft: Scene
  role:'owner'|'editor'
  actor:string
  assets: Asset[]
  source?: string
  sources:{id:string,label:string,mode:'collection'|'device',protocol:'rest'|'mqtt'|'sse'|'ws',period:number,requires_secret:number,hasSecret:number,hasHistory:number}[]
  presets:{name:string,binding:Binding}[]
  devices:DeviceInstance[]
  releases: { id: string; revoked: number; expires: number }[]
}
const doc = ref<Scene>()
const sharedPages = ref<string[]>([])
const multipage = ref(false)
const multiscene = ref(false)
const assets = ref<Asset[]>([])
const assetQuery = ref('')
const visibleAssets = computed(() => assets.value.filter(asset =>
  (asset.name + ' ' + (asset.tags ?? '')).toLowerCase().includes(assetQuery.value.trim().toLowerCase())))
const inspector = ref<HTMLElement>()
const releases = ref<Workspace['releases']>([])
const releaseNow = ref(Date.now())
const releaseClock = createReleaseClock({
 now: () => Date.now(),
 setTimeout: (callback, delay) => window.setTimeout(callback, delay),
 clearTimeout: handle => window.clearTimeout(handle as number),
}, now => { releaseNow.value = now })
watch(releases, value => releaseClock.update(value), { immediate: true })
const source=ref('')
const sources=ref<Workspace['sources']>([]),presets=ref<Workspace['presets']>([])
const devices=ref<DeviceInstance[]>([])
const sourceDialog=ref<HTMLDialogElement>(),publishDialog=ref<HTMLDialogElement>()
const defaultSource=ref('')
const sourceForm=ref({endpoint:'',label:'',mode:'collection' as 'collection'|'device',protocol:'rest' as 'rest'|'mqtt'|'sse'|'ws',period:10000,required:false,historyEndpoint:''})
watch(()=>sourceForm.value.protocol,(protocol)=>{
 if(['sse','ws'].includes(protocol))sourceForm.value.mode='collection'
 if(protocol!=='rest')sourceForm.value.historyEndpoint=''
})
const secret=ref(''),selectedSource=ref('')
const releaseDays=ref(1)
const validExpiry = computed(() => Number.isInteger(releaseDays.value) && releaseDays.value >= 1 && releaseDays.value <= 30)
const role=ref<'owner'|'editor'>('owner'),actor=ref('')
const isOwner=computed(()=>role.value==='owner')
interface AuditEntry {event:string;result:string;targetDigest:string;createdAt:number;actor:string;ipDigest:string}
const auditDialog=ref<HTMLDialogElement>(),auditEntries=ref<AuditEntry[]>([]),auditRelease=ref('')
async function loadAudit(){
 auditEntries.value=await api<AuditEntry[]>(auditRelease.value?'manage/release-access/'+auditRelease.value+'?limit=50':'manage/audit-logs?limit=50')
}
async function openAudit(){
 auditRelease.value=''
 await loadAudit()
 auditDialog.value?.showModal()
}
watch(auditRelease,()=>{if(auditDialog.value?.open)void action(loadAudit)})
const previewId=ref('')
const confirmDialog=ref<InstanceType<typeof ConfirmDialog>>()
const promptDialog=ref<InstanceType<typeof PromptDialog>>()
interface PromptField {key:string,label:string,value?:string,placeholder?:string,required?:boolean}
function askConfirm(title:string,confirmText='确认',danger=false,description?:string){
 return confirmDialog.value!.open({title,confirmText,danger,description})
}
function askPrompt(title:string,fields:PromptField[]){
 return promptDialog.value!.open({title,fields})
}
async function togglePreview(){
 if(preview.value){
  const id=previewId.value
  preview.value=false
  previewId.value=''
  if(id)await api('manage/previews/'+id,'DELETE').catch(()=>{})
  return
 }
 const {id}=await api<{id:string}>('manage/previews','POST',doc.value)
 previewId.value=id
 preview.value=true
}
async function addSource(){
 const {id}=await api<{id:string}>('manage/sources','POST',{...sourceForm.value,historyEndpoint:sourceForm.value.historyEndpoint.trim()||undefined})
 selectedSource.value=id
 sourceForm.value={endpoint:'',label:'',mode:'collection',protocol:'rest',period:10000,required:false,historyEndpoint:''}
 await load()
}
async function setSecret(){
 const value=secret.value
 secret.value=''
 await api('manage/sources/'+selectedSource.value+'/secret','PUT',{secret:value})
 await load()
}
async function presetSave(){
 const result=await askPrompt('设备档案名',[{key:'name',label:'档案名称',value:binding.value?.title}])
 const name=result?.name.trim()
 if(!name)return
 await api('manage/presets','POST',{name,binding:binding.value})
 await load()
}
function reuse(index:number){
 const p=presets.value[index]?.binding
 if(!p||!current.value)return
 unbind()
 const b:Binding={...JSON.parse(JSON.stringify(p)),id:uid()}
 doc.value!.bindings.push(b)
 current.value.bindingId=b.id
}
function reuseDevice(id:string){
 const device=devices.value.find(item=>item.id===id)
 if(!device||!current.value)return
 unbind()
 const b:Binding={...JSON.parse(JSON.stringify(device.binding)),id:uid(),deviceInstanceId:device.id,
  sourceVersion:device.dataSourceId,externalDeviceId:device.externalDeviceId}
 doc.value!.bindings.push(b)
 current.value.bindingId=b.id
}
function configurationIssue(b?: Binding) {
  if (!b) return ''
  if (!b.sourceVersion) return '选择数据源。缺少凭证时，请联系 Owner。'
  const sourceConfig = sources.value.find(source => source.id === b.sourceVersion)
  if (!sourceConfig) return '选择已登记的数据源。'
  if (!b.externalDeviceId) return '填写数据源中的设备 ID，例如 A。'
  if (!b.deviceIdPath && sourceConfig.mode !== 'device') return '填写设备 ID 路径，例如 /id。'
  if (!b.fieldPath) return '填写读数字段路径。'
  for (const [key, label] of Object.entries(paths)) {
    const path = b[key as keyof typeof paths]
    if (path && (!path.startsWith('/') || /~(?![01])/.test(path) || path.length > 200))
      return label + '应以 / 开头，~ 与 / 在键名中分别写为 ~0 和 ~1。'
  }
  if (!Number.isFinite(b.threshold)) return '请输入数值阈值。'
  if (!Number.isInteger(b.maxAgeSeconds) || b.maxAgeSeconds < 2 || b.maxAgeSeconds > 86400)
    return '有效期须为整数，范围为 2 至 86400 秒。'
  if (b.rules?.some(rule => typeof rule.operand !== b.valueType || (b.valueType !== 'number' && rule.op !== 'eq')))
    return '检查优先规则的比较值类型，文本和布尔字段仅支持等于。'
  return ''
}
const reuseDialog = ref<HTMLDialogElement>()
const reuseTargetIds = ref<string[]>([])
const reuseIdentities = ref<Record<string, string>>({})
const reuseError = ref('')
const reuseClipboard = ref('')
const reuseImportPreview = ref<ReturnType<typeof parseBindingReuseImport>>()
const reuseImportStatusLabels = { matched: '可填入', unmatched: '未匹配', ambiguous: '有歧义', protected: '受保护', duplicate: '重复', invalid: '非法' } as const
let reuseSourceSignature = ''
let reuseSceneId = ''
const reuseTargets = computed(() => {
 const nodes = doc.value?.nodes ?? []
 return nodes.filter(node => canReuseOn(node, nodes))
})
const reuseEntries = computed(() => reuseTargetIds.value.map(targetId => ({ targetId, identity: reuseIdentities.value[targetId] ?? '' })))
const reuseReady = computed(() => !!binding.value && !configurationIssue(binding.value))
const reuseSourceLabel = computed(() => sources.value.find(source => source.id === binding.value?.sourceVersion)?.label)
function resetReuseBinding() {
 reuseTargetIds.value = []
 reuseIdentities.value = {}
 reuseError.value = ''
 reuseClipboard.value = ''
 reuseImportPreview.value = undefined
}
function previewBindingReuseImport() {
 if (!doc.value || !binding.value) return
 const result = parseBindingReuseImport(reuseClipboard.value, doc.value, binding.value)
 reuseImportPreview.value = result
 if (!result.valid) return
 reuseTargetIds.value = result.entries.map(entry => entry.targetId)
 reuseIdentities.value = Object.fromEntries(result.entries.map(entry => [entry.targetId, entry.identity]))
 reuseError.value = ''
}
function openReuseBinding() {
 if (!doc.value || preview.value || !reuseReady.value || !reuseTargets.value.length) return
 reuseSceneId = doc.value.sceneId
 reuseSourceSignature = JSON.stringify(binding.value)
 resetReuseBinding()
 reuseDialog.value?.showModal()
}
async function applyBindingReuse() {
 const scene = doc.value
 const sourceBinding = binding.value
 if (!scene || preview.value || !sourceBinding || scene.sceneId !== reuseSceneId ||
     JSON.stringify(sourceBinding) !== reuseSourceSignature || !reuseReady.value) {
  reuseDialog.value?.close()
  feedback('绑定或目标已变化，请重新选择')
  return
 }
 const issue = bindingReuseIssue(scene, sourceBinding, reuseEntries.value)
 if (issue) {
  reuseError.value = issue
  await nextTick()
  const input = reuseDialog.value?.querySelector<HTMLInputElement>('.reuse-target-list input[type="text"]') ??
    reuseDialog.value?.querySelector<HTMLInputElement>('.reuse-target-list input[type="checkbox"]')
  input?.focus()
  return
 }
 const entries = reuseEntries.value
 doc.value = reuseBindingBatch(scene, sourceBinding, entries, uid)
 const firstTarget = entries[0].targetId
 reuseDialog.value?.close()
 pickNode(firstTarget)
 await nextTick()
 tab.value = '数据绑定'
 feedback(`已应用 ${entries.length} 个绑定到草稿 · 待测试映射 · 可一次撤销`)
}
const mappingIssue = computed(() => configurationIssue(binding.value))
const bindingMode=computed(()=>sources.value.find(s=>s.id===binding.value?.sourceVersion)?.mode)
const bindingProtocol=computed(()=>sources.value.find(s=>s.id===binding.value?.sourceVersion)?.protocol??'rest')

const scenes=ref<Workspace['scenes']>([]),versions=ref<Workspace['versions']>([])
const projects=ref<HTMLDialogElement>()
const entryPicker=ref<HTMLDialogElement>(),candidates=ref<string[]>([]),entry=ref(''),pendingFile=ref<File>(),pendingRoot=ref('')
const ownModelInput=ref<HTMLInputElement>(),pendingPlacement=ref(false)
const autoState=ref(''),compare=ref<Scene>()
let autosave=0,retryDelay=1500
let disposed=false,sceneGeneration=0,editGeneration=0,draftLoading=0
const savingScenes=new Set<string>()
const recovery=ref<Scene>()
function selectDocument(scene:Scene){
 clearTimeout(autosave)
 sceneGeneration++
 retryDelay=1500
 autoState.value=''
 const serial=JSON.stringify(scene)
 history.value=[];future.value=[];last=JSON.stringify({...scene,revision:0})
 saved.value=serial
 doc.value=scene
 restoreSelected(scene)
 localStorage.setItem('studio:last',scene.sceneId)
}
function restoreSelected(scene:Scene){
 const id=localStorage.getItem('studio:selected:'+scene.sceneId)
 const restored=id&&scene.nodes.some(n=>n.id===id)?id:scene.nodes[0]?.id??''
 selection.value=restored?[restored]:[]
 selected.value=restored
}
async function newScene(from?:string){
 const result=await askPrompt(from?'副本名称':'新场景名称',[{key:'name',label:'场景名称',value:from?(doc.value!.name+' · 副本').slice(0,80):'新建场景'}])
 const name=result?.name.trim()
 if(!name)return
 if(dirty.value && !from && !await askConfirm('切换场景？','继续新建',false,'未保存编辑将保留在浏览器草稿。'))return
 if(from&&autoState.value!=='版本冲突')await saveIfNeeded()
 const d=await api<Scene>('manage/scenes','POST',{name,from,copy:from&&autoState.value==='版本冲突'?doc.value:undefined})
 await load(true,d.sceneId)
 if(from)feedback(`已创建「${name}」；原场景与已发布版本保持不变。`)
 projects.value?.close()
}
async function template(key:string){
 const d=await api<Scene>('manage/templates/'+key,'POST',{})
 await load(true,d.sceneId)
 projects.value?.close()
}
async function configureFirst(){
 if(!doc.value)return
 const review=doc.value.bindings.find(b=>configurationIssue(b)||diagnosticStatus(b)!=='live')
 const target=(review?doc.value.nodes.find(n=>n.bindingId===review.id):undefined)??doc.value.nodes.find(n=>n.kind!=='group'&&!n.bindingId)??doc.value.nodes.find(n=>n.kind!=='group')
 if(!target)return
 pickNode(target.id)
 await nextTick()
 tab.value='数据绑定'
 sceneSettings.value=false
}
async function switchScene(id:string){
 if(doc.value?.sceneId===id){projects.value?.close();return}
 if(dirty.value && !await askConfirm('切换场景？','继续切换',false,'未保存编辑将保留在浏览器草稿。'))return
 await load(true,id)
 projects.value?.close()
}
async function toggleArchive(id:string,archived:boolean){
 await api('manage/scenes/'+id,'PATCH',{archived})
 if(archived&&id===doc.value?.sceneId){localStorage.removeItem('studio:last');await load(true,'')}
 else await load()
}
async function softDeleteScene(id:string){
 if(!await askConfirm('软删除此场景？','确认删除',true,'可在场景管理中恢复。'))return
 await api('manage/scenes/'+id,'DELETE')
 if(id===doc.value?.sceneId){localStorage.removeItem('studio:last');await load(true,'')}
 else await load()
}
async function restoreDeletedScene(id:string){
 await api('manage/scenes/'+id+'/restore','POST',{})
 await load()
}
async function projectImport(e:Event){
 const input=e.target as HTMLInputElement
 const file=input.files?.[0]
 input.value=''
 if(!file)return
 await action(async()=>{
 const scene=await api<Scene>('manage/projects','POST',file)
 await load(true,scene.sceneId)
 projects.value?.close()
 feedback('项目包已导入')
 })
}
async function snapshot(){
 await saveIfNeeded()
 const result=await askPrompt('版本名称',[{key:'name',label:'版本名称',value:'版本 r'+doc.value?.revision}])
 const name=result?.name.trim()
 if(name){
  await api('manage/versions','POST',{name,scene:doc.value!.sceneId,revision:doc.value!.revision})
  await load()
 }
}
async function restoreVersion(id:string){
 if(!await askConfirm('将此版本恢复为新的草稿修订？','确认恢复',false,'不会覆盖命名版本或已发布页面；当前草稿会先保存。'))return
 await saveIfNeeded()
 const next=await api<Scene>('manage/versions/'+id+'/restore','POST',{scene:doc.value!.sceneId,revision:doc.value!.revision})
 selectDocument(next)
 await load()
 feedback('已恢复为新的草稿修订；命名版本与已发布页面保持不变。')
}
async function editAsset(a:Asset){
 const result=await askPrompt('名称和标签',[
  {key:'name',label:'资产名称',value:a.name},
  {key:'tags',label:'资产标签，用逗号分隔',value:a.tags??'',required:false},
 ])
 const name=result?.name.trim()
 if(!name)return
 await api('manage/assets/'+a.id,'PATCH',{name,tags:result!.tags})
 await load()
}

const assetDiff=ref<InstanceType<typeof AssetDiff>>()
function openDiff(asset:Asset){assetDiff.value?.open(asset,assets.value,doc.value!)}
function applyMigration(scene:Scene){
 const before=doc.value!
 const changed=scene.nodes.filter((node,index)=>node.assetVersionId!==before.nodes[index]?.assetVersionId).length
 doc.value=scene
 saved.value=JSON.stringify(scene)
 feedback(`已迁移 ${changed} 个对象，发布快照未改变`)
}
const password = ref('')
const busy = ref(false),
  checking = ref(true)
const error = ref(''),
  saved = ref(''),
  link = ref('')
const shareInput=ref<HTMLInputElement>(),shareReleaseId=ref('')
const copyMessage=ref(''),copyFailed=ref(false)
const shareRelease=computed(()=>releases.value.find(release=>release.id===shareReleaseId.value))
const selected = ref(''),
  selection = ref<string[]>([]),
  tab = ref('属性'),
  mode = ref<Mode>('translate')
const result = ref<Reading & {diagnostics?:{httpStatus?:number,durationMs?:number,sample?:string,truncated?:boolean}}>()
const current = computed(() => doc.value?.nodes.find((n) => n.id === selected.value))
const binding = computed(() => doc.value?.bindings.find((b) => b.id === current.value?.bindingId))
const checks = ref<Record<string, { signature: string; quality: Reading['quality']; at: number }>>({})
const checkNow = ref(Date.now())
let checkTimer = 0
const configuredBindings = computed(() => doc.value?.bindings.filter(b => !configurationIssue(b)) ?? [])
const unconfigured = computed(() => (doc.value?.bindings.length ?? 0) - configuredBindings.value.length)
function diagnosticStatus(b: Binding) {
  const check = checks.value[b.id]
  if (!check || check.signature !== JSON.stringify(b)) return 'untested'
  if (check.quality !== 'live') return 'failed'
  return checkNow.value - check.at > b.maxAgeSeconds * 1000 ? 'expired' : 'live'
}
const verifiedBindings = computed(() => configuredBindings.value.filter(b => diagnosticStatus(b) === 'live'))
const diagnosticIssues = computed(() => configuredBindings.value.filter(b => ['failed', 'expired'].includes(diagnosticStatus(b))).length)
const untestedBindings = computed(() => configuredBindings.value.length - verifiedBindings.value.length - diagnosticIssues.value)
const guideReady = computed(() => configuredBindings.value.length > 0 && !unconfigured.value && verifiedBindings.value.length === configuredBindings.value.length)
const staticObjects = computed(() => doc.value?.nodes.filter(n => n.kind !== 'group' && !n.bindingId &&
  !(n.inherit && doc.value?.nodes.find(parent => parent.id === n.parentId)?.bindingId)).length ?? 0)
const bindingNext = computed(() => {
  if (unconfigured.value) return '完善绑定配置'
  if (diagnosticIssues.value) return '重新测试映射'
  if (verifiedBindings.value.length < configuredBindings.value.length) return '测试当前绑定'
  return doc.value?.bindings.length ? '配置下一台设备' : '配置首台设备'
})
const dirty = computed(() => JSON.stringify(doc.value) !== saved.value)
const axes = ['X', 'Y', 'Z']
const icons = { translate: Move, rotate: Rotate3D, scale: Scaling, select: MousePointer2 }
const canvas = ref<InstanceType<typeof Canvas>>()
const composing = ref(false)
const portal = ref<HTMLDialogElement>()
const portalWorks = ref<{id:string;sceneRef:string;page:string;revision:number}[]>([])
const initialWork = ref<string>()
async function openPortal() {
  portalWorks.value = await api('manage/works')
  portal.value?.showModal()
}
async function openWork(id: string, sceneId: string) {
  portal.value?.close()
  if (dirty.value) await save()
  if (dirty.value) throw Error('请先保存场景')
  if (sceneId !== doc.value?.sceneId) await load(true, sceneId)
  if (sceneId !== doc.value?.sceneId) throw Error('作品场景不可用')
  await compose(id)
}
let sceneCamera: Scene['defaultCamera'] | undefined
async function compose(id?: string) {
  if (dirty.value) await save()
  if (dirty.value) throw Error('请先保存场景，再编排作品')
  sceneCamera = canvas.value?.currentCamera()
  initialWork.value = id
  composing.value = true
}
async function backToScene(names: string[]) {
  sharedPages.value = names
  composing.value = false
  await nextTick()
  if (sceneCamera) canvas.value?.applyView(sceneCamera)
}
const collapsed = ref(false),
  query = ref(''),
  preview = ref(false)
const guideVisible=ref(localStorage.getItem('studio:guide')!=='hidden')
function toggleGuide(visible:boolean){
 guideVisible.value=visible
 localStorage.setItem('studio:guide',visible?'visible':'hidden')
}
const tools: Record<Mode, string> = { select: '选择', translate: '移动', rotate: '旋转', scale: '缩放' }
const toolShortcuts: Record<Mode, string> = { select: 'Esc', translate: 'W', rotate: 'E', scale: 'R' }
const groups = { position: '位置 · m', rotationRadiansXYZ: '旋转 · °', scale: '缩放' }
const paths = {
  itemsPath: '集合路径',
  deviceIdPath: '设备 ID 路径',
  sourceTimestampPath: '时间路径（可空）',
  fieldPath: '读数字段路径',
}
const advancedPaths = {
  itemsPath: paths.itemsPath,
  deviceIdPath: paths.deviceIdPath,
  sourceTimestampPath: paths.sourceTimestampPath,
}
const advancedConfigured = computed(() => {
 const b=binding.value
 return !!b&&(b.itemsPath!=='/items'||b.deviceIdPath!=='/id'||b.sourceTimestampPath!=='/time'||b.maxAgeSeconds!==300)
})
const detailConfigured = computed(() => {
 const b=binding.value
 if(!b)return false
 const defaultPrecision=b.sourceVersion===defaultSource.value?1:undefined
 return !!(b.note||b.fields?.length||b.rules?.length||b.links?.length)||b.precision!==defaultPrecision
})
const pathExamples = {
  itemsPath: '/items',
  deviceIdPath: '/id',
  sourceTimestampPath: '/time',
  fieldPath: '/metrics/temperature',
}
const retestNeeded = ref(false)
const uid = () => crypto.randomUUID()
watch(selected, (value) => {
  if(!selection.value.includes(value))selection.value=value?[value]:[]
  const scene=doc.value
  if(scene&&scene.nodes.some(n=>n.id===value))localStorage.setItem('studio:selected:'+scene.sceneId,value)
  tab.value = '属性'
  error.value = ''
})
watch(
  binding,
  (value, previous) => {
    retestNeeded.value = value === previous && (!!result.value || retestNeeded.value)
    result.value = undefined
  },
  { deep: true },
)
async function action(task: () => Promise<void>) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await task()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求失败'
  } finally {
    busy.value = false
  }
}
async function load(initial=false,id=doc.value?.sceneId??localStorage.getItem('studio:last')??''){
 const path='manage/workspace'
 let w:Workspace
 try{w=await api(path+(id?'?scene='+encodeURIComponent(id):''))}
 catch(e){
 if(!initial||!id||(e as {status?:number}).status!==404)throw e
 w=await api(path)
 }
 if(disposed)return
 if(initial){
  draftLoading++
  try{
   selectDocument(w.draft)
   const generation=sceneGeneration
   const recovered=await readDraft(w.draft.sceneId).catch(()=>undefined)
   if(disposed||generation!==sceneGeneration)return
   recovery.value=recovered
   if(recovery.value && JSON.stringify(recovery.value)===JSON.stringify(w.draft))recovery.value=undefined
  }finally{draftLoading--}
 }
 assets.value=w.assets
 sharedPages.value=w.sharedPages
 multipage.value=w.multipage
 multiscene.value=w.multiscene
 releases.value=w.releases
 sources.value=w.sources
 presets.value=w.presets
 devices.value=w.devices
 role.value=w.role
 actor.value=w.actor
 defaultSource.value=w.source??''
 source.value=w.source??w.sources[0]?.id??''
 scenes.value=w.scenes
 versions.value=w.versions
}
function recover(){
 if(!recovery.value)return
 if(recovery.value.revision!==doc.value?.revision)autoState.value='版本冲突'
 doc.value=recovery.value
 restoreSelected(doc.value)
 recovery.value=undefined
}
onMounted(async () => {
  checkTimer = window.setInterval(() => {
    if (Object.keys(checks.value).length) checkNow.value = Date.now()
  }, 1000)
  try {
    await load(true)
  } catch (e) {
    if ((e as Error).message !== '访问已失效或没有权限') error.value = '服务不可用，请检查后重试'
  } finally {
    checking.value = false
  }
})
async function login() {
  await api('login', 'POST', { key: password.value })
  password.value = ''
  await load(true)
}
async function upload(e: Event, place = false) {
  assetQuery.value = ''
  pendingPlacement.value = place
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await action(async () => {
    if(file.size>12*1024*1024)throw Error('单个文件请控制在 12 MiB 以内')
    await uploadFile(file)
  })
}
async function uploadVersion(e:Event,a:Asset){
 const input=e.target as HTMLInputElement
 pendingPlacement.value=false
 const file=input.files?.[0]
 input.value=''
 if(!file)return
 await action(async()=>{
  if(file.size>12*1024*1024)throw Error('单个文件请控制在 12 MiB 以内')
  await uploadFile(file,'',a.id)
 })
}
async function uploadFile(file:File,entryName='',rootId=''){
 pendingRoot.value=rootId
 const path=(rootId?'manage/assets/'+rootId+'/versions':'manage/assets')+'?name='+encodeURIComponent(file.name)+(entryName?'&entry='+encodeURIComponent(entryName):'')
 const result=await api<{id?:string,candidates?:string[]}>(path,'POST',file)
 if(result.candidates){
  candidates.value=result.candidates
  entry.value=result.candidates[0]??''
  pendingFile.value=file
  entryPicker.value?.showModal()
 }else{
  const place=pendingPlacement.value
  pendingPlacement.value=false
  pendingFile.value=undefined
  pendingRoot.value=''
  entryPicker.value?.close()
  await load()
  const asset=assets.value.find(asset=>asset.id===result.id)
  if(place&&asset&&doc.value&&!doc.value.nodes.length){
   add(asset)
   feedback('模型已放入场景，可在右侧命名。')
  }
 }
}
function add(a: Asset) {
  const id = uid()
  doc.value!.nodes.push({
    id,
    assetVersionId: a.id,
    name: a.name.replace(/\.(glb|zip)$/i,''),
    bindingId: null,
    position: [doc.value!.nodes.length * 2, 0, 0],
    rotationRadiansXYZ: [0, 0, 0],
    scale: [1, 1, 1],
  })
  selected.value = id
}
function unbind() {
  if (!current.value || !doc.value) return
  const id=current.value.bindingId
  current.value.bindingId=null
  if(!doc.value.nodes.some(n=>n.bindingId===id))doc.value.bindings=doc.value.bindings.filter(b=>b.id!==id)
}
const placing=ref(false), dragged=ref(''),sceneSettings=ref(false)
watch([selected, tab, sceneSettings], () => inspector.value?.scrollTo(0, 0), { flush: "post" })
const ordered=computed(()=>tree(doc.value?.nodes??[]).filter(n=>n.name.includes(query.value)))
function pickNode(id:string,additive=false,range=false){
 if(range&&selected.value){
  const ids=ordered.value.map(n=>n.id)
  const from=ids.indexOf(selected.value),to=ids.indexOf(id)
  if(from>=0&&to>=0){
   const values=ids.slice(Math.min(from,to),Math.max(from,to)+1)
   selection.value=[...new Set(additive?[...selection.value,...values]:values)]
  }
 }else if(additive){
  selection.value=selection.value.includes(id)?selection.value.filter(value=>value!==id):[...selection.value,id]
 }else selection.value=[id]
 selected.value=selection.value.at(-1)??''
 sceneSettings.value=false
}
function applyLayout(changes:ReadonlyMap<string,Model['position']>){
 for(const node of doc.value?.nodes??[]){
  const position=changes.get(node.id)
  if(position)node.position=position
 }
 feedback(`已更新 ${changes.size} 个对象的位置`)
}
async function saveBookmark(camera:Scene['defaultCamera']){
 const result=await askPrompt('保存相机书签',[{key:'name',label:'书签名称',value:'巡检视角 ' + ((doc.value?.cameraBookmarks?.length??0)+1)}])
 const name=result?.name.trim()
 if(!name||!doc.value)return
 if((doc.value.cameraBookmarks?.length??0)>=8){error.value='最多保存 8 个相机书签';return}
 if(doc.value.cameraBookmarks?.some(bookmark=>bookmark.name===name)){error.value='书签名称不能重复';return}
 ;(doc.value.cameraBookmarks??=[]).push({id:uid(),name,...camera})
 feedback('已保存相机书签：'+name)
}
function deleteBookmark(id:string){
 if(!doc.value)return
 doc.value.cameraBookmarks=doc.value.cameraBookmarks?.filter(bookmark=>bookmark.id!==id)
 if(!doc.value.cameraBookmarks?.length)delete doc.value.cameraBookmarks
}
function moveBookmark(id:string,offset:-1|1){
 const bookmarks=doc.value?.cameraBookmarks
 const index=bookmarks?.findIndex(bookmark=>bookmark.id===id)??-1
 const target=index+offset
 if(!bookmarks||index<0||target<0||target>=bookmarks.length)return
 const [bookmark]=bookmarks.splice(index,1)
 bookmarks.splice(target,0,bookmark)
 feedback('已调整汇报顺序：'+bookmark.name)
}
function updateBookmark(id:string,value:{description?:string;dwellSeconds?:number}){
 const bookmark=doc.value?.cameraBookmarks?.find(item=>item.id===id)
 if(!bookmark)return
 if('description' in value){
  if(value.description)bookmark.description=value.description
  else delete bookmark.description
 }
 if(value.dwellSeconds!==undefined)bookmark.dwellSeconds=value.dwellSeconds
 feedback('已更新汇报讲解配置：'+bookmark.name)
}
const locked=computed(()=>!!current.value&&[current.value,...parents(current.value)].some(n=>n.locked))
const hidden=computed(()=>!!current.value&&[current.value,...parents(current.value)].some(n=>n.hidden))
function commitTransform(value:Partial<Model>){
 const node=current.value
 if(!node||locked.value||hidden.value)return
 if(node.kind==='group'&&value.scale){
  const scale=value.scale.find((v,i)=>v!==node.scale[i])??node.scale[0]
  value.scale=[scale,scale,scale]
 }
 Object.assign(node,value)
}
function parents(n:Model){return ancestors(n,doc.value!.nodes)}
function moveTo(n:Model,id:string|null){
 if(n.locked||parents(n).some(p=>p.locked))return
 try{Object.assign(n,reparent(n,id,doc.value!.nodes))}catch(e){error.value=(e as Error).message}
}
function drop(id:string|null){
 const n=doc.value?.nodes.find(n=>n.id===dragged.value)
 if(n && n.kind!=='hotspot')moveTo(n,id)
 dragged.value=''
}
function newNode(kind:'group'|'hotspot',name:string,parentId:string|null,position:Model['position']){
 const node:Model={id:uid(),kind,name,parentId,position,rotationRadiansXYZ:[0,0,0],scale:[1,1,1],assetVersionId:null,bindingId:null}
 doc.value!.nodes.push(node)
 selected.value=node.id
 return node
}
function group(){
 const n=current.value
 const g=newNode('group','新分组',n?.kind==='group'?n.id:n?.parentId??null,[0,0,0])
 if(n&&n.kind!=='group'&&n.kind!=='hotspot')moveTo(n,g.id)
}
function pin(id:string,point:Model['position']){
 if(!placing.value)return
 newNode('hotspot','新热点',id,point).inherit=true
 placing.value=false
}
async function remove(){
 if (!doc.value || !current.value || locked.value)return
 const title=current.value.kind==='group'?'取消分组并保留对象位置？':'移除实例及相关热点？'
 if(!await askConfirm(title,'确认移除',true))return
 const item=current.value
 const nodes=doc.value.nodes
 const ids=new Set([item.id])
 if(item.kind==='group'){
 const children=nodes.filter(n=>n.parentId===item.id).map(n=>reparent(n,item.parentId??null,nodes))
 for(const child of children)Object.assign(nodes.find(n=>n.id===child.id)!,child)
 }else{
 for(const n of nodes)if(n.parentId===item.id)ids.add(n.id)
 }
 doc.value.nodes=nodes.filter(n=>!ids.has(n.id))
 const references=new Set(doc.value.nodes.map(n=>n.bindingId))
 doc.value.bindings=doc.value.bindings.filter(b=>references.has(b.id))
 selected.value=doc.value.nodes[0]?.id??''
}
function bind() {
  const id = uid()
  const testDefaults=!!defaultSource.value&&source.value===defaultSource.value
  const config: Binding = {
    id,
    sourceVersion: source.value,
    deviceInstanceId: uid(),
    externalDeviceId: testDefaults?'A':'',
    itemsPath: source.value?'/items':'',
    deviceIdPath: source.value?'/id':'',
    sourceTimestampPath: source.value?'/time':'',
    fieldPath: testDefaults?'/metrics/temperature':'',
    title: current.value!.name,
    label: testDefaults?'温度':'读数',
    valueType: 'number',
    unit: testDefaults?'°C':'',
    precision:testDefaults?1:undefined,
    threshold: testDefaults?35:100,
    maxAgeSeconds: 300,
  }
  doc.value!.bindings.push(config)
  current.value!.bindingId = id
}
function change(key: keyof typeof groups, i: number, e: Event) {
  const input = e.target as HTMLInputElement
  const v = input.valueAsNumber
  if (!Number.isFinite(v) || Math.abs(v) > 10000 || (key === 'scale' && v < 0.001)) {
    error.value = '请输入有限数值，缩放至少 0.001，绝对值不超过 10000'
    input.value = String(display(current.value!, key, i))
    return
  }
  error.value = ''
  if(key==='scale'&&current.value?.kind==='group'){current.value.scale=[v,v,v];return}
  current.value![key][i] = key === 'rotationRadiansXYZ' ? (v * Math.PI) / 180 : v
}
function display(n: Model, key: keyof typeof groups, i: number) {
  return +(n[key][i] * (key === 'rotationRadiansXYZ' ? 180 / Math.PI : 1)).toFixed(5)
}
async function save(){
 clearTimeout(autosave)
 const scene=doc.value!
 const sceneId=scene.sceneId,generation=sceneGeneration,edited=editGeneration
 const active=()=>!disposed&&doc.value?.sceneId===sceneId&&generation===sceneGeneration
 savingScenes.add(sceneId)
 autoState.value='保存中…'
 try{
 const stored=await api<Scene>('manage/draft','PUT',scene,{'If-Match':'"'+scene.revision+'"'})
 if(!active())return
 const current=doc.value!
 current.revision=stored.revision
 saved.value=JSON.stringify(stored)
 retryDelay=1500
 autoState.value=''
 if(dirty.value){
  await saveDraft(JSON.parse(JSON.stringify(current))).catch(()=>{})
  if(!active())return
  scheduleSave()
 }else{
  const clearing=editGeneration
  await clearDraft(sceneId).catch(()=>{})
  if(!active()||clearing!==editGeneration||dirty.value)return
  recovery.value=undefined
 }
 }catch(e){
 if(!active())return
 if(edited!==editGeneration){autoState.value='';return}
 const conflict=(e as {status?:number}).status===409
 autoState.value=conflict?'版本冲突':navigator.onLine?'保存失败':'离线草稿'
 if(!conflict){
  scheduleSave(retryDelay)
  retryDelay=Math.min(30000,retryDelay*2)
 }
 throw e
 }finally{savingScenes.delete(sceneId)}
}
function saveIfNeeded(){return dirty.value?save():Promise.resolve()}
function scheduleSave(delay=1500){
 clearTimeout(autosave)
 if(disposed||!doc.value||autoState.value==='版本冲突'||!dirty.value)return
 const generation=sceneGeneration,sceneId=doc.value.sceneId
 autosave=window.setTimeout(()=>{
  if(disposed||generation!==sceneGeneration||doc.value?.sceneId!==sceneId)return
  if(busy.value){scheduleSave(delay||1500);return}
  if(doc.value&&dirty.value)void action(save)
 },delay)
}
function online(){
 retryDelay=1500
 if(dirty.value&&autoState.value!=='版本冲突')scheduleSave(0)
}

function openPublish() {
  checkNow.value = Date.now()
  publishDialog.value?.showModal()
}
async function publish(confirmed = false) {
  checkNow.value = Date.now()
  if (!validExpiry.value || unconfigured.value || (!confirmed && diagnosticIssues.value)) {
    openPublish()
    return
  }
  if (dirty.value) await save()
  if (dirty.value) throw Error('场景已变化，请再次保存')
  const r = await api<{ id: string; token: string }>('manage/publish', 'POST', {
    revision: doc.value!.revision,scene:doc.value!.sceneId,days:releaseDays.value,
  })
  shareReleaseId.value=r.id
  copyMessage.value=''
  copyFailed.value=false
  link.value = location.origin + '/?view=' + r.id + '#' + r.token
  await load()
}
function assetProtection(asset: Asset) {
  const local = doc.value?.nodes.some(node => node.assetVersionId === asset.id)
  if (local && dirty.value) return '当前未保存草稿正在使用此版本，请先保存或移除对象。'
  if (local) return '当前场景正在使用此版本，不能删除。'
  if (asset.references) return '已有场景草稿、历史版本或发布记录引用此版本，不能删除。'
  return ''
}
async function confirmDelete(id: string) {
  const asset = assets.value.find(asset => asset.id === id)
  if (asset && assetProtection(asset)) return
  if (await askConfirm('删除未引用模型？','确认删除',true,'仅删除当前未引用版本，删除后无法恢复。若刚产生新引用，服务端会拒绝删除。'))
    await action(async () => {
      try {
        await api('manage/assets/' + id, 'DELETE')
        await load()
      } catch (error) {
        if ((error as {status?:number}).status === 409) throw Error('删除未执行：模型已产生新引用，请刷新后检查。')
        throw error
      }
    })
}
function closeShare(){
 link.value=''
 shareReleaseId.value=''
 copyMessage.value=''
 copyFailed.value=false
}
async function copyLink(){
 if(!link.value)return
 try{
  if(!navigator.clipboard?.writeText)throw Error('clipboard unavailable')
  await navigator.clipboard.writeText(link.value)
  copyFailed.value=false
  copyMessage.value='已复制只读链接'
 }catch{
  copyFailed.value=true
  copyMessage.value='自动复制失败，已选中链接，请手动复制'
  shareInput.value?.focus()
  shareInput.value?.select()
 }
}
function formatExpiry(expires:number){
 return new Date(expires).toLocaleString('zh-CN',{hour12:false})
}
function releaseState(release:Workspace['releases'][number]){
 const state=getReleaseState(release,releaseNow.value)
 if(state==='revoked')return {key:state,label:'已撤销',hint:'链接已失效，历史版本仍保留。'}
 if(state==='expired')return {key:state,label:'已过期',hint:'已于 '+formatExpiry(release.expires)+' 失效，需要重新发布。'}
 if(state==='unknown')return {key:state,label:'状态未知',hint:'有效期数据缺失或无效，请刷新后重试。'}
 return {key:state,label:'有效',hint:'有效期至 '+formatExpiry(release.expires)+'。获得链接的人可以查看此只读版本。'}
}
function releaseVisibility(){
 if(!document.hidden)releaseClock.refresh()
}
async function revoke(id: string) {
  if (!await askConfirm('撤销此发布？','确认撤销',true,'已打开的连接也会断开。')) return
  await api('manage/releases/' + id, 'DELETE')
  if (link.value.includes(id)) closeShare()
  await load()
}
async function testBinding() {
  result.value = undefined
  retestNeeded.value = false
  const before = JSON.stringify(binding.value)
  const reading = await api<Reading>('manage/test', 'POST', binding.value)
  if (JSON.stringify(binding.value) !== before) return
  checks.value[binding.value!.id] = { signature: before, quality: reading.quality, at: Date.now() }
  checkNow.value = Date.now()
  result.value = reading
  await nextTick()
  inspector.value?.querySelector('output')?.scrollIntoView({block: 'nearest'})
}
const history = ref<string[]>([]),
  future = ref<string[]>([])
const tip = ref('')
let last = '',
  tipTimer = 0
function feedback(text: string) {
  tip.value = text
  clearTimeout(tipTimer)
  tipTimer = window.setTimeout(() => (tip.value = ''), 1800)
}
const content = computed(() => (doc.value ? JSON.stringify({ ...doc.value, revision: 0 }) : ''))
watch(content, (value) => {
  editGeneration++
  if (last && value !== last) {
    history.value.push(last)
    if (history.value.length > 100) history.value.shift()
    future.value = []
  }
  last = value
  const scene=doc.value
  if(scene&&(dirty.value||savingScenes.has(scene.sceneId))){
   void saveDraft(JSON.parse(JSON.stringify(scene))).catch(()=>{if(!autoState.value)autoState.value='本地备份不可用'})
   if(dirty.value)scheduleSave()
   return
  }
  if(scene&&!dirty.value&&!draftLoading&&!recovery.value)void clearDraft(scene.sceneId).catch(()=>{})
})
function undo(redo = false) {
  if (!doc.value || preview.value) return
  const item = (redo ? future : history).value.pop()
  if (!item) return
  ;(redo ? history : future).value.push(content.value)
  last = item
  doc.value = { ...JSON.parse(item), revision: doc.value.revision }
  if (!current.value) selected.value = doc.value!.nodes[0]?.id ?? ''
  feedback(redo ? '已重做' : '已撤销')
}
const arrayDialog = ref<HTMLDialogElement>()
const arrayRows = ref(2), arrayColumns = ref(3), arraySpacingX = ref(2), arraySpacingZ = ref(2)
const arrayError = ref(''), arraySourceName = ref('')
let arraySceneId = '', arraySourceId = '', arraySourceSignature = ''
const arrayEligible = computed(() => !!current.value && canArrayOn(current.value, doc.value?.nodes ?? []))
const arrayTotal = computed(() => Number.isInteger(arrayRows.value) && Number.isInteger(arrayColumns.value) && arrayRows.value > 0 && arrayColumns.value > 0
  ? arrayRows.value * arrayColumns.value : 0)
const arrayAdded = computed(() => Math.max(0, arrayTotal.value - 1))
const arrayPreview = computed(() => {
  const columns = Number.isInteger(arrayColumns.value) && arrayColumns.value > 0 ? arrayColumns.value : 1
  return Array.from({ length: Math.min(arrayTotal.value, 100) }, (_, index) => ({
    row: Math.floor(index / columns) + 1,
    column: index % columns + 1,
    original: index === 0,
  }))
})
function openArrayPlacement() {
  const source = current.value
  if (!doc.value || preview.value || !source || !canArrayOn(source, doc.value.nodes)) return
  arraySceneId = doc.value.sceneId
  arraySourceId = source.id
  arraySourceSignature = JSON.stringify(source)
  arraySourceName.value = source.name
  arrayRows.value = 2
  arrayColumns.value = 3
  arraySpacingX.value = 2
  arraySpacingZ.value = 2
  arrayError.value = ''
  arrayDialog.value?.showModal()
}
async function applyArrayPlacement() {
  const scene = doc.value
  const source = scene?.nodes.find(node => node.id === arraySourceId)
  if (!scene || preview.value || !source || scene.sceneId !== arraySceneId || JSON.stringify(source) !== arraySourceSignature) {
    arrayDialog.value?.close()
    feedback('源对象或场景已变化，请重新选择')
    return
  }
  try {
    const currentTriangles = scene.nodes.reduce((total, node) => total + (assets.value.find(asset => asset.id === node.assetVersionId)?.triangles ?? 0), 0)
    const sourceTriangles = assets.value.find(asset => asset.id === source.assetVersionId)?.triangles
    const next = planArrayPlacement(scene, source.id, {
      rows: arrayRows.value, columns: arrayColumns.value,
      spacingX: arraySpacingX.value, spacingZ: arraySpacingZ.value,
      currentTriangles, sourceTriangles,
    }, uid)
    const firstNewId = next.nodes[scene.nodes.length]?.id
    const added = next.nodes.length - scene.nodes.length
    doc.value = next
    arrayDialog.value?.close()
    if (firstNewId) pickNode(firstNewId)
    await nextTick()
    tab.value = '属性'
    feedback(`已生成 ${added} 个独立对象 · 可一次撤销`)
  } catch (error) {
    arrayError.value = (error as Error).message
  }
}
function duplicate() {
  if (!current.value || locked.value) return
  const n=current.value
  const set=[n,...doc.value!.nodes.filter(child=>parents(child).includes(n))]
  const ids=new Map(set.map(item=>[item.id,uid()]))
  for(const item of set){
   const copy:Model=JSON.parse(JSON.stringify(item))
   copy.id=ids.get(item.id)!
   copy.bindingId=null
   copy.inherit=false
   if(copy.parentId&&ids.has(copy.parentId))copy.parentId=ids.get(copy.parentId)!
   if(item===n){copy.name=(copy.name+' 副本').slice(0,80);copy.position[0]+=1}
   doc.value!.nodes.push(copy)
  }
  selected.value=ids.get(n.id)!
}
function keys(e: KeyboardEvent) {
  if (composing.value) return
  if (!doc.value || document.querySelector('dialog[open]') || e.defaultPrevented || e.isComposing) return
  const target=e.target
  const editing=target instanceof HTMLInputElement||target instanceof HTMLSelectElement||target instanceof HTMLTextAreaElement||(target instanceof HTMLElement&&target.isContentEditable)
  if (e.key === 'Escape') {
    if(document.fullscreenElement||document.querySelector('.dcim-shell.is-immersive'))return
    if(preview.value&&editing)return
    placing.value=false
    if(preview.value)void action(togglePreview)
    mode.value = 'select'
    return
  }
  if (preview.value) return
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault()
    action(save)
    return
  }
  if (editing) return
  if (e.ctrlKey || e.metaKey) {
    if (['d', 'z', 'y'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'd') duplicate()
      else undo(e.key === 'y' || e.shiftKey)
    }
    return
  }
  if (e.key === 'Delete') remove()
  if (e.key === 'f') canvas.value?.focus()
  const hotkey = ({ w: 'translate', e: 'rotate', r: 'scale' } as const)[e.key as 'w' | 'e' | 'r']
  if (hotkey) mode.value = hotkey
}
function leave(e: BeforeUnloadEvent) {
  if (doc.value && dirty.value) e.preventDefault()
}
window.addEventListener('keydown', keys)
window.addEventListener('beforeunload', leave)
window.addEventListener('online', online)
document.addEventListener('visibilitychange', releaseVisibility)
onBeforeUnmount(() => {
 disposed=true
 releaseClock.dispose()
 clearInterval(checkTimer)
 sceneGeneration++
 clearTimeout(autosave)
 clearTimeout(tipTimer)
  window.removeEventListener('keydown', keys)
  window.removeEventListener('beforeunload', leave)
  window.removeEventListener('online', online)
  document.removeEventListener('visibilitychange', releaseVisibility)
})
</script>
<template>
  <div v-if="!doc" class="welcome">
    <form @submit.prevent="action(login)" v-if="!checking">
      <small>SCENE STUDIO</small>
      <h1>空间工坊</h1>
      <p>搭建三维场景，发布只读监测视图</p>
      <label
        >工作区密钥<input
          type="password"
          autocomplete="current-password"
          v-model="password"
          required
      /></label>
      <button class="primary" :disabled="busy">进入工作区</button>
      <p role="alert" v-if="error">{{ error }}</p>
      <a href="/legacy-room/">打开原机房验证台 · 模拟数据 ↗</a>
    </form>
    <p v-else>正在检查工作区…</p>
  </div>
  <WorkEditor v-else-if="composing" :scene="doc" :selected="selected" :owner="isOwner" :actor="actor" :initial-work="initialWork"
    :multipage="multipage" :multiscene="multiscene" :available-scenes="scenes.filter(s=>!s.archived && !s.deleted)" @exit="backToScene" />
  <template v-else>
    <header>
      <strong><Boxes />空间工坊</strong><i />
      <button class="icon" title="收起或展开资源面板" @click="collapsed = !collapsed">
        <PanelLeft />
      </button>
      <button v-if="!preview" title="场景管理" aria-label="场景管理" class="project-switch" @click="projects?.showModal()">场景<ChevronDown/></button>
      <input class="title" aria-label="场景名" v-model="doc.name" :readonly="preview" maxlength="80" />
      <small role="status" class="save-state" :class="{trouble:['保存失败','版本冲突','离线草稿','本地备份不可用'].includes(autoState), pending:dirty}"
        ><Cloud />{{ autoState || (busy ? '处理中…' : dirty ? '尚未保存' : '已保存 · r' + doc.revision) }}</small
      >
      <span class="workspace-role" :title="actor">{{ isOwner ? 'OWNER' : 'EDITOR' }}</span>
      <span class="grow" />
      <button v-if="!preview" class="outline" :disabled="busy" @click="action(compose)"><LayoutGrid/>作品编排</button>
      <button v-if="!preview" class="icon" aria-label="作品门户" title="作品门户" :disabled="busy" @click="action(openPortal)"><ChevronDown/></button>
      <template v-if="!preview"
        ><button title="撤销 Ctrl Z" :disabled="!history.length" @click="undo()"><Undo2 /></button
        ><button title="重做 Ctrl Y" :disabled="!future.length" @click="undo(true)"><Redo2 /></button
        ><i /> <button @click="action(save)" :disabled="busy"><Save />保存</button></template
      >
      <button class="outline" :disabled="busy" @click="action(togglePreview)">
        <Play />{{ preview ? '退出预览' : '预览' }}
      </button>
      <button v-if="!preview&&!guideVisible" class="outline" title="项目交付指引" @click="toggleGuide(true)"><CircleCheck/>项目交付指引</button>
      <button v-if="!preview&&isOwner" class="icon" title="审计日志" aria-label="审计日志" @click="action(openAudit)"><ScrollText /></button>
      <button v-if="!preview&&isOwner" class="icon" title="发布设置" aria-label="发布设置" @click="openPublish()"><Settings2 /></button>
      <button v-if="!preview&&isOwner" class="primary" @click="action(publish)" :disabled="busy || !doc.nodes.length">
        <Upload />发布只读版
      </button>
    </header>
    <ConfirmDialog ref="confirmDialog" />
    <PromptDialog ref="promptDialog" />
    <dialog ref="reuseDialog" class="app-dialog binding-reuse-dialog" aria-labelledby="binding-reuse-title" @close="resetReuseBinding">
      <h2 id="binding-reuse-title">批量复用数据绑定配置</h2>
      <form v-if="binding" aria-labelledby="binding-reuse-title" @submit.prevent="applyBindingReuse" @input="reuseError = ''; reuseImportPreview = undefined">
        <dl class="publish-check">
          <dt>数据源</dt><dd>{{ reuseSourceLabel }}</dd>
          <dt>主指标</dt><dd>{{ binding.label }} {{ binding.unit }} · {{ binding.fieldPath }}</dd>
          <template v-for="(field, index) in binding.fields" :key="index">
            <dt>附加字段</dt><dd>{{ field.label }} {{ field.unit }} · {{ field.fieldPath || '根值' }}</dd>
          </template>
          <dt v-if="binding.itemsPath">集合路径</dt><dd v-if="binding.itemsPath">{{ binding.itemsPath }}</dd>
          <dt v-if="binding.deviceIdPath">设备 ID 路径</dt><dd v-if="binding.deviceIdPath">{{ binding.deviceIdPath }}</dd>
          <dt v-if="binding.sourceTimestampPath">时间路径</dt><dd v-if="binding.sourceTimestampPath">{{ binding.sourceTimestampPath }}</dd>
        </dl>
        <details class="reuse-import">
          <summary>从表格快捷填充（可选）</summary>
          <p>从 Excel 或 WPS 复制制表符分隔的两列：目标对象全路径或唯一名称、外部设备 ID。允许标题行和空行；同名对象必须填写完整路径，不会自动猜测或覆盖。</p>
          <pre>目标对象	外部设备ID
北排 / 机柜 A01	A01</pre>
          <label for="binding-reuse-clipboard">粘贴两列数据</label>
          <textarea id="binding-reuse-clipboard" name="bindingReuseClipboard" v-model="reuseClipboard" rows="4" autocomplete="off" spellcheck="false" placeholder="目标对象全路径或唯一名称⇥外部设备ID"></textarea>
          <button type="button" class="outline" @click="previewBindingReuseImport">校验并填入表单</button>
          <div v-if="reuseImportPreview" class="reuse-import-preview">
            <p v-if="reuseImportPreview.valid" role="status">校验通过，已填入 {{ reuseImportPreview.entries.length }} 个目标。请核对下方表单后再应用。</p>
            <template v-else>
              <p role="alert">{{ reuseImportPreview.rows.length ? `有 ${reuseImportPreview.rows.filter(row => row.status !== 'matched').length} 行未通过，未修改原表单。` : '未能读取表格数据。' }}</p>
              <p v-if="reuseImportPreview.error" role="alert">{{ reuseImportPreview.error }}</p>
            </template>
            <ul v-if="reuseImportPreview.rows.length">
              <li v-for="row in reuseImportPreview.rows" :key="row.line" :data-status="row.status">
                <span>第 {{ row.line }} 行</span><span>{{ row.target }}</span><code>{{ row.identity }}</code>
                <strong>{{ reuseImportStatusLabels[row.status] }}</strong><small>{{ row.message }}</small>
              </li>
            </ul>
          </div>
        </details>
        <div class="reuse-selection-tools">
          <button type="button" @click="reuseTargetIds = reuseTargets.map(node => node.id)">全选可编辑对象</button>
          <button type="button" @click="reuseTargetIds = []">清空选择</button>
          <span role="status">已选 {{ reuseTargetIds.length }} / {{ reuseTargets.length }} 个目标</span>
        </div>
        <fieldset class="reuse-target-list">
          <legend>目标对象与独立外部设备 ID</legend>
          <div v-for="node in reuseTargets" :key="node.id" class="reuse-target-row">
            <div class="reuse-target-choice">
              <input type="checkbox" :id="'reuse-target-' + node.id" name="targets" :value="node.id" v-model="reuseTargetIds" />
              <label :for="'reuse-target-' + node.id">{{ reuseTargetPath(node, doc!.nodes) }}</label>
            </div>
            <template v-if="reuseTargetIds.includes(node.id)">
              <label :for="'reuse-identity-' + node.id">外部设备 ID（必填）</label>
              <input type="text" :id="'reuse-identity-' + node.id" :name="'externalDeviceId[' + node.id + ']'" v-model.trim="reuseIdentities[node.id]" required maxlength="80" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="next" :aria-invalid="reuseError ? 'true' : undefined" :aria-describedby="reuseError ? 'binding-reuse-error' : undefined" />
            </template>
          </div>
        </fieldset>
        <p v-if="reuseError" id="binding-reuse-error" class="mapping-hint" role="alert">{{ reuseError }}</p>
        <p class="mapping-hint">复用映射、字段类型、有效期与状态规则；沿用已批准数据源，不复制凭证、设备身份、说明、链接或验证结果。应用后所有新绑定均为待测试，可在编辑器一次撤销。</p>
        <div class="dialog-actions">
          <button type="button" @click="reuseDialog?.close()">取消</button>
          <button type="submit" class="primary">应用 {{ reuseTargetIds.length }} 个绑定到草稿</button>
        </div>
      </form>
    </dialog>
    <dialog ref="arrayDialog" class="app-dialog array-placement-dialog" aria-labelledby="array-placement-title" @close="arrayError = ''">
      <h2 id="array-placement-title">机柜 / 设备阵列摆放</h2>
      <form aria-labelledby="array-placement-title" @submit.prevent="applyArrayPlacement" @input="arrayError = ''">
        <p>源对象：<strong>{{ arraySourceName }}</strong>，保留为 R01C01。新对象与源对象处于同一父空间。</p>
        <fieldset class="array-settings">
          <legend>行列与间距</legend>
          <div class="array-form-grid">
            <label for="array-rows">总行数（含原对象）</label>
            <input id="array-rows" name="rows" type="number" v-model.number="arrayRows" min="1" max="100" step="1" required />
            <label for="array-columns">总列数（含原对象）</label>
            <input id="array-columns" name="columns" type="number" v-model.number="arrayColumns" min="1" max="100" step="1" required />
            <label for="array-spacing-x">X 间距（米）</label>
            <input id="array-spacing-x" name="spacingX" type="number" v-model.number="arraySpacingX" min="0.1" max="1000" step="0.1" required />
            <label for="array-spacing-z">Z 间距（米）</label>
            <input id="array-spacing-z" name="spacingZ" type="number" v-model.number="arraySpacingZ" min="0.1" max="1000" step="0.1" required />
          </div>
        </fieldset>
        <p class="mapping-hint">列沿 +X、行沿 +Z。间距按同一父空间内的对象锚点距离计算，不是模型边缘净间隙。</p>
        <p class="array-summary">共 {{ arrayTotal }} 个位置，保留原对象并新增 {{ arrayAdded }} 个独立对象。</p>
        <ol class="array-preview" aria-label="阵列位置预览" :style="{ gridTemplateColumns: `repeat(${Math.max(1, arrayColumns || 1)}, minmax(28px, 1fr))` }">
          <li v-for="cell in arrayPreview" :key="cell.row + '-' + cell.column" :class="{ 'is-original': cell.original }">R{{ cell.row }}C{{ cell.column }}<small>{{ cell.original ? '原对象' : '新对象' }}</small></li>
        </ol>
        <p v-if="arrayError" class="mapping-hint" role="alert">{{ arrayError }}</p>
        <p class="mapping-hint">保留原模型资产、材质、旋转、缩放和父级；新对象全部未绑定，不复制设备身份或测试结果。生成后可使用“批量复用数据绑定”，整次阵列可一次撤销。</p>
        <div class="dialog-actions">
          <button type="button" @click="arrayDialog?.close()">取消</button>
          <button type="submit" class="primary">生成阵列（新增 {{ arrayAdded }} 个）</button>
        </div>
      </form>
    </dialog>
    <AssetDiff ref="assetDiff" @migrate="applyMigration" />
    <dialog ref="portal" class="app-dialog" aria-label="作品门户">
      <h2>作品门户</h2>
      <button v-for="work in portalWorks" :key="work.id" class="outline"
        @click="action(()=>openWork(work.id,work.sceneRef))">
        {{ scenes.find(s=>s.id===work.sceneRef)?.name }} · {{ work.page }} · {{ work.id.slice(0,8) }} · r{{ work.revision }}
      </button>
      <div class="dialog-actions">
        <button @click="portal?.close()">取消</button>
        <button class="primary" @click="action(()=>openWork('',doc!.sceneId))">在当前场景新建作品</button>
      </div>
    </dialog>
    <dialog ref="projects" class="app-dialog project-dialog" aria-labelledby="projects-title"><h2 id="projects-title">场景管理</h2>
      <div class="row"><button @click="action(()=>newScene())"><Plus/>新场景</button><button @click="action(()=>newScene(doc!.sceneId))"><Copy/>复制当前</button></div>
      <div v-for="s in scenes" :key="s.id" class="row">
        <button :disabled="s.archived||s.deleted" :aria-current="s.id===doc.sceneId?'page':undefined" @click="action(()=>switchScene(s.id))">{{s.name}}</button>
        <span v-if="s.id===doc.sceneId" class="badge">当前</span>
        <span v-if="s.deleted">已删除</span><span v-else-if="s.archived">已归档</span><span class="grow"/>
        <button v-if="s.deleted" :disabled="busy" @click="action(()=>restoreDeletedScene(s.id))">恢复删除</button>
        <template v-else><button :disabled="busy" @click="action(()=>toggleArchive(s.id,!s.archived))">{{s.archived?'恢复':'归档'}}</button><button :disabled="busy" @click="action(()=>softDeleteScene(s.id))">软删除</button></template>
      </div>
      <div class="row"><button @click="action(()=>template('room'))">使用机房模板</button><button @click="action(()=>template('pump'))">使用泵站模板</button></div>
      <div class="row"><button :disabled="busy" @click="action(()=>template('room-space'))">使用机房空间样板</button><button :disabled="busy" @click="action(()=>template('pump-space'))">使用泵站空间样板</button></div>
      <h3>项目包</h3><a :href="'/api/manage/projects/'+doc.sceneId" download>导出已保存版本</a>
      <label>导入项目包<input aria-label="导入项目包" type="file" accept=".zip" @change="projectImport"/></label>
      <small>版本迁移仅注册 Scene v1，无旧版来源；更高版本请升级平台。</small>
      <button @click="projects?.close()">关闭</button>
    </dialog>
    <dialog ref="sourceDialog" @close="secret=''" class="app-dialog" aria-labelledby="source-title"><h2 id="source-title">数据源</h2>
      <label>名称<input maxlength="80" v-model.trim="sourceForm.label"/></label>
      <Choice label="协议" v-model="sourceForm.protocol" :options="[{value:'rest',label:'REST 轮询'},{value:'mqtt',label:'MQTT 只读订阅'},{value:'sse',label:'上游 SSE'},{value:'ws',label:'上游 WebSocket'}] as const"/>
      <label>已批准资源<input v-model.trim="sourceForm.endpoint" :placeholder="sourceForm.protocol==='mqtt'?'mqtt://127.0.0.1:1883/devices/{deviceId}/telemetry':'https://service.example/devices'"/></label>
      <template v-if="sourceForm.protocol==='rest'">
        <label>历史 REST 端点（可选）<input v-model.trim="sourceForm.historyEndpoint" placeholder="https://service.example/history"/></label>
        <small>仅接受部署白名单中的历史端点；留空表示无历史源。已有私密端点与凭据不会回填显示。</small>
      </template>
      <Choice label="模式" v-model="sourceForm.mode" :options="[{value:'collection',label:'集合'},{value:'device',label:'单设备 / MQTT 主题设备',disabled:!['rest','mqtt'].includes(sourceForm.protocol)}] as const"/>
      <small v-if="sourceForm.protocol==='mqtt'">主题中的 {deviceId} 段映射外部设备 ID；Broker 只读用户名由部署白名单指定。</small>
      <label v-if="sourceForm.protocol==='rest'">轮询间隔（毫秒）<input type="number" min="2000" max="60000" step="100" v-model.number="sourceForm.period"/></label>
      <p v-else>服务端单连接只读接收 · 每设备最多 5 次/秒合并 · 浏览器统一使用发布 SSE。</p>
      <label class="row"><input type="checkbox" v-model="sourceForm.required"/>需要上游凭据</label>
      <button :disabled="busy" @click="action(addSource)">登记来源</button>
      <Choice label="已登记来源" v-model="selectedSource" :options="[{value:'',label:'选择来源'},...sources.map(s=>({value:s.id,label:s.label+' · '+s.protocol.toUpperCase()+' · '+(s.hasSecret?'凭据已存':s.requires_secret?'待配置凭证':'无需凭据')}))]"/>
      <label>上游凭据<input type="password" autocomplete="off" v-model="secret"/></label>
      <button :disabled="busy||!selectedSource||!secret" @click="action(setSecret)">更新凭据</button>
      <p v-if="error" role="alert">{{error}}</p>
      <button @click="secret='';sourceDialog?.close()">关闭</button>
    </dialog>
    <dialog ref="publishDialog" class="app-dialog" aria-labelledby="publish-title">
      <h2 id="publish-title">发布配置</h2>
      <p>发布会固定当前场景、模型版本和公开展示字段。后续修改草稿不会影响已发布页面。</p>
      <dl class="publish-check"><dt>场景对象</dt><dd>{{doc.nodes.length}} 个</dd><dt>配置完整</dt><dd data-check="configured">{{configuredBindings.length}} 个</dd><dt>本次验证</dt><dd data-check="verified">{{verifiedBindings.length}} 个</dd><dt>未绑定对象</dt><dd data-check="static">{{staticObjects}} 个</dd><dt>草稿版本</dt><dd>{{dirty ? "将先保存更改" : "r" + doc.revision}}</dd><dt>访问范围</dt><dd>仅当前只读版本</dd></dl>
      <label>分享有效期（天）<input type="number" min="1" max="30" v-model.number="releaseDays" :aria-invalid="!validExpiry"/></label>
      <p v-if="!validExpiry" role="alert">请填写 1 至 30 的整数。</p>
      <p v-if="doc.bindings.length" class="publish-test">诊断仅为单次检查，不代表持续实时有效。</p>
      <p v-if="unconfigured" data-publish-issue="configuration" class="publish-test">{{unconfigured}} 个绑定配置不完整，请返回数据绑定完善来源、设备与路径。</p>
      <p v-else-if="diagnosticIssues" data-publish-issue="diagnostic" class="publish-test">{{diagnosticIssues}} 个绑定本次诊断失败或已过期，请重新测试；继续发布不代表实时数据正常。</p>
      <p v-else-if="untestedBindings" class="publish-test">{{untestedBindings}} 个完整配置尚未在本次会话验证，数量不代表实时有效。</p>
      <p v-if="staticObjects" class="publish-test">未绑定对象按静态模型展示，不要求绑定。</p>
      <p v-if="doc.bindings.some(b=>b.sourceVersion===defaultSource)" class="publish-test">当前包含本机测试来源，发布页会持续标记“测试环境 · 测试数据”。</p>
      <div class="dialog-actions"><button @click="publishDialog?.close()">取消</button><button class="primary" :disabled="busy||!doc.nodes.length||!validExpiry||unconfigured>0" @click="publishDialog?.close();action(()=>publish(true))"><Upload/>确认发布</button></div>
    </dialog>
    <dialog ref="auditDialog" class="app-dialog audit-dialog" aria-labelledby="audit-title">
      <h2 id="audit-title">审计日志</h2>
      <p>仅 Owner 可见最近 50 条。角色、目标与 IP 均以摘要或部署 ID 展示，不记录令牌、密钥或原始 IP。</p>
      <Choice label="日志范围" v-model="auditRelease" :options="[{value:'',label:'管理审计'},...releases.map(r=>({value:r.id,label:'发布 '+r.id.slice(0,8)+' · 访问日志'}))]"/>
      <div class="audit-table-wrapper" tabindex="0" role="region" aria-labelledby="audit-caption">
        <table>
          <caption id="audit-caption">最近 50 条审计事件</caption>
          <thead><tr><th scope="col">事件</th><th scope="col">结果</th><th scope="col">主体</th><th scope="col">时间</th><th scope="col">目标摘要</th><th scope="col">IP 摘要</th></tr></thead>
          <tbody>
            <tr v-for="entry in auditEntries" :key="entry.createdAt+entry.event+entry.targetDigest+entry.actor">
              <th scope="row">{{entry.event}}</th><td>{{entry.result}}</td><td>{{entry.actor}}</td><td>{{new Date(entry.createdAt).toLocaleString('zh-CN',{hour12:false})}}</td><td :title="entry.targetDigest">{{entry.targetDigest.slice(0,12)}}…</td><td :title="entry.ipDigest">{{entry.ipDigest?entry.ipDigest.slice(0,12)+'…':'—'}}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!auditEntries.length" class="empty">此范围暂无访问事件。</p>
      <div class="dialog-actions"><button @click="auditDialog?.close()">关闭</button></div>
    </dialog>
    <dialog ref="entryPicker" class="app-dialog" aria-labelledby="entry-title"><h2 id="entry-title">选择 glTF 入口</h2><Choice label="选择 glTF 入口" compact v-model="entry" :options="candidates.map(name=>({label:name,value:name}))"/>
      <button @click="pendingFile&&action(()=>uploadFile(pendingFile!,entry,pendingRoot))">确认导入</button><button @click="entryPicker?.close()">取消</button></dialog>
    <div v-if="sharedPages.length && !preview" class="notice" role="status">
      <span style="overflow:auto;max-height:52px">编辑共享场景将同步影响 {{ sharedPages.length }} 个页面草稿 · {{ sharedPages.join('、') }}</span>
    </div>
    <div v-if="recovery" class="notice">此浏览器保存了未提交草稿。<button @click="recover">恢复草稿</button><button @click="clearDraft(recovery!.sceneId);recovery=undefined">丢弃</button></div>
    <div v-if="autoState==='版本冲突'" class="notice conflict" role="alert">服务器已有新版本，自动保存已暂停。<button @click="action(async()=>{compare=(await api<Workspace>('manage/workspace?scene='+doc!.sceneId)).draft})">比较服务器版本</button><button @click="action(()=>newScene(doc!.sceneId))">保留为新副本</button></div>
    <div v-if="compare" class="notice">服务器 {{compare.name}} · r{{compare.revision}} · {{compare.nodes.map(n=>n.name).join('、')}}<button @click="selectDocument(compare);compare=undefined">使用服务器版本</button><button @click="compare=undefined">关闭</button></div>
    <div class="toast" v-if="tip" role="status"><CircleCheck /><span>{{ tip }}</span><button aria-label="关闭反馈" title="关闭反馈" @click="tip = ''"><X /></button></div>
    <div class="narrow">窄屏建议使用查看模式，精细编辑请切换至桌面。</div>
    <div class="notice" v-if="error" role="alert">
      {{ error }} <button @click="error = ''">关闭</button>
    </div>
    <div class="notice share" v-if="link">
      <span>分享链接仅此时显示 · 仅当前只读版本</span>
      <small v-if="shareRelease">有效期至 {{formatExpiry(shareRelease.expires)}}</small>
      <input
        ref="shareInput"
        readonly
        aria-label="分享链接"
        :value="link"
        @focus="($event.target as HTMLInputElement).select()"
      />
      <button @click="closeShare">关闭</button>
      <button class="primary" @click="copyLink">复制链接</button>
      <a :href="link" target="_blank" rel="noopener">打开看板 ↗</a>
      <p v-if="copyMessage" class="share-copy-status" :role="copyFailed?'alert':'status'">{{copyMessage}}</p>
    </div>
    <Viewer v-if="preview&&previewId" :key="previewId" :id="previewId" preview/>
    <main v-else :class="{collapsed}">
      <aside v-show="!collapsed && !preview" class="left">
        <section class="library-panel" aria-label="模型库">
        <h2>
          <Boxes />模型库<small>{{ assets.length }}</small
          ><span class="grow" />
          <label class="upload" title="上传 GLB 或自包含 glTF ZIP，最大 12 MiB"
            ><Plus />导入模型<input
              aria-label="导入模型"
              type="file"
              accept=".glb,.zip"
              :disabled="busy"
              @change="upload"
          /></label>
        </h2>
        <label v-if="assets.length>4 || assetQuery" class="search">
          <Search/><input type="search" aria-label="搜索资产" placeholder="按名称或标签搜索" v-model="assetQuery"
            @keydown.esc.stop="!$event.isComposing && (assetQuery = '')"/>
          <small v-if="assetQuery" role="status">{{ visibleAssets.length }} 个匹配</small>
        </label>
        <p v-if="assets.length && !visibleAssets.length" class="empty">换个名称或标签，或清空搜索。</p>
        <div class="library">
          <article v-for="a of visibleAssets" :key="a.id">
            <button class="tile" aria-label="加入场景" :title="'加入场景 · ' + a.name" @click="add(a)">
              <Thumbnail :id="a.id" /><small class="asset-version">v{{a.version??1}}</small><Plus />
            </button>
            <details>
              <summary :title="a.name">{{ a.name }}</summary>
              <p>
                {{ (a.bytes / 1024).toFixed(1) }} KiB · {{ a.triangles }} 面 ·
                {{a.meshes}} 网格<br/>{{a.size.map(v=>v.toFixed(2)).join(' × ')}} m<br/>
                {{a.materials}} 材质 · {{a.textures??0}} 纹理 · 最大 {{a.maxTexture??0}} px · {{a.animations??0}} 动画<br/>
                包围盒 {{a.bounds?.map(v=>v.toFixed(2)).join(' / ')||'旧版记录'}}<br/>
                {{a.references??0}} 个引用场景 · {{a.uploaded_at?new Date(a.uploaded_at).toLocaleDateString():'旧版记录'}} {{a.tags}}<br/>
                版本 v{{a.version??1}} · 资产根 {{(a.asset_root_id??a.id).slice(0,8)}}…
              </p>
              <small :title="a.original_hash??a.hash">SHA-256 {{(a.original_hash??a.hash).slice(0,12)}}…</small>
              <label class="upload">上传新版本 · {{a.name}}<input name="assetVersion" :aria-label="'上传新版本 · '+a.name" type="file" accept=".glb,.zip" :disabled="busy" @change="uploadVersion($event,a)"/></label>
              <button @click="confirmDelete(a.id)" :disabled="busy||!!assetProtection(a)" :aria-describedby="assetProtection(a)?'asset-protection-'+a.id:undefined"><Trash2 />删除</button>
              <button @click="action(()=>editAsset(a))">名称和标签</button>
              <a v-if="a.original_hash" :href="'/api/manage/assets/'+a.id+'/original'">原始 ZIP</a>
              <button v-if="assets.filter(version=>(version.asset_root_id??version.id)===(a.asset_root_id??a.id)).length>1" @click="openDiff(a)">版本差异</button>
              <small v-if="assetProtection(a)" class="asset-protection" :id="'asset-protection-'+a.id">{{assetProtection(a)}}</small>
            </details>
          </article>
        </div>
        <div v-if="!assets.length" class="empty empty-state"><Upload /><strong>模型库为空</strong><p>导入 GLB 或 glTF ZIP，单个文件最大 12 MiB。</p></div>
        </section>
        <section class="tree-panel" aria-label="场景树">
        <h2>
          <Layers />场景树 <small>{{ doc.nodes.length }}</small><span class="grow"/>
          <button title="新建分组" @click="group"><Folder/></button><button title="添加热点" :aria-pressed="placing" @click="placing=!placing"><MapPin/></button><button title="场景环境" @click="sceneSettings=!sceneSettings"><Settings2/></button>
        </h2>
        <label class="search">
          <Search /><input type="search" placeholder="搜索对象" aria-label="搜索对象" v-model="query"
            @keydown.esc.stop="!$event.isComposing && (query = '')" />
          <small v-if="query" role="status">{{ ordered.length }} 个匹配</small>
        </label>
        <div class="tree-list">
<div v-if="dragged" @dragover.prevent @drop.prevent="drop(null)" class="drop-target">移至场景根级</div>
<div v-for="n in ordered" :key="n.id" class="tree-row" :style="{paddingLeft:parents(n).length*9+'px'}"
 draggable="true" @dragstart="dragged=n.id;$event.dataTransfer?.setData('text/plain',n.id)" @dragend="dragged=''" @dragover="n.kind==='group'&&$event.preventDefault()" @drop.prevent="n.kind==='group'&&drop(n.id)">
 <button class="node" :aria-pressed="selection.includes(n.id)" @click="pickNode(n.id,$event.ctrlKey||$event.metaKey,$event.shiftKey)"><component :is="n.kind==='group'?Folder:n.kind==='hotspot'?MapPin:Box"/>{{n.name}}<Database v-if="n.bindingId" class="linked" aria-label="已关联设备"/></button>
 <button :title="n.hidden?'显示':'隐藏'" @click="n.hidden=!n.hidden"><component :is="n.hidden?EyeOff:Eye"/></button>
 <button :title="n.locked?'解锁':'锁定'" @click="n.locked=!n.locked"><component :is="n.locked?Lock:Unlock"/></button>
</div>
        <p class="empty" v-if="!doc.nodes.length">从模型库选择缩略图，加入第一个场景对象。</p>
        <p class="empty" v-else-if="query && !ordered.length">换个对象名称，或清空搜索。</p>
        </div>
        </section>
        <div class="left-footer">
        <a class="legacy" href="/legacy-room/" target="_blank" rel="noopener">原机房示例 ↗</a>
        <details><summary>场景版本</summary><button @click="action(snapshot)">保存命名版本</button>
          <div v-for="v in versions" :key="v.id" class="row">{{v.name}}<button @click="action(()=>restoreVersion(v.id))">恢复</button></div>
        </details>
        <details v-if="isOwner"><summary>发布设置</summary><p>有效期默认 1 天，可设为 1–30 天。发布快照与后续草稿隔离。</p><button @click="openPublish()">打开发布配置</button></details>
        <details v-if="isOwner&&releases.length">
          <summary>发布记录</summary>
          <div v-for="r of releases" :key="r.id" class="row release-record">
            <small>{{ r.id.slice(0, 8) }}</small>
            <span class="badge release-state" :data-state="releaseState(r).key">{{releaseState(r).label}}</span>
            <button v-if="releaseState(r).key==='valid'" @click="action(() => revoke(r.id))">撤销</button>
            <p>{{releaseState(r).hint}}</p>
          </div>
        </details>
        </div>
      </aside>
      <Canvas
        ref="canvas"
        :key="doc.sceneId"
        :nodes="doc.nodes" :locked="locked||hidden" :placing="placing" :environment="doc.environment" @surface="pin"
        :selected="selected"
        :selection="selection"
        :camera="doc.defaultCamera"
        :bookmarks="doc.cameraBookmarks"
        prefix="/api/manage/assets/"
        :mode="preview ? undefined : mode"
        @pick="pickNode"
        @move="commitTransform"
        @layout="applyLayout"
        @camera="Object.assign(doc.defaultCamera, $event)"
        @bookmark-save="saveBookmark"
        @bookmark-delete="deleteBookmark"
        @bookmark-move="moveBookmark"
        @bookmark-update="updateBookmark"
        @notice="feedback"
      >
        <template v-if="!preview"
          ><button
            v-for="(label, k) of tools"
            :title="label + ' · ' + toolShortcuts[k]"
            :aria-label="label"
            :key="k"
            @click="mode = k"
            :aria-pressed="mode === k"
          >
            <component :is="icons[k]" /><span v-if="mode===k" class="active-tool-label">{{label}}</span></button
        ></template>
      </Canvas>
      <aside ref="inspector" class="right" v-if="!preview">
        <section v-if="guideVisible" class="onboarding" :class="{compact:doc.nodes.length}" aria-labelledby="guide-title">
          <div class="guide-heading"><div><h2 id="guide-title">{{doc.nodes.length ? '交付进度' : '完成第一个项目'}}</h2></div><button class="icon" title="收起指引" aria-label="收起指引" @click="toggleGuide(false)"><X/></button></div>
          <nav aria-label="项目交付步骤">
            <ol class="guide-steps">
              <li :data-state="doc.nodes.length?'done':'current'"><span><CircleCheck v-if="doc.nodes.length"/><Box v-else/></span><div><strong>准备场景</strong><p>选择真实 GLB 模板，或导入自己的模型。</p></div></li>
              <li :data-state="guideReady?'done':doc.nodes.length?'current':'pending'"><span><Database/></span><div><strong>绑定真实数据</strong><p>选择对象，确认设备 ID、字段路径与阈值。</p></div></li>
              <li :data-state="guideReady?'current':'pending'"><span><Play/></span><div><strong>{{isOwner?'预览并发布':'预览并检查'}}</strong><p>{{isOwner?'检查大屏和异常状态，生成独立只读链接。':'检查大屏和异常状态，由 Owner 生成只读链接。'}}</p></div></li>
            </ol>
          </nav>
          <div v-if="!doc.nodes.length" class="template-actions">
            <strong>快速试用演示场景</strong>
            <p>内置真实模型；连接本机测试来源后，展示页持续标明“测试数据”。</p>
            <button class="outline" :disabled="busy" aria-label="从机房模板开始" @click="action(()=>template('room'))"><Box/>使用机房模板</button>
            <button class="outline" :disabled="busy" aria-label="从泵站模板开始" @click="action(()=>template('pump'))"><Box/>使用泵站模板</button>
            <button class="outline" :disabled="busy" @click="action(()=>template('room-space'))"><Box/>使用机房空间样板</button>
            <button class="outline" :disabled="busy" @click="action(()=>template('pump-space'))"><Box/>使用泵站空间样板</button>
            <strong>从自己的模型开始</strong>
            <button class="primary guide-own-model" aria-label="选择自己的 GLB / ZIP 模型" :disabled="busy" @click="ownModelInput?.click()"><Upload/>选择 GLB / ZIP</button>
            <input ref="ownModelInput" hidden aria-label="导入自己的模型" type="file" accept=".glb,.zip" :disabled="busy" @change="upload($event,true)"/>
            <small>上传后自动放入场景并选中，可立即命名、绑定或预览。</small>
          </div>
          <button v-else-if="!guideReady || doc.nodes.some(n=>n.kind!=='group'&&!n.bindingId)" class="outline guide-action" @click="configureFirst"><Database/>{{bindingNext}}</button>
          <div v-else class="guide-complete"><button class="outline" @click="action(togglePreview)"><Play/>预览大屏</button><button v-if="isOwner" class="primary" @click="openPublish()"><Upload/>发布配置</button></div>
          <details class="guide-help"><summary>操作提示与快捷键</summary><p>W / E / R 切换工具，F 聚焦，Ctrl / ⌘ + S 保存。所有字段修改后会自动保存。</p></details>
        </section>
        <template v-if="sceneSettings"><h2>场景环境</h2><template v-if="doc.environment">
<label>背景色<input type="color" v-model="doc.environment.background"/></label>
<label>显示网格与展示底景 <input type="checkbox" v-model="doc.environment.grid"/></label>
<label>主光强度 · {{doc.environment.light.toFixed(1)}}<input type="range" min="0" max="5" step="0.1" v-model.number="doc.environment.light"/></label>
</template><button v-else @click="doc.environment={grid:true,background:'#e9edf3',light:2.1}">编辑环境</button></template>
        <template v-else-if="current">
          <h2>
            <Box />{{ current.name }}<span class="grow" /><button v-if="current.kind !== 'group' && current.kind !== 'hotspot'" aria-label="阵列摆放" title="按行列批量摆放独立对象" :disabled="!arrayEligible" @click="openArrayPlacement"><LayoutGrid /></button><button aria-label="复制" :title="locked ? '对象已锁定，请先解锁' : '复制 · Ctrl / ⌘ + D'" :disabled="locked" @click="duplicate">
              <Copy /></button
            ><button aria-label="移除实例" :title="locked ? '对象已锁定，请先解锁' : '移除实例 · Delete'" :disabled="locked" @click="remove"><Trash2 /></button>
          </h2>
          <div class="inspector-tabs">
          <div class="tabs">
            <button
              v-for="t in ['属性', '数据绑定', '详情']"
              :key="t"
              :aria-pressed="tab === t"
              @click="tab = t"
            >
              {{ t }}
            </button>
          </div>
          <div v-if="tab === '数据绑定'" class="mapping-identity">
            <strong :title="current.name">{{ current.name }}</strong>
            <span :title="binding?.externalDeviceId">{{ binding?.externalDeviceId ? '设备 ID · ' + binding.externalDeviceId : '未填写设备 ID' }}</span>
          </div>
          </div>
          <template v-if="tab === '属性'">
            <label>实例名称<input v-model="current.name" maxlength="80" :disabled="locked"/></label>
<Choice v-if="current.kind==='hotspot'" label="热点图标" v-model="current.icon" :options="[{value:'dot',label:'圆点'},{value:'diamond',label:'菱形'}] as const"/>
<Choice v-if="current.kind!=='hotspot' && doc.nodes.some(n=>n.kind==='group')" label="所属分组" :model-value="current.parentId??''" :disabled="locked" @update:model-value="moveTo(current,$event||null)" :options="[{value:'',label:'场景根级'},...doc.nodes.filter(n=>n.kind==='group'&&n!==current&&!parents(n).includes(current!)).map(n=>({value:n.id,label:n.name}))]"/>
            <h3 class="section"><SlidersHorizontal />变换</h3>
            <section v-for="(label, k) in groups" :key="k">
              <h3>{{ label }}</h3>
              <div class="row">
                <label v-for="(axis, i) of axes" :key="i"
                  >{{ axis }}
                  <input
                    type="number"
                    step="any"
                    :aria-label="label + axis" :disabled="locked||(current.kind==='group'&&k==='scale'&&i>0)"
                    :value="display(current, k, i)"
                    @change="change(k, i, $event)"
                /></label>
              </div>
            </section>
            <h3 class="section"><Database />设备关联</h3>
            <button class="outline bind-link" @click="tab = '数据绑定'"><Database/>
              {{ binding?.externalDeviceId || '绑定设备' }}
            </button>
          </template>
          <template v-else>
            <label v-if="current.kind==='hotspot'">继承模型设备 <input type="checkbox" v-model="current.inherit"/></label>
              <h3>{{ tab === '详情' ? '详情卡片' : bindingProtocol === 'rest' ? 'REST 数据绑定' : '实时数据绑定' }}</h3>
            <button v-if="isOwner" class="outline" @click="sourceDialog?.showModal()"><Settings2/>管理数据源</button>
            <Choice v-if="presets.length" label="复用设备档案" :model-value="-1" @update:model-value="reuse" :options="[{value:-1,label:'选择档案'},...presets.map((p,i)=>({label:p.name,value:i}))]"/>
            <button v-if="tab === '数据绑定' && reuseReady" class="outline" :disabled="!reuseTargets.length"
              :title="reuseTargets.length ? undefined : '当前场景没有可编辑的未绑定对象'" @click="openReuseBinding"><Copy />批量复用数据绑定</button>
            <template v-if="devices.length"><Choice label="从设备目录绑定" :model-value="binding?.deviceInstanceId??''" @update:model-value="reuseDevice" :options="[{value:'',label:'选择设备实例'},...devices.map(d=>({value:d.id,label:d.displayAlias}))]"/></template>
            <p v-if="!source&&!binding" class="mapping-hint">{{ isOwner ? '先在「管理数据源」中登记已批准的来源。' : '请联系 Owner 登记数据源。' }}</p>
            <button v-else-if="!binding" class="primary" @click="bind"><Database/>绑定设备</button>
            <p v-if="source && !binding" class="mapping-hint">绑定后，点击「测试映射」核对读数和状态。</p>
            <template v-else-if="binding">
              <section v-if="tab === '数据绑定'" class="binding-step">
                <h3><span class="step-number" aria-hidden="true">1</span>选择来源与设备</h3>
                <label>外部设备 ID<input v-model.trim="binding.externalDeviceId" placeholder="例如 A" /></label>
                <Choice label="数据源" v-model="binding.sourceVersion" :options="[{value:null,label:'待配置凭证'},...sources.map(s=>({value:s.id,label:s.label}))]"/>
                <p v-if="binding.sourceVersion===defaultSource" class="mapping-hint">本机测试来源 · 默认值只是配置起点。请按当前接口响应核对设备 ID、字段路径、单位与阈值。</p>
              </section>
              <section :class="{ 'binding-step': tab === '数据绑定' }">
              <template v-if="tab === '数据绑定'">
                <h3><span class="step-number" aria-hidden="true">2</span>填写读数与显示</h3>
                <p class="mapping-hint"><template v-if="bindingMode!=='device'">返回根数组时，集合路径留空。</template>设备和读数路径从单条记录开始，用 / 分隔层级。</p>
                <label>读数字段路径<input v-model.trim="binding.fieldPath" :placeholder="pathExamples.fieldPath" /></label>
                <details class="mapping-example">
                  <summary>JSON 路径示例</summary>
                  <pre>{
  "items": [{
    "id": "A",
    "time": "2026-01-01T00:00:00Z",
    "metrics": { "temperature": 24.1 }
  }]
}</pre>
                  <p>集合 /items · 设备 /id · 读数 /metrics/temperature</p>
                  <small>仅说明结构，不是实时数据；实际可用字段以接口响应为准。</small>
                </details>
                <details class="binding-advanced">
                  <summary>高级路径与有效期 <small v-if="advancedConfigured" class="binding-configured">已配置</small></summary>
                  <p class="mapping-hint">通常保留默认值。仅在实际接口结构或数据时效要求不同的时候修改。</p>
                  <label v-for="(label, k) of advancedPaths" :key="k" v-show="k!=='itemsPath'||bindingMode!=='device'"
                    >{{ label }}<input v-model.trim="binding[k]" :placeholder="pathExamples[k]"
                  /></label>
                  <label>有效期（秒）<input type="number" min="2" max="86400" v-model.number="binding.maxAgeSeconds" /></label>
                </details>
              </template>
              <h3 class="section" v-if="tab === '数据绑定'">只读详情</h3>
              <label>卡片标题<input v-model="binding.title" /></label>
              <div class="row">
                <label>字段标签<input v-model="binding.label" /></label
                ><label>单位<input v-model="binding.unit" /></label>
              </div>
              <div class="row">
                <Choice
                   label="字段类型" v-model="binding.valueType" :options="[{value:'number',label:'数值'},{value:'boolean',label:'布尔'},{value:'string',label:'文本'}] as const"/>
                <label v-if="binding.valueType === 'number'"
                  >越限 ≥<input type="number" step="any" v-model.number="binding.threshold"
                /></label>
              </div>
              <p v-if="binding.rules?.length" class="mapping-hint">按顺序匹配 {{binding.rules.length}} 条规则。首条命中即生效，默认阈值已停用。</p>
              <p v-else-if="binding.valueType==='number' && Number.isFinite(binding.threshold)" class="threshold-note">
                {{binding.label || '读数'}} ≥ {{binding.threshold}} {{binding.unit}} 时显示越限
              </p>
              <details><summary>详情布局与状态规则 <small v-if="detailConfigured" class="binding-configured">已配置</small></summary>
                <label>说明<input v-model.trim="binding.note" maxlength="80" @change="!binding.note&&delete binding.note"/></label>
                <label>数值小数位<input type="number" min="0" max="8" :value="binding.precision" @change="binding.precision=($event.target as HTMLInputElement).valueAsNumber||0"/></label>
                <button v-if="(binding.links?.length??0)<8" @click="(binding.links??=[]).push({label:'相关链接',url:'https://'})">添加链接</button>
                <fieldset v-for="(link,i) in binding.links" :key="i">
                 <label>链接文字<input v-model="link.label" maxlength="80"/></label><label>链接 URL<input type="url" v-model.trim="link.url" maxlength="300"/></label>
                 <button @click="binding.links?.splice(i,1)">移除链接</button>
                </fieldset>
                <button v-if="(binding.fields?.length??0)<12" @click="(binding.fields??=[]).push({label:'补充字段',unit:'',valueType:'number',fieldPath:''})">添加字段</button>
                <fieldset v-for="(field,i) in binding.fields" :key="i">
                 <label>显示名<input v-model="field.label"/></label><label>JSON Pointer<input v-model="field.fieldPath"/></label>
                 <label>单位<input v-model="field.unit"/></label>
                 <Choice label="类型" v-model="field.valueType" :options="[{value:'number',label:'数值'},{value:'boolean',label:'布尔'},{value:'string',label:'文本'}] as const"/>
                 <button @click="binding.fields?.splice(i,1)">移除字段</button>
                </fieldset>
                <button v-if="(binding.rules?.length??0)<8" @click="(binding.rules??=[]).push(binding.valueType==='number'?{op:'gte',operand:0,status:'warning'}:{op:'eq',operand:binding.valueType==='boolean'?true:'',status:'warning'})">添加优先规则</button>
                <fieldset v-for="(rule,i) in binding.rules" :key="i">
                 <Choice label="比较" v-model="rule.op" :options="[{value:'eq',label:'等于'},{value:'gt',label:'大于'},{value:'gte',label:'大于等于'},{value:'lt',label:'小于'},{value:'lte',label:'小于等于'}] as const"/>
                 <fieldset v-if="binding.valueType==='boolean'" class="boolean-rule">
                   <legend>比较值</legend>
                   <label><input type="radio" v-model="rule.operand" :name="'operand-'+i" :value="true"/>真</label>
                   <label><input type="radio" v-model="rule.operand" :name="'operand-'+i" :value="false"/>假</label>
                 </fieldset>
                 <label v-else-if="binding.valueType==='number'">比较值<input type="number" step="any" v-model.number="rule.operand"/></label>
                 <label v-else>比较值<input type="text" v-model="rule.operand"/></label>
                 <Choice label="状态" v-model="rule.status" :options="[{value:'warning',label:'告警'},{value:'critical',label:'越限'}] as const"/>
                 <button @click="binding.rules?.splice(i,1)">移除规则</button>
                </fieldset>
              </details>
              </section>
              <section :class="{ 'binding-step': tab === '数据绑定' }">
              <h3 v-if="tab === '数据绑定'"><span class="step-number" aria-hidden="true">3</span>测试真实映射</h3>
              <p v-if="mappingIssue" id="mapping-issue" class="mapping-issue" role="status">{{ mappingIssue }}</p>
              <p v-if="retestNeeded" id="mapping-retest" class="mapping-issue" role="status">配置已修改，请重新测试。</p>
              <button class="primary mapping-test" :disabled="busy || !!mappingIssue" :aria-describedby="mappingIssue ? 'mapping-issue' : retestNeeded ? 'mapping-retest' : undefined" @click="action(testBinding)">测试映射</button>
              <output v-if="result" class="mapping-result" :data-quality="result.quality" :data-status="result.status">
                <small>单次测试 · {{ result.receivedAt ? new Date(result.receivedAt).toLocaleTimeString('zh-CN',{hour12:false}) : '—' }}</small>
                <span class="mapping-measurement">
                  <strong>{{ result.value ?? '—' }} <small v-if="result.value != null">{{ binding.unit }}</small></strong>
                  <b>{{ result.status==='critical'?'越限':result.status==='warning'?'告警':result.status==='normal'?'正常':labels[result.quality] }}</b>
                </span>
                <span v-if="result.comparison">{{ matchedComparison(result, binding.unit, binding.precision) }}</span>
                <span v-else-if="binding.valueType === 'number' && !binding.rules?.length && Number.isFinite(binding.threshold)">越限阈值 ≥ {{ binding.threshold }} {{ binding.unit }}</span>
                <small>{{ result.quality==='live' ? '测试时为实时数据' : result.reason }}</small>
                <small v-if="result.quality==='no_data' && result.reason==='缺少字段'">未找到读数 {{ binding.fieldPath }}，请核对路径与真实 JSON 层级。</small>
                <div v-if="result.fields?.length" class="mapping-fields">
                  <div v-for="(field, index) in result.fields" :key="index" class="mapping-field" :data-quality="field.quality">
                    <span>{{ binding.fields?.[index]?.label || '补充字段' }}</span>
                    <strong>{{ field.value ?? '—' }} <small v-if="field.value != null">{{ binding.fields?.[index]?.unit }}</small></strong>
                    <small>{{ labels[field.quality] }}<template v-if="field.reason"> · {{ field.reason }}</template></small>
                    <small v-if="field.quality==='no_data'">检查路径 {{ binding.fields?.[index]?.fieldPath }}</small>
                  </div>
                </div>
                <small v-if="result.diagnostics?.httpStatus">HTTP {{result.diagnostics.httpStatus}} · {{result.diagnostics.durationMs}} ms</small>
              </output>
              <div class="row mapping-actions">
                <button @click="action(presetSave)">保存为档案</button>
                <button class="outline" @click="unbind">解除绑定</button>
              </div>
              <section v-if="result?.diagnostics?.sample" class="mapping-sample" aria-label="真实诊断样本">
                <div><strong>真实响应样本</strong><small>仅含已映射路径 · 已脱敏</small></div>
                <pre>{{result.diagnostics.sample}}</pre>
                <small v-if="result.diagnostics.truncated">样本已达 4 KiB，仅显示截断内容。</small>
              </section>
              </section>
            </template>
          </template>
        </template>
        <template v-else-if="!guideVisible"
          ><h2>场景设置</h2>
          <button v-if="!guideVisible" class="outline guide-reopen" @click="toggleGuide(true)"><CircleCheck/>项目交付指引</button>
          <p v-if="!doc.nodes.length">当前场景还没有对象。可打开交付指引选择模板，或从左侧导入 GLB / glTF ZIP。</p>
          <p v-else>选中模型可调整位置、绑定数据和配置详情；双击对象聚焦，双击空白回到默认视角。</p>
          <p>发布前请在预览中检查远距读数、异常状态和默认相机。</p></template
        >
      </aside>
    </main></template
  >
</template>
