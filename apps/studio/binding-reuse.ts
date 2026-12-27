import type { Binding, Model, Scene } from '../../packages/scene-contract/index.ts'
import { ancestors } from '../../packages/scene-engine/tree.ts'

export function canReuseOn(target: Model, nodes: Model[]) {
  if (target.kind === 'group' || target.bindingId || target.locked) return false
  const parents = ancestors(target, nodes)
  return !parents.some(parent => parent.locked) && !(target.kind === 'hotspot' && target.inherit) &&
    !(target.inherit && parents[0]?.bindingId)
}

export function validReuseIdentity(value: string, source: Binding) {
  const identity = value.trim()
  return !!identity && identity.length <= 80 && !/[<>\x00-\x1f]/.test(identity) &&
    identity !== source.externalDeviceId.trim()
}

export function reuseBinding(source: Binding, target: Model, identity: string, newId: () => string): Binding {
  return {
    id: newId(),
    deviceInstanceId: newId(),
    externalDeviceId: identity.trim(),
    title: target.name,
    sourceVersion: source.sourceVersion,
    itemsPath: source.itemsPath,
    deviceIdPath: source.deviceIdPath,
    sourceTimestampPath: source.sourceTimestampPath,
    fieldPath: source.fieldPath,
    label: source.label,
    unit: source.unit,
    valueType: source.valueType,
    precision: source.precision,
    maxAgeSeconds: source.maxAgeSeconds,
    threshold: source.threshold,
    fields: source.fields?.map(field => ({ ...field })),
    rules: source.rules?.map(rule => ({ ...rule })),
  }
}


export interface BindingReuseEntry {
  targetId: string
  identity: string
}

export function bindingReuseIssue(scene: Scene, source: Binding, entries: readonly BindingReuseEntry[]) {
  if (!entries.length) return '请选择至少一个目标对象。'
  if (new Set(entries.map(entry => entry.targetId)).size !== entries.length) return '同一对象不能重复选择。'
  if (entries.some(entry => {
    const target = scene.nodes.find(node => node.id === entry.targetId)
    return !target || !canReuseOn(target, scene.nodes)
  })) return '请只选择可编辑的未绑定对象或非继承热点。'
  if (entries.some(entry => !validReuseIdentity(entry.identity, source)))
    return '请为每个目标填写有效且不同于源设备的外部设备 ID。'
  const identities = entries.map(entry => entry.identity.trim())
  if (new Set(identities).size !== identities.length) return '每个目标的外部设备 ID 不能重复。'
  return ''
}

export function reuseBindingBatch(
  scene: Scene,
  source: Binding,
  entries: readonly BindingReuseEntry[],
  newId: () => string,
): Scene {
  const issue = bindingReuseIssue(scene, source, entries)
  if (issue) throw Error(issue)
  const copies = new Map<string, Binding>()
  for (const entry of entries) {
    const target = scene.nodes.find(node => node.id === entry.targetId)!
    copies.set(entry.targetId, reuseBinding(source, target, entry.identity, newId))
  }
  return {
    ...scene,
    nodes: scene.nodes.map(node => copies.has(node.id) ? { ...node, bindingId: copies.get(node.id)!.id } : node),
    bindings: [...scene.bindings, ...copies.values()],
  }
}


export type BindingReuseImportStatus = 'matched' | 'unmatched' | 'ambiguous' | 'protected' | 'duplicate' | 'invalid'

export interface BindingReuseImportRow {
  line: number
  target: string
  identity: string
  targetId?: string
  status: BindingReuseImportStatus
  message: string
}

export function reuseTargetPath(target: Model, nodes: Model[]) {
  return [...ancestors(target, nodes).reverse(), target].map(node => node.name).join(' / ')
}

function importHeader(value: string) {
  return value.replace(/[\s_-]/g, '').toLowerCase()
}

export function parseBindingReuseImport(text: string, scene: Scene, source: Binding) {
  const rows: BindingReuseImportRow[] = []
  const targetKeys: string[] = []
  let firstContent = true
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].trim()) continue
    const columns = lines[index].split('\t').map(value => value.trim())
    if (firstContent) {
      firstContent = false
      const targetHeaders = ['目标对象', '目标对象全路径', '目标对象全路径或唯一名称', '目标', '对象', '对象名称', '对象全路径']
      const identityHeaders = ['外部设备id', '外部设备标识', '设备id', '外部id']
      if (targetHeaders.includes(importHeader(columns[0] ?? '')) && identityHeaders.includes(importHeader(columns[1] ?? ''))) continue
    }
    const [target = '', identity = ''] = columns
    const row: BindingReuseImportRow = { line: index + 1, target, identity, status: 'invalid', message: '' }
    if (columns.length !== 2 || !target || !identity) {
      row.message = '每行必须是目标对象和外部设备 ID 两列，且均不能为空'
      rows.push(row)
      targetKeys.push('')
      continue
    }
    const pathMatches = scene.nodes.filter(node => reuseTargetPath(node, scene.nodes) === target)
    const matches = pathMatches.length ? pathMatches : scene.nodes.filter(node => node.name === target)
    if (!matches.length) {
      row.status = 'unmatched'
      row.message = '未匹配对象，请使用唯一名称或完整路径'
    } else if (matches.length > 1) {
      row.status = 'ambiguous'
      row.message = '名称或路径有歧义，请输入完整路径'
    } else if (!canReuseOn(matches[0], scene.nodes)) {
      row.status = 'protected'
      row.message = '目标已绑定、被锁定、为分组或继承热点，不能写入'
    } else {
      row.status = 'matched'
      row.targetId = matches[0].id
      row.message = pathMatches.length ? '按完整路径匹配' : '按唯一名称匹配'
    }
    if (!validReuseIdentity(identity, source)) {
      if (row.status === 'matched') row.status = 'invalid'
      row.message += (row.message ? '；' : '') + '外部设备 ID 非法或与源设备相同'
    }
    rows.push(row)
    targetKeys.push(row.targetId ? 'id:' + row.targetId : 'text:' + target)
  }
  const targetCounts = new Map<string, number>()
  const identityCounts = new Map<string, number>()
  for (let index = 0; index < rows.length; index++) {
    if (targetKeys[index]) targetCounts.set(targetKeys[index], (targetCounts.get(targetKeys[index]) ?? 0) + 1)
    if (rows[index].identity) identityCounts.set(rows[index].identity, (identityCounts.get(rows[index].identity) ?? 0) + 1)
  }
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    const messages = []
    if (targetKeys[index] && (targetCounts.get(targetKeys[index]) ?? 0) > 1) messages.push('目标对象重复')
    if (row.identity && (identityCounts.get(row.identity) ?? 0) > 1) messages.push('外部设备 ID 重复')
    if (messages.length && row.status === 'matched') row.status = 'duplicate'
    row.message = [row.message, ...messages].filter(Boolean).join('；')
  }
  const valid = rows.length > 0 && rows.every(row => row.status === 'matched')
  return {
    valid,
    rows,
    entries: valid ? rows.map(row => ({ targetId: row.targetId!, identity: row.identity })) : [],
    error: rows.length ? '' : '请粘贴至少一行两列数据。',
  }
}
