export type ProjectModule = 'space' | 'metrics' | 'attention' | 'details'
export type ProjectQuery = 'selection.device' | 'dialog.device' | 'scope.devices' | 'event.device'
export type ProjectAction = 'select' | 'open' | 'focus'

export interface ProjectWidget {
  id: string
  type: string
  input?: ProjectQuery
  sceneRef?: string
  deviceRef?: string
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
}

export interface ProjectPage {
  id: string
  widgets: ProjectWidget[]
  rules: ProjectRule[]
}

export interface ProjectDocument {
  projectSchema: 1
  revision?: number
  modules: ProjectModule[]
  page: ProjectPage
}

export interface ProjectPublicManifest {
  projectSchema: 1
  modules: ProjectModule[]
  page: ProjectPage
}

export interface ProjectAccess {
  scenes: Record<string, string>
  devices: Record<string, string>
}

export const projectComponentRegistry = {
  'viewport@1': { module: 'space', events: ['tap', 'doubleTap'], inputs: [], sceneRef: true, deviceRef: false },
  'attention@1': { module: 'attention', events: ['activate'], inputs: ['scope.devices'], sceneRef: false, deviceRef: false },
  'detail@1': { module: 'details', events: [], inputs: ['selection.device', 'dialog.device'], sceneRef: false, deviceRef: true },
  'detailDialog@1': { module: 'details', events: ['activate'], inputs: ['dialog.device'], sceneRef: false, deviceRef: true },
} as const

const modules = new Set<ProjectModule>(['space', 'metrics', 'attention', 'details'])
const actions = new Set<ProjectAction>(['select', 'open', 'focus'])
const actionQueries = new Set(['event.device', 'selection.device', 'dialog.device'])
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/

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

function validateProject(input: unknown) {
  const root = record(input, ['projectSchema', 'revision', 'modules', 'page'], 'project')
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
  const page = record(root.page, ['id', 'widgets', 'rules'], 'project.page')
  id(page.id, 'project.page.id')
  const widgets = list(page.widgets, 'project.page.widgets', 64, 1)
  const widgetTypes = new Map<string, keyof typeof projectComponentRegistry>()
  for (const [index, value] of widgets.entries()) {
    const path = `project.page.widgets.${index}`
    const widget = record(value, ['id', 'type', 'input', 'sceneRef', 'deviceRef'], path)
    const widgetId = id(widget.id, path + '.id')
    if (widgetTypes.has(widgetId)) fail(path + '.id', '组件 ID 重复')
    const type = widget.type as keyof typeof projectComponentRegistry
    const registration = projectComponentRegistry[type]
    if (!registration) fail(path + '.type', '未注册组件')
    if (!enabled.has(registration.module)) fail(path + '.type', '所需模块未启用：' + registration.module)
    widgetTypes.set(widgetId, type)
    if (widget.input !== undefined && !(registration.inputs as readonly string[]).includes(String(widget.input)))
      fail(path + '.input', '组件不接收此 input')
    if (registration.inputs.length && widget.input === undefined && widget.deviceRef === undefined)
      fail(path + '.input', '缺少 input 或 deviceRef')
    if (registration.sceneRef) id(widget.sceneRef, path + '.sceneRef')
    else if (widget.sceneRef !== undefined) fail(path + '.sceneRef', '组件不接受 sceneRef')
    if (widget.deviceRef !== undefined) {
      if (!registration.deviceRef) fail(path + '.deviceRef', '组件不接受 deviceRef')
      id(widget.deviceRef, path + '.deviceRef')
    }
    if (widget.input !== undefined && widget.deviceRef !== undefined) fail(path, 'input 与 deviceRef 不得同时提供')
  }
  const rules = list(page.rules, 'project.page.rules', 64)
  const graph = new Map<string, Set<string>>()
  for (const widgetId of widgetTypes.keys()) graph.set(widgetId, new Set())
  for (const [ruleIndex, value] of rules.entries()) {
    const path = `project.page.rules.${ruleIndex}`
    const rule = record(value, ['on', 'do'], path)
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
      if (action.device !== undefined && !actionQueries.has(String(action.device)))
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
  return { document: input as ProjectDocument }
}

export function parseProjectDocument(input: unknown): ProjectDocument {
  return validateProject(input).document
}

export function compileProject(input: unknown, access?: ProjectAccess): ProjectPublicManifest {
  const { document } = validateProject(input)
  const scenes = access?.scenes ?? {}
  const devices = access?.devices ?? {}
  function projectRef(grants: Record<string, string>, internal: string, path: string, kind: string) {
    if (!Object.hasOwn(grants, internal)) fail(path, `${kind}引用未获授权：${internal}`)
    return id(grants[internal], path)
  }
  return {
    projectSchema: 1,
    modules: [...document.modules],
    page: {
      id: document.page.id,
      widgets: document.page.widgets.map(widget => ({
        id: widget.id,
        type: widget.type,
        ...(widget.input !== undefined ? { input: widget.input } : {}),
        ...(widget.sceneRef !== undefined ? { sceneRef: projectRef(scenes, widget.sceneRef, `page.widgets.${widget.id}.sceneRef`, '场景') } : {}),
        ...(widget.deviceRef !== undefined ? { deviceRef: projectRef(devices, widget.deviceRef, `page.widgets.${widget.id}.deviceRef`, '设备') } : {}),
      })),
      rules: document.page.rules.map(rule => ({
        on: rule.on,
        do: rule.do.map(action => ({
          action: action.action,
          target: action.target,
          ...(action.device !== undefined ? { device: action.device } : {}),
          ...(action.deviceRef !== undefined ? { deviceRef: projectRef(devices, action.deviceRef, `page.rules.${rule.on}.deviceRef`, '设备') } : {}),
        })),
      })),
    },
  }
}
