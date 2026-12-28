export const DEFAULT_STORY_DWELL_SECONDS = 5
export const TERMINAL_IDLE_SECONDS = 10

export interface StoryStation {
  dwellSeconds?: number | null
}

export type StoryPlaybackStatus = 'idle' | 'playing' | 'paused' | 'completed'

export interface StoryPlaybackState {
  status: StoryPlaybackStatus
  index: number
  remainingMs: number
}

interface StoryClockDriver {
  now: () => number
  setTimeout: (callback: () => void, delay: number) => unknown
  clearTimeout: (handle: unknown) => void
}

interface StoryPlaybackCallbacks {
  onStation: (index: number) => void
  onState: (state: StoryPlaybackState) => void
}

// Terminal dwell starts on arrival. An interrupted move must never advance the next station.
export function createTerminalPlayback(
  driver: Pick<StoryClockDriver, 'setTimeout' | 'clearTimeout'>,
  stations: readonly StoryStation[],
  move: (index: number, arrived: () => void) => void,
) {
  let index = 0
  let timer: unknown
  let generation = 0
  let disposed = false

  function cancel() {
    generation++
    if (timer !== undefined) driver.clearTimeout(timer)
    timer = undefined
  }
  function play() {
    if (disposed || !stations.length) return
    cancel()
    const current = generation
    move(index, () => {
      if (current !== generation || stations.length === 1) return
      timer = driver.setTimeout(() => {
        index = (index + 1) % stations.length
        play()
      }, storyDwellSeconds(stations[index]) * 1000)
    })
  }
  return {
    start: play,
    interact(held: boolean) {
      if (disposed || !stations.length) return
      cancel()
      if (!held) timer = driver.setTimeout(play, TERMINAL_IDLE_SECONDS * 1000)
    },
    dispose() {
      disposed = true
      cancel()
    },
  }
}

export function storyDwellSeconds(station: StoryStation) {
  const value = station.dwellSeconds
  return Number.isInteger(value) && Number(value) >= 2 && Number(value) <= 60
    ? Number(value)
    : DEFAULT_STORY_DWELL_SECONDS
}

export function createStoryPlayback(driver: StoryClockDriver, callbacks: StoryPlaybackCallbacks) {
  let stations: readonly StoryStation[] = []
  let state: StoryPlaybackState = { status: 'idle', index: 0, remainingMs: 0 }
  let timer: unknown
  let scheduled = false
  let deadline = 0
  let disposed = false

  function clear() {
    if (!scheduled) return
    driver.clearTimeout(timer)
    scheduled = false
    timer = undefined
  }

  function emit() {
    callbacks.onState({ ...state })
  }

  function schedule() {
    clear()
    deadline = driver.now() + state.remainingMs
    scheduled = true
    timer = driver.setTimeout(advance, state.remainingMs)
  }

  function advance() {
    if (disposed || state.status !== 'playing') return
    clear()
    if (state.index >= stations.length - 1) {
      state = { ...state, status: 'completed', remainingMs: 0 }
      emit()
      return
    }
    const index = state.index + 1
    state = { status: 'playing', index, remainingMs: storyDwellSeconds(stations[index]) * 1000 }
    callbacks.onStation(index)
    emit()
    schedule()
  }

  return {
    start(nextStations: readonly StoryStation[], index = 0) {
      if (disposed || !nextStations[index]) return false
      clear()
      stations = [...nextStations]
      state = { status: 'playing', index, remainingMs: storyDwellSeconds(stations[index]) * 1000 }
      callbacks.onStation(index)
      emit()
      schedule()
      return true
    },
    pause() {
      if (disposed || state.status !== 'playing') return
      state = { ...state, status: 'paused', remainingMs: Math.max(0, deadline - driver.now()) }
      clear()
      emit()
    },
    resume() {
      if (disposed || state.status !== 'paused') return
      state = { ...state, status: 'playing' }
      emit()
      schedule()
    },
    go(index: number) {
      if (disposed || state.status === 'idle' || !stations[index]) return false
      clear()
      const status = state.status === 'completed' ? 'paused' : state.status
      state = { status, index, remainingMs: storyDwellSeconds(stations[index]) * 1000 }
      callbacks.onStation(index)
      emit()
      if (status === 'playing') schedule()
      return true
    },
    stop() {
      if (disposed) return
      clear()
      stations = []
      state = { status: 'idle', index: 0, remainingMs: 0 }
      emit()
    },
    dispose() {
      disposed = true
      clear()
      stations = []
      state = { status: 'idle', index: 0, remainingMs: 0 }
    },
  }
}
