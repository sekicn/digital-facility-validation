import { labels, type Reading } from '../../packages/data-contract/index.ts'
import { buildInspectionQueue } from './inspection.ts'

export interface InspectionCsvIssue {
  label: string
  unit: string
  precision?: number
  cause: string
  value: Reading
}

export interface InspectionCsvEvent {
  path: string
  name: string
  issues: InspectionCsvIssue[]
}

interface InspectionCsvInput {
  sceneName: string
  scope: string
  filter: string
  exportedAt: string
  events: InspectionCsvEvent[]
}

export function scopeInspectionEvents<T extends { node: { id: string }; issues: { value: Reading }[] }>(
  events: readonly T[],
  allowedIds: ReadonlySet<string>,
) {
  return buildInspectionQueue(events.filter(event => allowedIds.has(event.node.id)))
}

export function csvCell(value: string | number | boolean) {
  const text = String(value)
  const safe = typeof value === 'string' && /^\s*[=+\-@]/.test(text) ? "'" + text : text
  return '"' + safe.replace(/"/g, '""') + '"'
}

function snapshotTime(value: string | null, missing: string) {
  if (!value) return missing
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '时间无效' : date.toLocaleString('zh-CN', { hour12: false })
}

function snapshotValue(reading: Reading, precision?: number) {
  if (reading.value === null) return reading.quality === 'offline' ? '失联' : '无数据'
  if (typeof reading.value === 'number') {
    if (!Number.isFinite(reading.value)) return '无数据'
    return precision === undefined ? String(reading.value) : reading.value.toFixed(precision)
  }
  return String(reading.value)
}

function severity(reading: Reading) {
  return reading.status === 'critical' ? '严重' : reading.status === 'warning' ? '告警' : '数据异常'
}

export function createInspectionCsv(input: InspectionCsvInput) {
  const issueCount = input.events.reduce((total, event) => total + event.issues.length, 0)
  const rows: (string | number)[][] = [
    ['现场巡检快照（当前截面，非服务端确认或正式验收）'],
    ['场景', input.sceneName],
    ['空间范围', input.scope],
    ['筛选条件', input.filter],
    ['导出时间', snapshotTime(input.exportedAt, '时间缺失')],
    ['异常对象数', input.events.length],
    ['异常指标数', issueCount],
    ['说明', input.events.length ? '仅包含当前授权与当前范围的异常指标，未混入历史记录' : '当前范围无异常或数据质量异常，未混入历史记录'],
    [],
    ['空间路径', '对象', '指标', '严重度', '数据质量', '真实值', '单位', '采集时间', '接收时间', '原因'],
  ]
  for (const event of input.events) {
    for (const issue of event.issues) {
      rows.push([
        event.path || '未分组', event.name, issue.label, severity(issue.value), labels[issue.value.quality],
        snapshotValue(issue.value, issue.precision), issue.unit,
        snapshotTime(issue.value.observedAt, '无采集时间'),
        snapshotTime(issue.value.receivedAt, '无接收时间'), issue.cause,
      ])
    }
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function inspectionCsvFilename(sceneName: string, exportedAt: string) {
  const safe = sceneName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().replace(/\.+$/, '').replace(/^_+|_+$/g, '').slice(0, 60).trim() || '场景'
  const date = new Date(exportedAt)
  const pad = (value: number) => String(value).padStart(2, '0')
  const timestamp = Number.isNaN(date.getTime()) ? '时间未知' :
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `现场巡检快照_${safe}_${timestamp}.csv`
}
