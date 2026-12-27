export type StartupRoute = 'offline' | 'release' | 'work' | 'mobile' | 'editor'

export function startupRoute(search: string, mobile: boolean): StartupRoute {
  const params = new URLSearchParams(search)
  if (params.has('offline')) return 'offline'
  if (params.get('view')) return 'release'
  if (params.get('work')) return 'work'
  return mobile ? 'mobile' : 'editor'
}

export async function loadStartup<T>(
  load: () => Promise<T>,
  mount: (module: T) => void,
  onFailure: () => void,
): Promise<'ready' | 'failed'> {
  try {
    mount(await load())
    return 'ready'
  } catch {
    onFailure()
    return 'failed'
  }
}
