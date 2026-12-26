import type { NetworkLink } from '../types'

export const networkLinks: NetworkLink[] = [
  { id: 'LNK-001', sourceDeviceId: 'A-01-SW', targetDeviceId: 'B-01-SW', bandwidth: '20 Gb/s', state: 'normal' },
  { id: 'LNK-002', sourceDeviceId: 'A-02-SW', targetDeviceId: 'B-02-SW', bandwidth: '20 Gb/s', state: 'normal' },
  { id: 'LNK-003', sourceDeviceId: 'A-03-SW', targetDeviceId: 'B-03-SW', bandwidth: '10 Gb/s', state: 'normal' },
  { id: 'LNK-004', sourceDeviceId: 'A-04-SW', targetDeviceId: 'B-04-SW', bandwidth: '10 Gb/s', state: 'fault' },
  { id: 'LNK-005', sourceDeviceId: 'A-05-SW', targetDeviceId: 'B-05-SW', bandwidth: '—', state: 'offline' },
  { id: 'LNK-006', sourceDeviceId: 'A-06-SW', targetDeviceId: 'B-06-SW', bandwidth: '—', state: 'offline' },
  { id: 'LNK-007', sourceDeviceId: 'A-03-SV', targetDeviceId: 'A-03-SW', bandwidth: '10 Gb/s', state: 'fault' },
  { id: 'LNK-008', sourceDeviceId: 'B-04-ST', targetDeviceId: 'B-04-SW', bandwidth: '10 Gb/s', state: 'fault' },
]
