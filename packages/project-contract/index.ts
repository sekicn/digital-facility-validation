import type { Scene } from '../scene-contract/index.ts'

export type ProjectModule = 'space' | 'metrics' | 'attention' | 'details'
export type ProjectQuery = 'selection.device' | 'dialog.device' | 'scope.devices' | 'event.device'
export type ProjectAction = 'select' | 'open' | 'focus'
export const templateIds = ['overlay', 'columns', 'bottom', 'side'] as const
export type TemplateId = typeof templateIds[number]
export const anchors = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'center'] as const
export interface Frame {
  anchor: typeof anchors[number]
  x: number
  y: number
  width: number
  height: number
  z: number
}
export const design = { width: 1920, height: 1080, grid: 8 }
export function frameOrigin(frame: Frame) {
  const horizontal = design.width - frame.width
  const vertical = design.height - frame.height
  return {
    x: frame.anchor === 'center' ? horizontal / 2 : frame.anchor.endsWith('Right') ? horizontal : 0,
    y: frame.anchor === 'center' ? vertical / 2 : frame.anchor.startsWith('bottom') ? vertical : 0,
  }
}
export function position(frame: Frame) {
  const origin = frameOrigin(frame)
  return { left: origin.x + frame.x, top: origin.y + frame.y }
}

export interface ProjectWidget {
  id: string
  type: string
  input?: ProjectQuery
  sceneRef?: string
  deviceRef?: string
  deviceRefs?: string[]
  frame?: Frame
  title?: string
  surface?: 'solid' | 'quiet'
  chart?: 'values' | 'bars'
}

export interface ProjectRuleAction {
  action: ProjectAction
  target: string
  device?: Exclude<ProjectQuery, 'scope.devices'>
  deviceRef?: string
}

export interface ProjectRule {
  on: string
  do: ProjectRuleAction[]
  disabled?: boolean
}

export interface TerminalLoop {
  enabled: boolean
  stations: { bookmarkId: string; dwellSeconds: number }[]
}

export type TerminalStation = Scene['defaultCamera'] & { name: string; dwellSeconds: number }

// Preserve the original station numbers when a bookmark was removed before publication.
export function projectStations(loop: TerminalLoop, bookmarks: Scene['cameraBookmarks'] = []) {
  return loop.stations.map(({ bookmarkId, dwellSeconds }): TerminalStation | null => {
    const matches = bookmarks.filter(item => item.id === bookmarkId)
    if (matches.length !== 1) return null
    const { name, eye, target } = matches[0]
    if (Math.hypot(...eye.map((value, i) => value - target[i])) < 0.001) return null
    return { name, eye: [...eye], target: [...target], dwellSeconds }
  })
}

export interface ProjectPage {
  id: string
  name?: string
  initialBookmarkId?: string
  terminalLoop?: TerminalLoop
  template?: { id: TemplateId; version: 1 }
  suspended?: ProjectModule[]
  widgets: ProjectWidget[]
  rules: ProjectRule[]
}

export interface DeviceLocation {
  deviceRef: string
  sceneRef: string
  nodeRef: string
  bookmarkId?: string
}

export interface ProjectDocument {
  projectSchema: 1
  revision?: number
  modules: ProjectModule[]
  page: ProjectPage
  additionalPages?: ProjectPage[]
  multiScene?: { locations: DeviceLocation[] }
  siteTemplate?: {
    bookmarks: NonNullable<Scene['cameraBookmarks']>
    bindings: { deviceRef: string; fields: string[] }[]
  }
}

export interface PublicPage extends ProjectPage {
  initialCamera?: Scene['defaultCamera']
}

export interface PublicLocation extends Omit<DeviceLocation, 'bookmarkId'> {
  camera?: Scene['defaultCamera']
}

export interface ProjectPublicManifest {
  projectSchema: 1
  terminalLoop?: (TerminalStation | null)[]
  modules: ProjectModule[]
  page: PublicPage
  additionalPages?: PublicPage[]
  multiScene?: { locations: PublicLocation[] }
}

export function projectPages(document: ProjectDocument) {
  return [document.page, ...(document.additionalPages ?? [])]
}

export function pageScene(page: ProjectPage) {
  return page.widgets.find(widget => widget.sceneRef)?.sceneRef ?? ''
}

export function projectScenes(document: ProjectDocument) {
  return [...new Set(projectPages(document).map(pageScene).filter(Boolean))]
}

// The caller supplies the visibility-filtered scene, including inherited bindings.
export function deviceModels(scene: Scene, device: string) {
  const bindings = new Set(scene.bindings.filter(b => b.deviceInstanceId === device).map(b => b.id))
  const parents = new Map(scene.nodes.map(node => [node.id, node.bindingId]))
  return scene.nodes.filter(node => {
    const binding = node.bindingId ?? (node.inherit && node.parentId && parents.get(node.parentId))
    return node.assetVersionId && binding && bindings.has(binding)
  })
}

export function publicNodeId(scene: string, device: string, index: number) {
  return scene + '/' + device + '/' + (index + 1)
}

export function selectReleasePages(document: ProjectDocument, entryPageId: unknown, pageIds: unknown): ProjectDocument {
  if (!document.additionalPages && entryPageId === undefined && pageIds === undefined) return document
  const pages = projectPages(document)
  const entry = pages.find(page => page.id === entryPageId)
  if (!entry || !Array.isArray(pageIds) || !pageIds.includes(entry.id) || pageIds.length > pages.length ||
      new Set(pageIds).size !== pageIds.length || pageIds.some(id => !pages.some(page => page.id === id)))
    fail('发布页面', '请勾选有效页面并从中选择一个入口页')
  const additional = pages.filter(page => page !== entry && pageIds.includes(page.id))
  const selected = { ...document, page: entry, additionalPages: additional.length ? additional : undefined }
  if (document.multiScene) {
    const scenes = projectScenes(selected)
    selected.multiScene = { locations: document.multiScene.locations.filter(item => scenes.includes(item.sceneRef)) }
  }
  return selected
}

export interface ProjectAccess {
  scenes: Record<string, string>
  devices: Record<string, string>
  sources?: Map<string, Scene>
}

export const projectComponentRegistry = {
  'viewport@1': { module: 'space', events: ['tap', 'doubleTap'], inputs: [], sceneRef: true, deviceRef: false },
  'attention@1': { module: 'attention', events: ['activate'], inputs: ['scope.devices'], sceneRef: false, deviceRef: false },
  'detail@1': { module: 'details', events: [], inputs: ['selection.device', 'dialog.device', 'event.device'], sceneRef: false, deviceRef: true },
  'metric@1': { module: 'metrics', events: ['activate'], inputs: ['selection.device', 'scope.devices', 'event.device'], sceneRef: false, deviceRef: true },
  'detailDialog@1': { module: 'details', events: ['activate'], inputs: ['dialog.device'], sceneRef: false, deviceRef: true },
} as const

export function widgetModule(widget: ProjectWidget) {
  return projectComponentRegistry[widget.type as keyof typeof projectComponentRegistry].module
}

export function activePage(page: ProjectPage) {
  const widgets = page.widgets.filter(widget => !page.suspended?.includes(widgetModule(widget)))
  const ids = new Set(widgets.map(widget => widget.id))
  const rules = page.rules.flatMap(rule => {
    if (rule.disabled || !ids.has(rule.on.split('.')[0])) return []
    const steps = rule.do.filter(step => step.action === 'select' || ids.has(step.target))
    return steps.length ? [{ on: rule.on, do: steps }] : []
  })
  return { widgets, rules }
}

const modules = new Set<ProjectModule>(['space', 'metrics', 'attention', 'details'])
const actions = new Set<ProjectAction>(['select', 'open', 'focus'])
const actionQueries = new Set(['event.device', 'selection.device', 'dialog.device'])
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/
const bookmarkPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export function siteBookmarkId(index: number) {
  return '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0')
}

export function checkSiteBookmarks(input: unknown): NonNullable<Scene['cameraBookmarks']> {
  return list(input, '相机书签', 8).map((item, index) => {
    const entry = record(item, ['id', 'name', 'eye', 'target', 'dwellSeconds'], '相机书签')
    if (entry.id !== siteBookmarkId(index) || entry.name !== '镜头 ' + (index + 1))
      fail('相机书签', '需要标准编号')
    for (const vector of [entry.eye, entry.target])
      if (list(vector, '相机坐标', 3, 3).some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 10000))
        fail('相机书签', '坐标无效')
    if (entry.dwellSeconds !== undefined &&
        (!Number.isInteger(entry.dwellSeconds) || Number(entry.dwellSeconds) < 2 || Number(entry.dwellSeconds) > 60))
      fail('相机书签', '停留时间应为 2–60 秒')
    return item
  })
}

export function checkSiteFields(input: unknown) {
  const fields = list(input, '指标绑定', 13, 1)
  if (fields[0] !== 'value' || new Set(fields).size !== fields.length ||
      fields.slice(1).some(field => typeof field !== 'string' || !/^field-(?:[0-9]|1[01])$/.test(field)))
    fail('指标绑定', '请指定一个主指标与互不重复的附加字段')
  return fields as string[]
}

function fail(path: string, reason: string): never {
  throw Error(path + ': ' + reason)
}

function record(value: unknown, keys: readonly string[], path: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, '必须是对象')
  const input = value as Record<string, unknown>
  for (const key of Object.keys(input)) if (!keys.includes(key)) fail(path + '.' + key, '未知字段')
  return input
}

function id(value: unknown, path: string) {
  if (typeof value !== 'string' || !idPattern.test(value)) fail(path, '需要稳定引用 ID，不允许名称、URL、HTML、JS 或 SQL')
  return value
}

function list(value: unknown, path: string, max: number, minimum = 0) {
  if (!Array.isArray(value) || value.length < minimum || value.length > max) fail(path, `数量应为 ${minimum}–${max}`)
  return value
}

function checkFrame(value: unknown, path: string) {
  const frame = record(value, ['anchor', 'x', 'y', 'width', 'height', 'z'], path)
  if (!anchors.includes(frame.anchor as Frame['anchor'])) fail(path, '锚点无效')
  for (const key of ['x', 'y', 'width', 'height', 'z']) {
    if (!Number.isSafeInteger(frame[key])) fail(path, '位置、尺寸和层级须为整数')
  }
  const box = value as Frame
  const { left, top } = position(box)
  if (box.width < 160 || box.height < 96 || left < 0 || top < 0 ||
      left + box.width > design.width || top + box.height > design.height || box.z < 0 || box.z > 99)
    fail(path, '组件超出画布或层级范围')
}

function validateProject(input: unknown) {
  const root = record(input, ['projectSchema', 'revision', 'modules', 'page', 'additionalPages', 'multiScene', 'siteTemplate'], 'project')
  if (root.projectSchema !== 1) fail('project.projectSchema', '仅支持 1')
  if (root.revision !== undefined && (!Number.isInteger(root.revision) || (root.revision as number) < 0))
    fail('project.revision', '必须是非负整数')
  const moduleList = list(root.modules, 'project.modules', 16, 1)
  const enabled = new Set<ProjectModule>()
  for (const [index, value] of moduleList.entries()) {
    if (typeof value !== 'string' || !modules.has(value as ProjectModule)) fail(`project.modules.${index}`, '非法模块')
    if (enabled.has(value as ProjectModule)) fail(`project.modules.${index}`, '模块重复')
    enabled.add(value as ProjectModule)
  }
  const page = validatePage(root.page, enabled)
  const others = root.additionalPages === undefined ? [] : list(root.additionalPages, 'additionalPages', 3, 1)
  const pages = [page, ...others.map((value, index) => {
    try { return validatePage(value, enabled) }
    catch (error) { fail('附加页 ' + (index + 1), (error as Error).message) }
  })]
  if (new Set(pages.map(item => item.id)).size !== pages.length) fail('页面', '页面 ID 重复')
  const scene = page.widgets.find(widget => widget.sceneRef)?.sceneRef
  if (root.multiScene !== undefined) {
    if (root.siteTemplate) fail('多场景', '跨站模板暂不支持多场景')
    const refs = new Set(pages.map(pageScene))
    if (refs.has('')) fail('多场景', '每页必须选择场景')
    const navigation = record(root.multiScene, ['locations'], '多场景')
    const devices = new Set<string>()
    for (const value of list(navigation.locations, '设备定位', 256)) {
      const location = record(value, ['sceneRef','deviceRef','nodeRef','bookmarkId'], '设备定位')
      if (!refs.has(id(location.sceneRef, '定位场景'))) fail('设备定位', '定位场景必须有对应页面')
      const device = id(location.deviceRef, '定位设备')
      if (devices.has(device)) fail('设备定位', '每台设备只能配置一个首选位置')
      devices.add(device)
      id(location.nodeRef, '定位节点')
      if (location.bookmarkId !== undefined && !bookmarkPattern.test(id(location.bookmarkId, '定位书签')))
        fail('设备定位', '书签 ID 无效')
    }
  } else if (others.length && (!scene || pages.some(item => !item.widgets.some(widget => widget.sceneRef === scene))))
    fail('页面', '同一作品每页必须引用同一个三维场景')
  if (root.siteTemplate !== undefined) {
    if (!page.template) fail('跨站作品', '缺少布局模板')
    const site = record(root.siteTemplate, ['bookmarks', 'bindings'], '跨站作品')
    const bookmarks = checkSiteBookmarks(site.bookmarks)
    const refs = new Set<string>()
    for (const item of list(site.bindings, '设备绑定', 64, 1)) {
      const mapping = record(item, ['deviceRef', 'fields'], '设备绑定')
      const ref = id(mapping.deviceRef, '设备绑定')
      if (refs.has(ref)) fail('设备绑定', '目标设备重复')
      refs.add(ref)
      checkSiteFields(mapping.fields)
    }
    for (const item of pages) {
      if (item.terminalLoop?.stations.some(station => !bookmarks.some(bookmark => bookmark.id === station.bookmarkId)))
        fail('跨站作品', '轮播引用了不存在的书签')
    }
  }
  return { document: input as ProjectDocument }
}

function validatePage(value: unknown, enabled: Set<ProjectModule>): ProjectPage {
  const page = record(value, ['id', 'name', 'initialBookmarkId', 'widgets', 'rules', 'template', 'suspended', 'terminalLoop'], 'project.page')
  id(page.id, 'project.page.id')
  if (page.name !== undefined && (typeof page.name !== 'string' || !page.name.trim() ||
      page.name.length > 40 || /[<>\x00-\x1f]/.test(page.name))) fail('页面名称', '需要 1–40 个纯文本字符')
  if (page.initialBookmarkId !== undefined && (typeof page.initialBookmarkId !== 'string' || !bookmarkPattern.test(page.initialBookmarkId)))
    fail('页面', '初始相机书签 ID 无效')
  if (page.template !== undefined) {
    const template = record(page.template, ['id', 'version'], 'project.page.template')
    if (!templateIds.includes(template.id as TemplateId) || template.version !== 1)
      fail('project.page.template', '模板或版本无效')
  }
  if (page.suspended !== undefined) {
    const suspended = list(page.suspended, 'project.page.suspended', 3)
    if (!page.template || new Set(suspended).size !== suspended.length ||
        suspended.some(item => item === 'space' || !enabled.has(item as ProjectModule)))
      fail('project.page.suspended', '挂起模块无效，三维空间是页面必需模块')
  }
  if (page.terminalLoop !== undefined) {
    const path = 'project.page.terminalLoop'
    const loop = record(page.terminalLoop, ['enabled', 'stations'], path)
    if (!page.template || typeof loop.enabled !== 'boolean') fail(path, '需要布局模板和明确的播放开关')
    const bookmarks = new Set<string>()
    for (const [index, item] of list(loop.stations, path + '.stations', 3, 2).entries()) {
      const key = path + '.stations.' + index
      const station = record(item, ['bookmarkId', 'dwellSeconds'], key)
      const bookmarkId = id(station.bookmarkId, key + '.bookmarkId')
      if (!bookmarkPattern.test(bookmarkId))
        fail(key, '书签 ID 无效')
      if (bookmarks.has(bookmarkId)) fail(key, '书签重复')
      bookmarks.add(bookmarkId)
      const seconds = station.dwellSeconds
      if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 2 || seconds > 60)
        fail(key, '停留时间应为 2–60 秒的整数')
    }
  }
  const widgets = list(page.widgets, 'project.page.widgets', 64, 1)
  const widgetTypes = new Map<string, keyof typeof projectComponentRegistry>()
  for (const [index, value] of widgets.entries()) {
    const path = `project.page.widgets.${index}`
    const widget = record(value, ['id', 'type', 'input', 'sceneRef', 'deviceRef', 'deviceRefs', 'frame', 'title', 'surface', 'chart'], path)
    const widgetId = id(widget.id, path + '.id')
    if (widgetTypes.has(widgetId)) fail(path + '.id', '组件 ID 重复')
    const type = widget.type as keyof typeof projectComponentRegistry
    const registration = projectComponentRegistry[type]
    if (typeof type !== 'string' || !Object.hasOwn(projectComponentRegistry, type)) fail(path + '.type', '未注册组件')
    if (!enabled.has(registration.module)) fail(path + '.type', '所需模块未启用：' + registration.module)
    widgetTypes.set(widgetId, type)
    if (widget.input !== undefined && (typeof widget.input !== 'string' || !(registration.inputs as readonly string[]).includes(widget.input)))
      fail(path + '.input', '组件不接收此 input')
    if (registration.inputs.length && widget.input === undefined && widget.deviceRef === undefined && widget.deviceRefs === undefined)
      fail(path + '.input', '缺少 input 或 deviceRef')
    if (widget.deviceRefs !== undefined) {
      if (type !== 'metric@1' && type !== 'attention@1') fail(path, '组件不接受设备集合')
      if (widget.input !== undefined || widget.deviceRef !== undefined) fail(path, '不得同时指定多个数据范围')
      const refs = list(widget.deviceRefs, path + '.deviceRefs', 64, 1)
      refs.forEach(ref => id(ref, path + '.deviceRefs'))
      if (new Set(refs).size !== refs.length) fail(path, '设备集合重复')
    }
    if (widget.frame !== undefined) {
      if (type === 'detailDialog@1') fail(path, '弹窗不占用画布')
      checkFrame(widget.frame, path + '.frame')
    } else if (page.template && type !== 'detailDialog@1') fail(path, '模板组件缺少位置和尺寸')
    if (widget.title !== undefined && (typeof widget.title !== 'string' || !widget.title.trim() ||
        widget.title.length > 48 || /[<>\u0000-\u001f]/.test(widget.title))) fail(path, '标题须为 1–48 个纯文本字符')
    if (widget.surface !== undefined && widget.surface !== 'solid' && widget.surface !== 'quiet') fail(path, '外观无效')
    if (widget.chart !== undefined && (type !== 'metric@1' || (widget.chart !== 'bars' && widget.chart !== 'values')))
      fail(path, '图表类型无效')
    if (registration.sceneRef) id(widget.sceneRef, path + '.sceneRef')
    else if (widget.sceneRef !== undefined) fail(path + '.sceneRef', '组件不接受 sceneRef')
    if (widget.deviceRef !== undefined) {
      if (!registration.deviceRef) fail(path + '.deviceRef', '组件不接受 deviceRef')
      id(widget.deviceRef, path + '.deviceRef')
    }
    if (widget.input !== undefined && widget.deviceRef !== undefined) fail(path, 'input 与 deviceRef 不得同时提供')
  }
  const rules = list(page.rules, 'project.page.rules', 64)
  const viewports = [...widgetTypes.values()].filter(type => type === 'viewport@1').length
  if (page.initialBookmarkId && !viewports) fail('页面', '初始相机需要三维视口')
  if (viewports > 1 || (page.template && viewports !== 1)) fail('project.page', '页面只允许一个有效三维视口')
  const graph = new Map<string, Set<string>>()
  for (const widgetId of widgetTypes.keys()) graph.set(widgetId, new Set())
  for (const [ruleIndex, value] of rules.entries()) {
    const path = `project.page.rules.${ruleIndex}`
    const rule = record(value, ['on', 'do', 'disabled'], path)
    if (rule.disabled !== undefined && typeof rule.disabled !== 'boolean') fail(path, '交互开关无效')
    if (typeof rule.on !== 'string') fail(path + '.on', '需要组件事件')
    const parts = rule.on.split('.')
    if (parts.length !== 2 || !widgetTypes.has(parts[0])) fail(path + '.on', '事件来源不存在')
    const [sourceId, event] = parts
    if (!(projectComponentRegistry[widgetTypes.get(sourceId)!].events as readonly string[]).includes(event))
      fail(path + '.on', '组件不支持此事件')
    const steps = list(rule.do, path + '.do', 8, 1)
    for (const [actionIndex, actionValue] of steps.entries()) {
      const actionPath = `${path}.do.${actionIndex}`
      const action = record(actionValue, ['action', 'target', 'device', 'deviceRef'], actionPath)
      if (typeof action.action !== 'string' || !actions.has(action.action as ProjectAction))
        fail(actionPath + '.action', '未知动作')
      const kind = action.action as ProjectAction
      const target = id(action.target, actionPath + '.target')
      if (kind === 'select') {
        if (target !== 'session') fail(actionPath + '.target', 'select 只能以 session 为目标')
      } else {
        const targetType = widgetTypes.get(target)
        if (!targetType) fail(actionPath + '.target', '目标组件不存在')
        if (kind === 'open' && targetType !== 'detailDialog@1') fail(actionPath + '.target', 'open 只能打开 detailDialog@1')
        if (kind === 'focus' && targetType !== 'viewport@1') fail(actionPath + '.target', 'focus 只能定位 viewport@1')
      }
      if ((action.device === undefined) === (action.deviceRef === undefined))
        fail(actionPath, 'device 与 deviceRef 必须且只能提供一项，不得同时提供')
      if (action.device !== undefined && (typeof action.device !== 'string' || !actionQueries.has(action.device)))
        fail(actionPath + '.device', '只允许声明式设备查询')
      if (action.deviceRef !== undefined) id(action.deviceRef, actionPath + '.deviceRef')
      if (kind === 'open') graph.get(sourceId)!.add(target)
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function visit(widgetId: string) {
    if (visiting.has(widgetId)) fail('project.page.rules', '检测到 open 规则环')
    if (visited.has(widgetId)) return
    visiting.add(widgetId)
    for (const target of graph.get(widgetId) ?? []) visit(target)
    visiting.delete(widgetId)
    visited.add(widgetId)
  }
  for (const widgetId of graph.keys()) visit(widgetId)
  return value as ProjectPage
}

export function parseProjectDocument(input: unknown): ProjectDocument {
  return validateProject(input).document
}

// Validate dormant references against authoring access without publishing them.
export function checkProjectResources(document: ProjectDocument, access: ProjectAccess) {
  if (document.siteTemplate) {
    const devices = Object.fromEntries(document.siteTemplate.bindings.map(({ deviceRef }) => {
      if (!Object.hasOwn(access.devices, deviceRef)) fail('跨站作品', '目标设备未获授权')
      return [deviceRef, access.devices[deviceRef]]
    }))
    access = { ...access, devices }
  }
  parseProjectDocument(document)
  if (document.multiScene) projectLocations(document, access, true)
  for (const page of projectPages(document)) {
    let local = access
    if (document.multiScene) {
      const source = access.sources?.get(pageScene(page))
      if (!source) fail('多场景', '场景不可用')
      initialCamera(page, source.cameraBookmarks)
      const allowed = new Set(source.bindings.map(binding => binding.deviceInstanceId))
      local = { ...access, devices: Object.fromEntries(Object.entries(access.devices).filter(([id]) => allowed.has(id))) }
    }
    compilePage({ ...page, initialBookmarkId: undefined, suspended: undefined,
      rules: page.rules.map(rule => ({ ...rule, disabled: false })) }, local)
  }
}

function projectLocations(document: ProjectDocument, access?: ProjectAccess, authoring = false) {
  const locations: PublicLocation[] = []
  for (const item of document.multiScene!.locations) {
    const source = access?.sources?.get(item.sceneRef)
    if (!source || !access || !Object.hasOwn(access.scenes, item.sceneRef)) fail('设备定位', '场景未获授权')
    if (!Object.hasOwn(access.devices, item.deviceRef)) {
      if (authoring) fail('设备定位', '设备未获授权')
      continue
    }
    const index = deviceModels(source, item.deviceRef).findIndex(node => node.id === item.nodeRef)
    if (index < 0) fail('设备定位', '模型节点与设备主键不匹配')
    const sceneRef = access.scenes[item.sceneRef]
    const deviceRef = access.devices[item.deviceRef]
    const camera = source.cameraBookmarks?.find(bookmark => bookmark.id === item.bookmarkId)
    if (item.bookmarkId && !camera) fail('设备定位', '场景书签已失效')
    locations.push({ sceneRef, deviceRef, nodeRef:publicNodeId(sceneRef, deviceRef, index),
      ...(camera && { camera:{ eye:camera.eye, target:camera.target } }) })
  }
  return { locations }
}

export function compileProject(input: unknown, access?: ProjectAccess, bookmarks?: Scene['cameraBookmarks']): ProjectPublicManifest {
  const { document } = validateProject(input)
  const pages = projectPages(document)
  const compile = (page: ProjectPage) => compilePage(page, access,
    document.multiScene ? access?.sources?.get(pageScene(page))?.cameraBookmarks : bookmarks)
  return {
    projectSchema: 1,
    ...(document.multiScene && { multiScene: projectLocations(document, access) }),
    ...(!document.multiScene && document.page.terminalLoop?.enabled && { terminalLoop: projectStations(document.page.terminalLoop, bookmarks) }),
    modules: document.modules.filter(module => pages.some(page => !page.suspended?.includes(module))),
    page: compile(document.page),
    ...(document.additionalPages && { additionalPages: document.additionalPages.map(compile) }),
  }
}

export function initialCamera(page: ProjectPage, bookmarks: Scene['cameraBookmarks']) {
  if (!page.initialBookmarkId) return
  const camera = bookmarks?.find(item => item.id === page.initialBookmarkId)
  if (!camera) fail(page.name ?? page.id, '初始相机书签不存在，请重新选择')
  return { eye: camera.eye, target: camera.target }
}

function compilePage(page: ProjectPage, access?: ProjectAccess, bookmarks?: Scene['cameraBookmarks']): PublicPage {
  const scenes = access?.scenes ?? {}
  const devices = access?.devices ?? {}
  function projectRef(grants: Record<string, string>, internal: string, path: string, kind: string) {
    if (!Object.hasOwn(grants, internal)) fail(path, `${kind}引用未获授权：${internal}`)
    return id(grants[internal], path)
  }
  const { widgets, rules } = activePage(page)
  return {
      id: page.id,
      ...(page.name && { name: page.name }),
      ...(page.initialBookmarkId && { initialCamera: initialCamera(page, bookmarks) }),
      ...(page.template && { template: { ...page.template } }),
      widgets: widgets.map(widget => ({
        id: widget.id,
        type: widget.type,
        ...(widget.title && { title: widget.title }),
        ...(widget.frame && { frame: { ...widget.frame } }),
        ...(widget.surface && { surface: widget.surface }),
        ...(widget.chart && { chart: widget.chart }),
        ...(widget.deviceRefs && { deviceRefs: widget.deviceRefs.map(ref => projectRef(devices, ref, 'page.widgets.' + widget.id, '设备')) }),
        ...(widget.input !== undefined ? { input: widget.input } : {}),
        ...(widget.sceneRef !== undefined ? { sceneRef: projectRef(scenes, widget.sceneRef, `page.widgets.${widget.id}.sceneRef`, '场景') } : {}),
        ...(widget.deviceRef !== undefined ? { deviceRef: projectRef(devices, widget.deviceRef, `page.widgets.${widget.id}.deviceRef`, '设备') } : {}),
      })),
      rules: rules.map(rule => ({
        on: rule.on,
        do: rule.do.map(action => ({
          action: action.action,
          target: action.target,
          ...(action.device !== undefined ? { device: action.device } : {}),
          ...(action.deviceRef !== undefined ? { deviceRef: projectRef(devices, action.deviceRef, `page.rules.${rule.on}.deviceRef`, '设备') } : {}),
        })),
      })),
  }
}
