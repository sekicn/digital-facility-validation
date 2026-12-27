import test from 'node:test'
import assert from 'node:assert/strict'
import { compileProject, parseProjectDocument, projectComponentRegistry } from '../packages/project-contract/index.ts'

const access = { scenes: { s1: 'scene-public' }, devices: { devA: 'device-public' } }
const validProject = () => ({
  projectSchema: 1,
  modules: ['space', 'metrics', 'attention', 'details'],
  page: {
    id: 'ops',
    widgets: [
      { id: 'room', type: 'viewport@1', sceneRef: 's1' },
      { id: 'side', type: 'detail@1', input: 'selection.device' },
      { id: 'list', type: 'attention@1', input: 'scope.devices' },
      { id: 'pop', type: 'detailDialog@1', input: 'dialog.device' },
    ],
    rules: [
      { on: 'room.tap', do: [{ action: 'select', target: 'session', device: 'event.device' }] },
      { on: 'room.doubleTap', do: [{ action: 'open', target: 'pop', device: 'event.device' }] },
      {
        on: 'list.activate',
        do: [
          { action: 'select', target: 'session', device: 'event.device' },
          { action: 'focus', target: 'room', device: 'event.device' },
        ],
      },
    ],
  },
})
const changed = (change) => {
  const doc = validProject()
  change(doc)
  return doc
}

test('whitepaper example and built-in component registry compile without executable content', () => {
  const doc = validProject()
  assert.equal(parseProjectDocument(doc), doc)
  assert.equal(projectComponentRegistry['viewport@1'].module, 'space')
  assert.deepEqual(projectComponentRegistry['viewport@1'].events, ['tap', 'doubleTap'])
  assert.deepEqual(projectComponentRegistry['attention@1'].inputs, ['scope.devices'])
  const result = compileProject(doc, access)
  assert.equal(result.projectSchema, 1)
  assert.equal(result.page.widgets[0].sceneRef, 'scene-public')
  assert.equal(result.page.rules.length, 3)
  assert.equal(JSON.stringify(result).includes('eval('), false)
  assert.equal(JSON.stringify(result).includes('iframe'), false)
})

test('saved revision and internal refs stay out of the public projection', () => {
  const doc = changed(value => {
    value.revision = 7
    value.page.rules[2].do[1] = { action: 'focus', target: 'room', deviceRef: 'devA' }
  })
  const before = JSON.stringify(doc)
  const result = compileProject(doc, access)
  assert.equal(result.revision, undefined)
  assert.equal(result.page.rules[2].do[1].deviceRef, 'device-public')
  assert.equal(result.page.rules[2].do[1].device, undefined)
  assert.equal(JSON.stringify(doc), before, '编译不得修改保存文档')
  assert.equal(JSON.stringify(result).includes('devA'), false)
  assert.equal(JSON.stringify(result).includes('"s1"'), false)
})

test('unknown fields, HTML, JS, eval, SQL and iframe forms are rejected', () => {
  const attacks = [
    doc => { doc.html = '<img src=x onerror=alert(1)>' },
    doc => { doc.page.extra = true },
    doc => { doc.page.widgets[0].script = 'alert(1)' },
    doc => { doc.page.widgets[0].type = 'iframe@1' },
    doc => { doc.page.widgets[0].sceneRef = '<iframe src=evil>' },
    doc => { doc.page.rules[0].on = 'room.tap;eval(1)' },
    doc => { doc.page.rules[0].do[0].device = 'SELECT * FROM devices' },
    doc => { doc.page.rules[0].do[0].deviceRef = 'javascript:alert(1)' },
    doc => { doc.page.rules[0].do[0].eval = 'alert(1)' },
    doc => { doc.modules = ['<script>'] },
  ]
  for (const attack of attacks) assert.throws(() => compileProject(changed(attack), access))
})

test('module, widget and query capabilities are closed whitelists', () => {
  assert.throws(() => parseProjectDocument(changed(doc => { doc.modules = ['space'] })), /模块/)
  assert.throws(() => parseProjectDocument(changed(doc => { doc.modules = ['space', 'space', 'attention', 'details'] })), /重复/)
  assert.throws(() => parseProjectDocument(changed(doc => { doc.page.widgets[0].type = 'custom@1' })), /组件/)
  assert.throws(() => parseProjectDocument(changed(doc => { delete doc.page.widgets[0].sceneRef })), /sceneRef/)
  assert.throws(() => parseProjectDocument(changed(doc => { doc.page.widgets[2].input = 'selection.device' })), /input/)
  assert.throws(() => parseProjectDocument(changed(doc => {
    doc.page.widgets[1].id = 'room'
  })), /重复/)
})

test('rules reject missing targets, wrong target capabilities and unknown actions or events', () => {
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[1].do[0].target = 'missing' }), access), /目标/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[1].do[0].target = 'room' }), access), /open|目标|组件/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[2].do[1].target = 'side' }), access), /focus|目标|组件/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[0].do[0].target = 'room' }), access), /select|目标/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[0].on = 'room.hover' }), access), /事件/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[0].do[0].action = 'navigate' }), access), /动作/)
  assert.throws(() => compileProject(changed(doc => { doc.page.rules[0].do[0].deviceRef = 'devA' }), access), /deviceRef|同时/)
})

test('scene and device refs are denied by default and cannot cross the granted projection', () => {
  assert.throws(() => compileProject(validProject()), /sceneRef|场景/)
  assert.throws(() => compileProject(validProject(), { scenes: { other: 'scene-public' }, devices: {} }), /sceneRef|场景/)
  assert.throws(() => compileProject(changed(doc => {
    doc.page.rules[2].do[1] = { action: 'focus', target: 'room', deviceRef: 'devA' }
  }), { scenes: { s1: 'scene-public' }, devices: {} }), /deviceRef|设备/)
  assert.throws(() => compileProject(validProject(), { scenes: { s1: 'https://internal.example/private' }, devices: {} }), /公开|引用/)
})

test('open cycles and action lists over eight steps are rejected', () => {
  const cycle = changed(doc => {
    doc.page.widgets = [
      { id: 'a', type: 'detailDialog@1', input: 'dialog.device' },
      { id: 'b', type: 'detailDialog@1', input: 'dialog.device' },
    ]
    doc.page.rules = [
      { on: 'a.activate', do: [{ action: 'open', target: 'b', device: 'event.device' }] },
      { on: 'b.activate', do: [{ action: 'open', target: 'a', device: 'event.device' }] },
    ]
  })
  assert.throws(() => compileProject(cycle, access), /环/)
  assert.throws(() => compileProject(changed(doc => {
    doc.page.rules[0].do = Array.from({ length: 9 }, () => ({ action: 'select', target: 'session', device: 'event.device' }))
  }), access), /8/)
})
