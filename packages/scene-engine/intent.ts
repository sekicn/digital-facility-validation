export type GestureKind = 'single' | 'double' | 'drag' | 'disabled'

export function pointerGesture({ button, distance, enabled }: { button: number; distance: number; enabled: boolean }): GestureKind {
  if (!enabled || button !== 0) return 'disabled'
  return distance < 4 ? 'single' : 'drag'
}

export function classicSelectionIntent({ gesture, id, additive = false, enabled = true, autoFocus = true }: {
  gesture: GestureKind
  id: string
  additive?: boolean
  enabled?: boolean
  autoFocus?: boolean
}): { select?: { id: string; additive: boolean }; focus?: string } {
  if (!id || !enabled || gesture === 'drag' || gesture === 'disabled') return {}
  if (gesture === 'single') return { select: { id, additive } }
  if (gesture === 'double' && autoFocus) return { focus: id }
  return {}
}
