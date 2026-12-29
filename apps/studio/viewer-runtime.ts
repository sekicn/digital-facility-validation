import { unavailable, type Readings } from '../../packages/data-contract/index.ts'
import type { Manifest } from '../../packages/scene-contract/index.ts'
import { disconnectReadings, refreshReadings } from './readings.ts'
import { createViewerQuery } from './viewer-query.ts'

export interface ViewerRuntimeState {
  doc?: Manifest
  values: Readings
  selected: string
  message: string
}

interface ViewerStream {
  onerror: ((event: Event) => void) | null
  addEventListener(type: 'snapshot' | 'delta', listener: (event: MessageEvent) => void): void
  close(): void
}

export function createViewerRuntime(options: {
  api: (path: string, method?: 'GET' | 'POST', body?: unknown) => Promise<any>
  fetch: (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>
  stream: (url: string) => ViewerStream
  now: () => number
  setTimeout: (callback: () => void, delay: number) => unknown
  clearTimeout: (handle: unknown) => void
  consumeToken?: () => void
  onDisconnect?: () => void
  adapter?: {
    manifest: (id: string) => Promise<Manifest>
    stream: (prefix: string) => string
    readings: (readings: Readings, doc: Manifest) => Readings
  }
  onUpdate: (state: ViewerRuntimeState) => void
}) {
  let state: ViewerRuntimeState = { values: {}, selected: '', message: '正在打开只读发布…' }
  let stream: ViewerStream | undefined
  let retry: unknown
  let disposed = false
  let generation = 0
  let attempt = 0
  let isOffline = false

  function emit() {
    options.onUpdate({ ...state })
  }
  function patch(next: Partial<ViewerRuntimeState>) {
    state = { ...state, ...next }
    emit()
  }
  function current(expected: number) {
    return !disposed && expected === generation
  }
  function stopStream() {
    stream?.close()
    stream = undefined
    if (retry !== undefined) options.clearTimeout(retry)
    retry = undefined
  }
  function firstSelection(doc: Manifest) {
    const query = createViewerQuery(doc)
    return (query.sceneObjects.find(node => query.bindingId(node)) ?? query.sceneObjects[0])?.id ?? ''
  }
  function projectReadings(data: Readings, doc?: Manifest) {
    return options.adapter && doc ? options.adapter.readings(data, doc) : data
  }
  function subscribe(prefix: string, expected: number) {
    stopStream()
    if (!current(expected)) return
    if (!attempt) patch({ message: '正在同步读数', values: {} })
    const events = options.stream(options.adapter?.stream(prefix) ?? '/api/' + prefix + 'telemetry')
    stream = events
    let sequence = 0
    events.addEventListener('snapshot', event => {
      sequence = Number(event.lastEventId)
      if (!current(expected) || events !== stream) return
      patch({ values: refreshReadings(projectReadings(JSON.parse(event.data), state.doc), options.now()), message: '通道已连接' })
      attempt = 0
    })
    events.addEventListener('delta', event => {
      if (!current(expected) || events !== stream) return
      if (Number(event.lastEventId) !== sequence + 1) {
        subscribe(prefix, expected)
        return
      }
      sequence++
      patch({ values: refreshReadings({ ...state.values, ...projectReadings(JSON.parse(event.data), state.doc) }, options.now()) })
    })
    events.onerror = async () => {
      events.close()
      if (!current(expected) || events !== stream) return
      stream = undefined
      if (options.onDisconnect) {
        patch({ doc: undefined, values: {}, selected: '', message: '连接中断' })
        return options.onDisconnect()
      }
      const disconnected = disconnectReadings(state.values)
      const ids = state.doc && 'multiScene' in state.doc ? Object.keys(state.doc.cards) :
        (state.doc?.nodes ?? []).map(node => node.id)
      patch({
        message: '连接中断，正在重试',
        values: Object.fromEntries(ids.map(id => [id, disconnected[id] ?? unavailable('offline')])),
      })
      try {
        const response = await options.fetch('/api/' + prefix + 'manifest')
        if (!current(expected)) return
        if ([401, 403].includes(response.status)) {
          patch({ doc: undefined, values: {}, selected: '', message: '访问已失效，请检查分享权限或重新打开链接' })
          return
        }
      } catch {
      }
      if (current(expected)) {
        retry = options.setTimeout(() => {
          retry = undefined
          subscribe(prefix, expected)
        }, Math.min(30000, 1000 * 2 ** attempt++))
      }
    }
  }

  async function open({ id, preview = false, offline = false, token = '', work = false, terminal = false }: {
    id: string
    preview?: boolean
    offline?: boolean
    token?: string
    work?: boolean
    terminal?: boolean
  }) {
    if (disposed) return undefined
    const expected = ++generation
    stopStream()
    attempt = 0
    isOffline = offline
    state = { doc: undefined, values: {}, selected: '', message: offline ? '正在打开离线快照…' : '正在打开只读发布…' }
    emit()
    const prefix = (terminal ? 'terminals/' : work ? 'work-releases/' : preview ? 'manage/previews/' : 'releases/') + encodeURIComponent(id) + '/'
    if (offline) {
      try {
        const [manifestResponse, telemetryResponse] = await Promise.all([
          options.fetch('release/manifest.json'),
          options.fetch('release/telemetry.json'),
        ])
        if (!manifestResponse.ok || !telemetryResponse.ok) throw Error('missing')
        const [doc, readings] = await Promise.all([manifestResponse.json(), telemetryResponse.json()])
        if (!current(expected)) return expected
        patch({
          doc,
          values: refreshReadings(readings, options.now(), true),
          selected: firstSelection(doc),
          message: '离线快照 · 非实时',
        })
      } catch {
        if (current(expected)) patch({ message: '离线包缺少清单或读数' })
      }
      return expected
    }
    if (!preview) options.consumeToken?.()
    try {
      if (token) await options.api(prefix + 'session', 'POST', { token })
      const doc = options.adapter ? await options.adapter.manifest(id) : await options.api(prefix + 'manifest') as Manifest
      if (!current(expected)) return expected
      patch({ doc, selected: firstSelection(doc) })
      subscribe(prefix, expected)
    } catch {
      if (current(expected)) {
        patch({ doc: undefined, values: {}, selected: '', message: '无法打开，请检查网络与分享权限' })
        options.onDisconnect?.()
      }
    }
    return expected
  }

  return {
    open,
    revoke() {
      generation++
      stopStream()
      patch({ doc: undefined, values: {}, selected: '', message: '访问已失效，请检查分享权限或重新打开链接' })
    },
    select(id: string, expected = generation) {
      if (!current(expected) || !state.doc) return
      patch({ selected: id })
    },
    tick() {
      if (disposed || isOffline) return
      patch({ values: refreshReadings(state.values, options.now()) })
    },
    dispose() {
      if (disposed) return
      disposed = true
      generation++
      stopStream()
      state = { values: {}, selected: '', message: '' }
    },
  }
}
