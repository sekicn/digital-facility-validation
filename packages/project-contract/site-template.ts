import {
  checkSiteBookmarks, checkSiteFields, parseProjectDocument, siteBookmarkId,
  type ProjectDocument, type ProjectPage,
} from './index.ts'

export const siteTemplateKind = 'studio-site-template'
export const siteTemplateLimit = 64 * 1024
const sceneSlot = 'scene-slot'
const widgetSlot = (index: number) => 'widget-' + (index + 1)
const deviceSlot = (index: number) => 'slot-' + (index + 1)

export interface SiteTemplate {
  kind: typeof siteTemplateKind
  version: 1
  layout: ProjectDocument
  slots: { id: string; metrics: number }[]
  bookmarks: NonNullable<ProjectDocument['siteTemplate']>['bookmarks']
}
export type SiteTemplateFile = SiteTemplate & { checksum: string }
export type SiteMappings = Record<string, { deviceRef: string; fields: string[] }>

function keys(input: unknown, allowed: readonly string[]) {
  return !!input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === allowed.length && allowed.every(key => Object.hasOwn(input, key))
}

function rewritePage(page: ProjectPage, scene: string, device: (ref: string) => string): ProjectPage {
  return {
    ...page,
    widgets: page.widgets.map(widget => ({
      ...widget,
      ...(widget.sceneRef && { sceneRef: scene }),
      ...(widget.deviceRef && { deviceRef: device(widget.deviceRef) }),
      ...(widget.deviceRefs && { deviceRefs: widget.deviceRefs.map(device) }),
    })),
    rules: page.rules.map(rule => ({
      ...rule, do: rule.do.map(step => ({ ...step, ...(step.deviceRef && { deviceRef: device(step.deviceRef) }) })),
    })),
  }
}

export function createSiteTemplate(
  source: ProjectDocument,
  sourceDevices: { deviceRef: string; metrics: number }[],
  sourceBookmarks: SiteTemplate['bookmarks'],
): SiteTemplate {
  const { page } = parseProjectDocument(source)
  if (source.multiScene) throw Error('多场景作品暂不支持脱敏导出')
  if (source.additionalPages) throw Error('多页面作品暂不支持脱敏导出，请先另存为单页作品')
  if (!page.template) throw Error('请先保存使用布局模板的作品')
  if (!sourceDevices.length || sourceDevices.length > 64) throw Error('跨站作品包需要 1–64 个可发布设备槽位')
  const deviceIds = new Map(sourceDevices.map(({ deviceRef }, index) => [deviceRef, deviceSlot(index)]))
  const widgetIds = new Map(page.widgets.map(({ id }, index) => [id, widgetSlot(index)]))
  const cameraIds = new Map(sourceBookmarks.map(({ id }, index) => [id, siteBookmarkId(index)]))
  const layout: ProjectDocument = {
    projectSchema: 1,
    modules: [...source.modules],
    page: {
      id: 'cross-site',
      template: { id: page.template.id, version: 1 },
      suspended: page.suspended?.slice(),
      widgets: page.widgets.map((widget, index) => {
        const { type, input, sceneRef, deviceRef, deviceRefs, frame, surface, chart } = widget
        return {
          id: widgetSlot(index), type, input, sceneRef, deviceRef, deviceRefs, surface, chart,
          frame: frame && { anchor: frame.anchor, x: frame.x, y: frame.y, width: frame.width, height: frame.height, z: frame.z },
        }
      }),
      rules: page.rules.map(rule => {
        const [widget, event] = rule.on.split('.')
        return {
          on: widgetIds.get(widget) + '.' + event,
          disabled: rule.disabled,
          do: rule.do.map(({ action, target, device, deviceRef }) => ({
            action, target: action === 'select' ? 'session' : widgetIds.get(target)!, device, deviceRef,
          })),
        }
      }),
      terminalLoop: page.terminalLoop && {
        enabled: page.terminalLoop.enabled,
        stations: page.terminalLoop.stations.map(({ bookmarkId, dwellSeconds }) => {
          const id = cameraIds.get(bookmarkId)
          if (!id) throw Error('轮播引用已失效，请修正后再导出')
          return { bookmarkId: id, dwellSeconds }
        }),
      },
    },
  }
  layout.page = rewritePage(layout.page, sceneSlot, ref => {
    const slot = deviceIds.get(ref)
    if (!slot) throw Error('作品包含未绑定到可发布模型的设备，请修正引用后再导出')
    return slot
  })
  return {
    kind: siteTemplateKind,
    version: 1,
    layout,
    slots: sourceDevices.map(({ metrics }, index) => ({ id: deviceSlot(index), metrics })),
    bookmarks: sourceBookmarks.map(({ eye, target, dwellSeconds }, index) => ({
      id: siteBookmarkId(index), name: '镜头 ' + (index + 1), eye: [...eye], target: [...target], dwellSeconds,
    })),
  }
}

export function parseSiteTemplate(input: unknown): SiteTemplateFile {
  if (!keys(input, ['kind', 'version', 'layout', 'slots', 'bookmarks', 'checksum']))
    throw Error('跨站作品包字段不完整或包含非法字段')
  const file = input as SiteTemplateFile
  if (file.kind !== siteTemplateKind || file.version !== 1)
    throw Error('跨站作品包类型或版本不受支持')
  if (typeof file.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(file.checksum))
    throw Error('跨站作品包缺少有效校验值')
  if (!Array.isArray(file.slots) || file.slots.length < 1 || file.slots.length > 64 ||
      file.slots.some((slot, index) => !keys(slot, ['id', 'metrics']) || slot.id !== deviceSlot(index) ||
        !Number.isInteger(slot.metrics) || slot.metrics < 1 || slot.metrics > 13))
    throw Error('跨站作品包设备或指标槽位无效（最多 64 台、每台 13 项）')
  const layout = parseProjectDocument(file.layout)
  if (!layout.page.template || layout.revision !== undefined || layout.siteTemplate !== undefined || layout.page.id !== 'cross-site' ||
      layout.page.widgets.some((widget, index) => widget.id !== widgetSlot(index) || widget.title !== undefined ||
        (widget.sceneRef !== undefined && widget.sceneRef !== sceneSlot)))
    throw Error('跨站作品包包含非标准布局引用或私有字段')
  const slots = new Set(file.slots.map(slot => slot.id))
  rewritePage(layout.page, sceneSlot, ref => {
    if (!slots.has(ref)) throw Error('作品包引用了不存在的设备槽位')
    return ref
  })
  const bookmarks = checkSiteBookmarks(file.bookmarks)
  if (layout.page.terminalLoop?.stations.some(station => !bookmarks.some(bookmark => bookmark.id === station.bookmarkId)))
    throw Error('跨站作品包轮播引用了不存在的书签')
  const normalized = createSiteTemplate(layout,
    file.slots.map(slot => ({ deviceRef: slot.id, metrics: slot.metrics })), bookmarks)
  if (siteTemplateContent(normalized) !== siteTemplateContent(file))
    throw Error('跨站作品包包含非标准组件 ID、规则或私有数据字段')
  return file
}

export function siteTemplateContent(input: SiteTemplate) {
  const { kind, version, layout, slots, bookmarks } = input
  return JSON.stringify({ kind, version, layout, slots, bookmarks }, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ?
      Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

export function bindSiteTemplate(file: SiteTemplate, scene: string, input: unknown): ProjectDocument {
  if (!keys(input, file.slots.map(slot => slot.id))) throw Error('请完成所有待绑定设备槽位')
  const mapping = input as SiteMappings
  const bindings = file.slots.map(({ id, metrics }) => {
    const entry = mapping[id]
    if (!keys(entry, ['deviceRef', 'fields']) || typeof entry.deviceRef !== 'string')
      throw Error('设备槽位绑定无效')
    const fields = checkSiteFields(entry.fields)
    if (fields.length !== metrics) throw Error('请完成所有待绑定指标槽位')
    return { deviceRef: entry.deviceRef, fields }
  })
  return parseProjectDocument({
    projectSchema: 1,
    modules: file.layout.modules,
    page: rewritePage(file.layout.page, scene, ref => mapping[ref].deviceRef),
    siteTemplate: { bindings, bookmarks: file.bookmarks },
  })
}
