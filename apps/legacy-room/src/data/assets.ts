import type { CabinetAsset, CabinetDevice, CabinetState, DevicePort, DeviceState } from '../types'

const cabinetProfiles: Record<string, { temperature: number; state: CabinetState }> = {
  'A-03': { temperature: 39.2, state: 'fault' },
  'A-05': { temperature: 0, state: 'offline' },
  'B-04': { temperature: 34.6, state: 'warning' },
  'B-06': { temperature: 0, state: 'offline' },
}

const deviceDefinitions = [
  { suffix: 'SW', name: '汇聚交换机', unit: 'U38', power: 0.24, noise: 46 },
  { suffix: 'SV', name: '计算服务器', unit: 'U20–U21', power: 0.92, noise: 58 },
  { suffix: 'ST', name: '存储节点', unit: 'U12–U13', power: 0.68, noise: 54 },
  { suffix: 'PDU', name: '智能配电单元', unit: 'U04', power: 0.08, noise: 32 },
]

function createPorts(suffix: string, deviceState: DeviceState): DevicePort[] {
  const labels = suffix === 'SW'
    ? ['ETH 1', 'ETH 2', 'UPLINK', 'CON']
    : suffix === 'PDU'
      ? ['PWR A', 'PWR B', 'SENSOR', 'ALARM']
      : ['LAN 1', 'LAN 2', 'PSU A', 'PSU B']

  return labels.map((label, index) => ({
    id: `P${index + 1}`,
    label,
    state: deviceState === 'offline'
      ? 'disconnected'
      : deviceState === 'fault' && index === 0
        ? 'alarm'
        : 'connected',
  }))
}

function createDevices(cabinetId: string, state: CabinetState): CabinetDevice[] {
  return deviceDefinitions.map((definition, index) => {
    let deviceState: DeviceState = 'normal'
    if (state === 'offline') deviceState = 'offline'
    if (cabinetId === 'A-03' && definition.suffix === 'SV') deviceState = 'fault'
    if (cabinetId === 'B-04' && definition.suffix === 'ST') deviceState = 'fault'
    const powerConnected = deviceState !== 'offline'

    return {
      id: `${cabinetId}-${definition.suffix}`,
      name: definition.name,
      unit: definition.unit,
      state: deviceState,
      powerConnected,
      powerConsumption: powerConnected
        ? Number((definition.power * (1 + index * 0.04) * (deviceState === 'fault' ? 1.25 : 1)).toFixed(2))
        : 0,
      noise: powerConnected ? definition.noise + (deviceState === 'fault' ? 9 : 0) : 0,
      ports: createPorts(definition.suffix, deviceState),
    }
  })
}

export const cabinetAssets: CabinetAsset[] = Array.from({ length: 12 }, (_, index) => {
  const row = index < 6 ? 'A' : 'B'
  const slot = (index % 6) + 1
  const id = `${row}-${String(slot).padStart(2, '0')}`
  const profile = cabinetProfiles[id] ?? {
    temperature: Number((22.4 + ((index * 7) % 9) * 0.6).toFixed(1)),
    state: 'normal',
  }
  const devices = createDevices(id, profile.state)

  return {
    id,
    row,
    slot,
    zone: `${row} 区 · ${row === 'A' ? '前排' : '后排'} · ${String(slot).padStart(2, '0')} 位`,
    temperature: profile.temperature,
    state: profile.state,
    powerConsumption: Number(devices.reduce((total, device) => total + device.powerConsumption, 0).toFixed(2)),
    noise: profile.state === 'offline' ? 0 : Math.max(...devices.map((device) => device.noise)) + 4,
    devices,
  }
})

export const cabinetById = new Map(cabinetAssets.map((cabinet) => [cabinet.id, cabinet]))
export const deviceById = new Map(cabinetAssets.flatMap((cabinet) => cabinet.devices).map((device) => [device.id, device]))
