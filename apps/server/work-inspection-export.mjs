import { buildMultiSceneAttention, buildMultiSceneInspection, filterMultiSceneDevices } from '../studio/multi-scene-attention.ts'
import { createInspectionCsv } from '../studio/inspection-export.ts'

function fail(code, message) {
  throw Object.assign(Error(message), { publicCode: code })
}

export function parseWorkInspectionScope(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) fail(400, '巡检导出范围无效')
  if (Object.keys(query).some(key => !['scene', 'device', 'query'].includes(key))) fail(400, '仅允许公开场景、设备和文字筛选')
  const result = { scene: '', device: '', query: '' }
  for (const key of ['scene', 'device']) {
    const value = query[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/.test(value)) fail(400, '公开场景或设备引用无效')
    result[key] = value
  }
  const text = query.query
  if (text !== undefined) {
    if (typeof text !== 'string' || text.length > 80 || /[\x00-\x1f]/.test(text)) fail(400, '搜索内容无效')
    result.query = text
  }
  return result
}

export function compileWorkInspectionCsv({ document, view, readings, query, exportedAt = new Date().toISOString() }) {
  if (!document.multiScene) fail(403, '仅多场景作品支持巡检导出')
  const scope = parseWorkInspectionScope(query)
  if (scope.scene && !view.scenes.some(scene => scene.id === scope.scene)) fail(403, '场景不属于此发布')
  if (scope.device && !Object.hasOwn(view.cards, scope.device)) fail(403, '设备不属于此发布')
  const pages = [document.page, ...(document.additionalPages ?? [])]
  const nodes = view.scenes.flatMap(scene => scene.nodes.map(node => ({
    ...node,
    bindingId: node.deviceRef,
    assetVersionId: node.assetRef,
    name: view.cards[node.deviceRef]?.displayAlias || view.cards[node.deviceRef]?.title || node.deviceRef,
  })))
  const devices = buildMultiSceneAttention({ nodes, cards: view.cards, multiScene: document.multiScene }, readings, pages)
  if (scope.scene && scope.device) {
    const device = devices.find(item => item.id === scope.device)
    if (device?.location?.sceneRef !== scope.scene) fail(400, '设备不属于指定楼层')
  }
  const scoped = devices.filter(item => (!scope.scene || item.location?.sceneRef === scope.scene) && (!scope.device || item.id === scope.device))
  const queue = buildMultiSceneInspection(filterMultiSceneDevices(scoped, scope.query, false))
  const selected = scope.device ? devices.find(item => item.id === scope.device) : undefined
  const floor = scope.scene ? pages.find(item => item.widgets.some(widget => widget.sceneRef === scope.scene)) : undefined
  const scopeLabel = selected ? '设备：' + selected.name + '（' + selected.id + '）' : floor ? '楼层：' + (floor.name ?? floor.id) : '全部授权楼层'
  const events = queue.map(item => ({
    path: item.floor?.name ?? '位置未配置',
    name: item.name + ' · ' + item.id,
    issues: item.event.issues,
  }))
  return createInspectionCsv({
    sceneName: document.page.name ?? '跨层作品',
    scope: scopeLabel,
    filter: scope.query ? '搜索=' + scope.query : '当前异常，未设文字筛选',
    exportedAt,
    events,
  })
}
