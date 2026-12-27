import type { Binding, Model } from '../../packages/scene-contract/index.ts'
import { ancestors } from '../../packages/scene-engine/tree.ts'

export function canReuseOn(target: Model, nodes: Model[]) {
  if (target.kind === 'group' || target.bindingId || target.locked) return false
  const parents = ancestors(target, nodes)
  return !parents.some(parent => parent.locked) && !(target.inherit && parents[0]?.bindingId)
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
