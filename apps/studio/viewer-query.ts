import { labels, matchedComparison, unavailable, type Reading, type Readings } from '../../packages/data-contract/index.ts'
import type { Manifest, Model } from '../../packages/scene-contract/index.ts'
import { visibleSceneNodes } from '../../packages/scene-contract/visibility.ts'
import { buildSpaces } from './spaces.ts'

export function formatViewerValue(value: number | string | boolean | null, precision?: number) {
  return typeof value === 'number' && precision !== undefined ? value.toFixed(precision) : value ?? '—'
}

export function viewerStatusLabel(reading: Reading) {
  if (reading.quality !== 'live' && reading.quality !== 'mock') return '未知'
  return reading.status === 'critical' ? '越限' : reading.status === 'warning' ? '告警' : reading.status === 'normal' ? '正常' : '未知'
}

export function viewerEventLabel(reading: Reading) {
  return ['warning', 'critical'].includes(reading.status) ? viewerStatusLabel(reading) : labels[reading.quality]
}

function needsAttention(value: Reading) {
  return ['warning', 'critical'].includes(value.status) ||
    ['stale', 'offline', 'error', 'unauthorized', 'no_data'].includes(value.quality)
}

function issueFor(value: Reading, field?: { label: string; unit: string; precision?: number }) {
  const unit = field?.unit ?? ''
  return {
    label: field?.label ?? '主指标',
    unit,
    precision: field?.precision,
    value,
    measurement: matchedComparison(value, unit, field?.precision) ||
      (value.value === null ? '—' : [formatViewerValue(value.value, field?.precision), unit].join(' ').trim()),
    cause: [viewerEventLabel(value), value.reason].filter(Boolean).join(' · '),
  }
}

function issuePriority(issue: ReturnType<typeof issueFor>) {
  return issue.value.status === 'critical' ? 2 : issue.value.status === 'warning' ? 1 : 0
}

export function createViewerQuery(doc?: Pick<Manifest, 'nodes' | 'cards'>) {
  const nodeLookup = new Map((doc?.nodes ?? []).map(node => [node.id, node]))
  const visibleNodes = visibleSceneNodes(doc?.nodes ?? [])
  const sceneObjects = visibleNodes.filter(node => node.kind !== 'group')
  const spaces = buildSpaces(visibleNodes)

  function bindingId(node?: Model) {
    if (!node || !doc) return null
    return node.bindingId ?? (node.inherit && node.parentId ? nodeLookup.get(node.parentId)?.bindingId : null) ?? null
  }
  function cardFor(node?: Model) {
    const id = bindingId(node)
    return id ? doc?.cards[id] : undefined
  }
  function readingFor(node: Model | undefined, values: Readings): Reading {
    if (!node || !bindingId(node)) return unavailable('unmapped')
    return values[node.id] ?? unavailable('loading')
  }
  function selection(id: string, values: Readings) {
    const item = doc?.nodes.find(node => node.id === id)
    return { item, card: cardFor(item), reading: readingFor(item, values) }
  }
  function groupPath(node: Model) {
    return spaces.path(node.id).map(group => group.name).join(' / ')
  }
  function inGroup(node: Model, id: string) {
    return !id || spaces.path(node.id).some(group => group.id === id)
  }
  function scope(id: string) {
    const group = id ? nodeLookup.get(id) : undefined
    return {
      label: group ? groupPath(group) : '全部空间',
      trail: spaces.path(id),
      children: spaces.children.get(id) ?? [],
      groups: spaces.groups,
    }
  }
  function attention(values: Readings) {
    const boundNodes = sceneObjects.filter(node => bindingId(node))
    const events = boundNodes.flatMap(node => {
      const primary = readingFor(node, values)
      const card = cardFor(node)
      const issues = needsAttention(primary) ? [issueFor(primary, card)] : []
      for (const [index, field] of (card?.fields ?? []).entries()) {
        const value = primary.fields?.[index] ?? (primary.quality === 'live' ? unavailable('no_data') : undefined)
        if (value && needsAttention(value)) issues.push(issueFor(value, field))
      }
      return issues.length ? [{ node, issues: issues.sort((a, b) => issuePriority(b) - issuePriority(a)) }] : []
    })
    return events.sort((a, b) => issuePriority(b.issues[0]) - issuePriority(a.issues[0]))
  }

  return { nodeLookup, visibleNodes, sceneObjects, spaces, bindingId, cardFor, readingFor, selection, groupPath, inGroup, scope, attention }
}
