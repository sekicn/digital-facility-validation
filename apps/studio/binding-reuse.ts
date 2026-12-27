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
