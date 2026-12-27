import type { Quality, Reading } from '../../packages/data-contract/index.ts'

export interface DeviceLedgerRow {
  id: string
  name: string
  path: string
  alias: string
  bound: boolean
  label: string
  value: string
  quality: Quality
  status: Reading['status']
  receivedAt: string | null
  attention: boolean
}

export interface DeviceLedgerFilters {
  query: string
  binding: 'all' | 'bound' | 'unbound'
  quality: 'all' | 'live' | 'stale' | 'offline' | 'no_data' | 'error' | 'unauthorized' | 'attention'
}

export function filterDeviceLedger(rows: readonly DeviceLedgerRow[], filters: DeviceLedgerFilters) {
  const query = filters.query.trim().toLowerCase()
  return rows.filter(row => {
    if (filters.binding === 'bound' && !row.bound) return false
    if (filters.binding === 'unbound' && row.bound) return false
    if (filters.quality === 'attention' && !row.attention) return false
    if (!['all', 'attention'].includes(filters.quality) && row.quality !== filters.quality) return false
    return !query || [row.name, row.path, row.alias, row.label].some(value => value.toLowerCase().includes(query))
  })
}

export function summarizeDeviceLedger(scopeRows: readonly DeviceLedgerRow[], filteredRows: readonly DeviceLedgerRow[]) {
  return {
    scopeTotal: scopeRows.length,
    shown: filteredRows.length,
    bound: filteredRows.filter(row => row.bound).length,
    unbound: filteredRows.filter(row => !row.bound).length,
    attention: filteredRows.filter(row => row.attention).length,
  }
}

export function ledgerReadingValue(reading: Pick<Reading, 'value'>, unit: string, precision?: number) {
  if (reading.value === null || (typeof reading.value === 'number' && !Number.isFinite(reading.value))) return '—'
  const value = typeof reading.value === 'number' && precision !== undefined ? reading.value.toFixed(precision) : String(reading.value)
  return [value, unit].filter(Boolean).join(' ')
}

export function formatLedgerTime(value: string | null) {
  if (!value) return '尚无接收记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '时间无效' : date.toLocaleString('zh-CN', { hour12: false })
}
