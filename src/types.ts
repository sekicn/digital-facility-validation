export type DeviceState = 'normal' | 'fault' | 'offline'
export type CabinetState = 'normal' | 'warning' | 'fault' | 'offline'
export type AlarmSeverity = 'critical' | 'warning'
export type AlarmType = 'temperature' | 'offline'
export type DevicePortState = 'connected' | 'alarm' | 'disconnected'
export type SceneLayer = 'temperature' | 'airflow' | 'power' | 'noise' | 'links'

export interface DevicePort {
  id: string
  label: string
  state: DevicePortState
}

export interface CabinetDevice {
  id: string
  name: string
  unit: string
  state: DeviceState
  powerConnected: boolean
  powerConsumption: number
  noise: number
  ports: DevicePort[]
}

export interface CabinetAsset {
  id: string
  row: 'A' | 'B'
  slot: number
  zone: string
  temperature: number
  state: CabinetState
  powerConsumption: number
  noise: number
  devices: CabinetDevice[]
}

export interface CabinetAlarm {
  id: string
  cabinetId: string
  type: AlarmType
  severity: AlarmSeverity
  title: string
  description: string
  occurredAt: string
  reading: string
}

export interface NetworkLink {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
  bandwidth: string
  state: DeviceState
}
