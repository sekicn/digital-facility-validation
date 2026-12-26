export type Quality =
  | 'loading'
  | 'live'
  | 'stale'
  | 'offline'
  | 'error'
  | 'unauthorized'
  | 'no_data'
  | 'unmapped'
  | 'mock'
export interface Reading {
  quality: Quality
  status: 'normal' | 'warning' | 'critical' | 'unknown'
  fields?: Reading[]
  value: number | string | boolean | null
  validUntil?: number
  observedAt: string | null
  receivedAt: string | null
  sourceSequence: number | null
  reason: string
}
export type Readings = Record<string, Reading>
import type { Binding } from '../scene-contract'
export interface DeviceProfile {
  id: string
  name: string
  fields: { key: string; label: string; valueType: 'number' | 'string' | 'boolean'; unit: string; precision?: number }[]
  rules: NonNullable<Binding['rules']>
  detailTemplateVersion: string
  links?: NonNullable<Binding['links']>
}
export interface DeviceInstance {
  id: string
  profileId: string
  dataSourceId: string | null
  externalDeviceId: string
  displayAlias: string
  binding: Binding
}
export const labels: Record<Quality, string> = {
  loading: '等待首帧',
  live: '实时',
  stale: '过期',
  offline: '离线',
  error: '数据错误',
  unauthorized: '未授权',
  no_data: '无数据',
  unmapped: '未绑定',
  mock: '模拟',
}
export function unavailable(quality: Quality, reason = ''): Reading {
  return {
    quality,
    status: 'unknown',
    value: null,
    reason,
    receivedAt: null,
    observedAt: null,
    sourceSequence: null,
  }
}
