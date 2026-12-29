import {
  design, frameOrigin, position, widgetModule,
  type Frame, type ProjectDocument, type ProjectPage, type ProjectWidget, type ProjectModule, type TemplateId,
} from '../../packages/project-contract/index.ts'

export const templateNames = {
  overlay: '全屏浮层', columns: '左右双栏', bottom: '中间 3D + 底栏', side: '单侧详情',
}
export const moduleNames = { space: '三维空间', metrics: '设备指标', attention: '异常监测', details: '设备详情' }
export const titleOf = (widget: ProjectWidget) => widget.title ||
  (widget.type === 'detailDialog@1' ? '详情弹窗' : moduleNames[widgetModule(widget)])

function frame(x: number, y: number, width: number, height: number, z: number, anchor: Frame['anchor'] = 'topLeft'): Frame {
  const box = { x, y, width, height, z, anchor }
  const origin = frameOrigin(box)
  return { ...box, x: x - origin.x, y: y - origin.y }
}

const templates: Record<TemplateId, Record<ProjectModule, Frame>> = {
  overlay: {
    space: frame(0, 0, 1920, 1080, 0),
    metrics: frame(32, 32, 416, 272, 1),
    attention: frame(32, 824, 416, 224, 2, 'bottomLeft'),
    details: frame(1440, 32, 448, 384, 3, 'topRight'),
  },
  columns: {
    space: frame(416, 0, 1056, 1080, 0, 'center'),
    metrics: frame(0, 0, 408, 536, 1),
    attention: frame(0, 544, 408, 536, 2, 'bottomLeft'),
    details: frame(1480, 0, 440, 1080, 3, 'topRight'),
  },
  bottom: {
    space: frame(0, 0, 1920, 792, 0),
    metrics: frame(0, 800, 632, 280, 1, 'bottomLeft'),
    attention: frame(640, 800, 632, 280, 2, 'bottomLeft'),
    details: frame(1280, 800, 640, 280, 3, 'bottomRight'),
  },
  side: {
    space: frame(0, 0, 1432, 1080, 0),
    metrics: frame(1440, 488, 480, 288, 1, 'topRight'),
    attention: frame(1440, 784, 480, 296, 2, 'bottomRight'),
    details: frame(1440, 0, 480, 480, 3, 'topRight'),
  },
}

export function arrange(document: ProjectDocument, id: TemplateId) {
  const page = document.page
  const counts = new Map<ProjectModule, number>()
  const widgets = page.widgets.map(widget => {
    if (widget.type === 'detailDialog@1') return widget
    const module = widgetModule(widget)
    const box = templates[id][module]
    const count = counts.get(module) ?? 0
    counts.set(module, count + 1)
    return { ...widget, frame: { ...box, z: box.z + count } }
  })
  return { ...document, page: { ...page, widgets, template: { id, version: 1 as const } } }
}

export function copyPage(source: ProjectPage, id: string, name: string): ProjectPage {
  const page = structuredClone(source)
  const ids = new Map(page.widgets.map((widget, index) => [widget.id, id + '-w' + (index + 1)]))
  for (const widget of page.widgets) widget.id = ids.get(widget.id)!
  for (const rule of page.rules) {
    const [from, event] = rule.on.split('.')
    rule.on = ids.get(from) + '.' + event
    for (const action of rule.do) {
      if (action.action !== 'select') action.target = ids.get(action.target)!
    }
  }
  return { ...page, id, name }
}

export function newWork(sceneRef: string): ProjectDocument {
  return arrange({
    projectSchema: 1, revision: 0, modules: ['space', 'metrics', 'attention', 'details'],
    page: {
      id: 'overview',
      widgets: [
        { id: 'room', type: 'viewport@1', sceneRef },
        { id: 'metrics', type: 'metric@1', input: 'scope.devices' },
        { id: 'list', type: 'attention@1', input: 'scope.devices' },
        { id: 'side', type: 'detail@1', input: 'selection.device' },
        { id: 'pop', type: 'detailDialog@1', input: 'dialog.device' },
      ],
      rules: [
        { on: 'room.tap', do: [{ action: 'select', target: 'session', device: 'event.device' }] },
        { on: 'room.doubleTap', do: [{ action: 'open', target: 'pop', device: 'event.device' }] },
        { on: 'metrics.activate', do: [{ action: 'select', target: 'session', device: 'event.device' }] },
        { on: 'list.activate', do: [{ action: 'select', target: 'session', device: 'event.device' }] },
      ],
    },
  }, 'overlay')
}

function snap(value: number, guides: number[], scale: number) {
  const nearest = guides.reduce((best, guide) => Math.abs(guide - value) < Math.abs(best - value) ? guide : best)
  return Math.abs(nearest - value) * scale <= 6 ? nearest : Math.round(value / design.grid) * design.grid
}
export function moveFrame(box: Frame, dx: number, dy: number, others: Frame[], scale: number) {
  const xs = [0, design.width - box.width, (design.width - box.width) / 2]
  const ys = [0, design.height - box.height, (design.height - box.height) / 2]
  for (const other of others) {
    const { left, top } = position(other)
    xs.push(left, left + other.width - box.width, left + other.width + design.grid, left - box.width - design.grid)
    ys.push(top, top + other.height - box.height, top + other.height + design.grid, top - box.height - design.grid)
  }
  const { left, top } = position(box)
  const origin = frameOrigin(box)
  return {
    ...box,
    x: Math.round(Math.max(0, Math.min(design.width - box.width, snap(left + dx / scale, xs, scale))) - origin.x),
    y: Math.round(Math.max(0, Math.min(design.height - box.height, snap(top + dy / scale, ys, scale))) - origin.y),
  }
}
