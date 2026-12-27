export interface ReleaseMetadata {
  revoked: number
  expires?: number | null
}

export type ReleaseState = 'valid' | 'expired' | 'revoked' | 'unknown'

interface ReleaseClockDriver {
  now: () => number
  setTimeout: (callback: () => void, delay: number) => unknown
  clearTimeout: (handle: unknown) => void
}

function validExpiry(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && !Number.isNaN(new Date(value).getTime())
}

export function getReleaseState(release: ReleaseMetadata, now: number): ReleaseState {
  if (release.revoked) return 'revoked'
  if (!validExpiry(release.expires) || !Number.isFinite(now)) return 'unknown'
  return release.expires <= now ? 'expired' : 'valid'
}

export function createReleaseClock(
  driver: ReleaseClockDriver,
  onUpdate: (now: number) => void,
) {
  let releases: readonly ReleaseMetadata[] = []
  let timer: unknown
  let scheduled = false
  let disposed = false

  function clear() {
    if (!scheduled) return
    driver.clearTimeout(timer)
    scheduled = false
    timer = undefined
  }

  function refresh() {
    if (disposed) return
    clear()
    const now = driver.now()
    onUpdate(now)
    let next: number | undefined
    for (const release of releases) {
      if (release.revoked || !validExpiry(release.expires) || release.expires <= now) continue
      if (next === undefined || release.expires < next) next = release.expires
    }
    if (next === undefined) return
    scheduled = true
    timer = driver.setTimeout(refresh, next - now)
  }

  return {
    update(nextReleases: readonly ReleaseMetadata[]) {
      releases = [...nextReleases]
      refresh()
    },
    refresh,
    dispose() {
      disposed = true
      clear()
    },
  }
}
