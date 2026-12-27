import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindingReuseIssue, canReuseOn, reuseBinding, reuseBindingBatch, validReuseIdentity } from '../apps/studio/binding-reuse.ts'
import { createApp } from '../apps/server/index.mjs'
import { startTest } from '../apps/test-api/index.mjs'

const source = {
  id: 'source-binding', deviceInstanceId: 'source-instance', externalDeviceId: 'A',
  sourceVersion: 'source', itemsPath: '/items', deviceIdPath: '/id',
  sourceTimestampPath: '/time', fieldPath: '/metrics/pressure',
  title: 'Source', label: 'Pressure', unit: 'kPa', valueType: 'number',
  precision: 2, maxAgeSeconds: 30, threshold: 100,
  fields: [{ label: 'Temperature', unit: '°C', fieldPath: '/temperature', valueType: 'number' }],
  rules: [{ op: 'gte', operand: 120, status: 'critical' }],
  links: [{ label: 'Source link', url: 'https://example.com' }], note: 'Source only',
}
const target = { id: 'target', name: 'Target' }

test('only unbound editable objects are eligible, including inherited locks and bindings', () => {
  const nodes = [
    target,
    { id: 'direct', bindingId: 'existing' },
    { id: 'locked', locked: true, kind: 'group' },
    { id: 'child', parentId: 'locked' },
    { id: 'group', kind: 'group' },
    { id: 'inherited', kind: 'hotspot', parentId: 'direct', inherit: true },
    { id: 'inherited-unbound', kind: 'hotspot', parentId: 'group', inherit: true },
    { id: 'hotspot', kind: 'hotspot', parentId: 'group' },
  ]
  assert.deepEqual(nodes.filter(node => canReuseOn(node, nodes)), [target, nodes.at(-1)])
})

test('identity must be explicitly entered and differ from the source identity', () => {
  for (const input of ['', '  ', ' A ', '<B>', 'X'.repeat(81), 'B\nC']) {
    assert.equal(validReuseIdentity(input, source), false)
  }
  assert.equal(validReuseIdentity(' B ', source), true)
})

test('reuse creates independent identifiers and mappings without source-only context', () => {
  const ids = ['new-binding', 'new-instance']
  const copy = reuseBinding(source, target, ' B ', () => ids.shift())
  assert.deepEqual([copy.id, copy.deviceInstanceId, copy.externalDeviceId, copy.title],
    ['new-binding', 'new-instance', 'B', 'Target'])
  assert.deepEqual(copy.fields, source.fields)
  assert.deepEqual(copy.rules, source.rules)
  assert.equal(copy.sourceVersion, source.sourceVersion)
  assert.equal(copy.fieldPath, source.fieldPath)
  assert.equal(copy.links, undefined)
  assert.equal(copy.note, undefined)
  copy.fields[0].label = 'Updated'
  copy.rules[0].operand = 140
  assert.equal(source.fields[0].label, 'Temperature')
  assert.equal(source.rules[0].operand, 120)
})


function batchScene() {
  return {
    nodes: [
      { id: 'one', name: 'One' },
      { id: 'two', name: 'Two' },
      { id: 'bound', name: 'Bound', bindingId: 'existing' },
      { id: 'inherited-hotspot', name: 'Inherited', kind: 'hotspot', inherit: true },
    ],
    bindings: [source],
  }
}

test('batch reuse is one immutable scene command with independent identities and no source-only context', () => {
  const scene = batchScene()
  const before = structuredClone(scene)
  const ids = ['binding-1', 'instance-1', 'binding-2', 'instance-2']
  const next = reuseBindingBatch(scene, source, [
    { targetId: 'one', identity: ' B ' },
    { targetId: 'two', identity: 'C' },
  ], () => ids.shift())
  assert.deepEqual(scene, before, '原场景保留为一次撤销所需的完整快照')
  assert.notEqual(next, scene)
  assert.deepEqual(next.bindings.slice(1).map(binding => [binding.id, binding.deviceInstanceId, binding.externalDeviceId, binding.title]), [
    ['binding-1', 'instance-1', 'B', 'One'],
    ['binding-2', 'instance-2', 'C', 'Two'],
  ])
  assert.equal(next.nodes[0].bindingId, 'binding-1')
  assert.equal(next.nodes[1].bindingId, 'binding-2')
  assert.equal(next.nodes[2].bindingId, 'existing')
  assert.notEqual(next.bindings[1].fields, next.bindings[2].fields)
  for (const copy of next.bindings.slice(1)) {
    assert.equal(copy.note, undefined)
    assert.equal(copy.links, undefined)
  }
  assert.equal(bindingReuseIssue(scene, source, [
    { targetId: 'one', identity: 'B' },
    { targetId: 'two', identity: 'C' },
  ]), '')
})

test('invalid batch selections never partially overwrite targets or bindings', () => {
  for (const [entries, message] of [
    [[], /至少一个/],
    [[{ targetId: 'one', identity: 'B' }, { targetId: 'one', identity: 'C' }], /同一对象/],
    [[{ targetId: 'one', identity: 'B' }, { targetId: 'two', identity: ' B ' }], /不能重复/],
    [[{ targetId: 'one', identity: 'A' }], /不同于源/],
    [[{ targetId: 'one', identity: ' ' }], /有效/],
    [[{ targetId: 'bound', identity: 'B' }], /可编辑的未绑定对象/],
    [[{ targetId: 'inherited-hotspot', identity: 'B' }], /可编辑的未绑定对象/],
  ]) {
    const scene = batchScene()
    const before = structuredClone(scene)
    assert.throws(() => reuseBindingBatch(scene, source, entries, randomUUID), message)
    assert.deepEqual(scene, before)
  }
})

test('PE28 real template and reused binding pass the draft API in isolation', async t => {
  const upstream = await startTest()
  const dir = mkdtempSync(join(tmpdir(), 'binding-reuse-'))
  const key = randomUUID()
  const app = await createApp({ STORAGE: dir, OWNER_KEY: key, TEST_ENDPOINT: upstream.url + '/devices', TEST_KEY: randomUUID() })
  t.after(async () => {
    await app.close()
    upstream.server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const headers = { 'x-studio': '1' }
  const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { key } })
  headers.cookie = login.headers['set-cookie'].split(';')[0]
  const call = (method, path, payload) => app.inject({ method, url: '/api/manage/' + path, headers, payload })
  const created = await call('POST', 'templates/pump-space')
  assert.equal(created.statusCode, 200, created.body)
  let draft = created.json()
  let response = await call('PUT', 'draft', draft)
  assert.equal(response.statusCode, 200, '原真实模板应先保存成功：' + response.body)
  draft = response.json()
  const sourceId = (await call('GET', 'workspace')).json().source
  const bindingId = randomUUID()
  draft.nodes[0].bindingId = bindingId
  draft.bindings.push({
    id: bindingId, deviceInstanceId: randomUUID(), externalDeviceId: 'A', sourceVersion: sourceId,
    itemsPath: '/items', deviceIdPath: '/id', sourceTimestampPath: '/time',
    fieldPath: '/metrics/dischargePressure', title: '循环泵 01', label: '出口压力', unit: 'MPa',
    valueType: 'number', precision: 2, maxAgeSeconds: 300, threshold: 0.4,
    fields: [{ label: '瞬时流量', fieldPath: '/metrics/flowRate', unit: 'm³/h', valueType: 'number', precision: 1 }],
    rules: [{ op: 'gte', operand: 0.4, status: 'warning' }],
    note: '源对象说明', links: [{ label: '源链接', url: 'https://example.com' }],
  })
  response = await call('PUT', 'draft', draft)
  assert.equal(response.statusCode, 200, '真实源绑定应先保存成功：' + response.body)
  draft = response.json()
  const copy = reuseBinding(draft.bindings[0], draft.nodes[1], 'B', randomUUID)
  draft.nodes[1].bindingId = copy.id
  draft.bindings.push(copy)
  response = await call('PUT', 'draft', draft)
  assert.equal(response.statusCode, 200, 'PE28 单目标复用结果应保存成功：' + response.body)
  assert.equal(response.json().bindings.length, 2)
  assert.equal(response.json().bindings[1].note, undefined)
  assert.equal(response.json().bindings[1].links, undefined)
  draft = reuseBindingBatch(response.json(), response.json().bindings[0], [
    { targetId: draft.nodes[2].id, identity: 'C' },
    { targetId: draft.nodes[3].id, identity: 'D' },
  ], randomUUID)
  response = await call('PUT', 'draft', draft)
  assert.equal(response.statusCode, 200, '批量复用结果应保存成功：' + response.body)
  assert.equal(response.json().bindings.length, 4)
  assert.deepEqual(response.json().bindings.slice(2).map(binding => binding.externalDeviceId), ['C', 'D'])
})
