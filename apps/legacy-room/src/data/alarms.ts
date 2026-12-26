import type { CabinetAlarm } from '../types'

export const cabinetAlarms: CabinetAlarm[] = [
  {
    id: 'ALM-T-001',
    cabinetId: 'A-03',
    type: 'temperature',
    severity: 'critical',
    title: '温度越限',
    description: '计算服务器进风温度超过严重阈值 35°C',
    occurredAt: '10:24:18',
    reading: '39.2°C / 阈值 35°C',
  },
  {
    id: 'ALM-O-002',
    cabinetId: 'A-05',
    type: 'offline',
    severity: 'critical',
    title: '设备离线',
    description: '柜内采集单元心跳中断，设备通信不可用',
    occurredAt: '10:22:06',
    reading: '通信中断 / 持续 08:42',
  },
  {
    id: 'ALM-T-003',
    cabinetId: 'B-04',
    type: 'temperature',
    severity: 'warning',
    title: '温度偏高',
    description: '存储节点区域温度超过注意阈值 32°C',
    occurredAt: '10:18:42',
    reading: '34.6°C / 阈值 32°C',
  },
  {
    id: 'ALM-O-004',
    cabinetId: 'B-06',
    type: 'offline',
    severity: 'critical',
    title: '设备离线',
    description: '柜内采集单元心跳中断，设备通信不可用',
    occurredAt: '10:12:35',
    reading: '通信中断 / 持续 18:13',
  },
]
