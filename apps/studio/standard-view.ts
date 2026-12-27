export type StandardViewKind = 'top' | 'front' | 'side' | 'iso'
export type ViewVector = [number, number, number]

export interface StandardViewBounds {
  min: ViewVector
  max: ViewVector
}

export interface StandardCameraView {
  eye: ViewVector
  target: ViewVector
  fallback: boolean
}

export function cameraForStandardView(
  kind: StandardViewKind,
  bounds: StandardViewBounds | null,
  aspect = 1,
  fov = 42,
): StandardCameraView {
  if (!['top', 'front', 'side', 'iso'].includes(kind)) throw Error('未知标准视角')
  if (bounds && (![...bounds.min, ...bounds.max].every(Number.isFinite) || bounds.min.some((value, index) => value > bounds.max[index])))
    throw Error('场景范围数值无效')
  const safeBounds = bounds ?? { min: [-1, -1, -1] as ViewVector, max: [1, 1, 1] as ViewVector }
  const target = safeBounds.min.map((value, index) => (value + safeBounds.max[index]) / 2) as ViewVector
  const size = safeBounds.max.map((value, index) => value - safeBounds.min[index]) as ViewVector
  const radius = Math.max(1, Math.hypot(...size) / 2)
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const safeFov = Number.isFinite(fov) && fov > 0 && fov < 180 ? fov : 42
  const vertical = safeFov * Math.PI / 360
  const horizontal = Math.atan(Math.tan(vertical) * safeAspect)
  const distance = radius / Math.sin(Math.min(vertical, horizontal)) * 1.2
  let offset: ViewVector
  if (kind === 'top') offset = [0, distance, Math.max(0.001, distance * 0.001)]
  else if (kind === 'front') offset = [0, 0, distance]
  else if (kind === 'side') offset = [distance, 0, 0]
  else {
    const direction: ViewVector = [1, 0.8, 1]
    const length = Math.hypot(...direction)
    offset = direction.map(value => value / length * distance) as ViewVector
  }
  return {
    eye: target.map((value, index) => value + offset[index]) as ViewVector,
    target,
    fallback: !bounds,
  }
}
