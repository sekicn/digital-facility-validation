export function mountToolbar(element: HTMLElement) {
  if ('focusGroup' in HTMLElement.prototype) return () => {}
  const items = () => Array.from(element.querySelectorAll<HTMLElement>('button:not(:disabled), summary'))
  function focusin(event: FocusEvent) {
    for (const item of items()) item.tabIndex = item === event.target ? 0 : -1
  }
  function keydown(event: KeyboardEvent) {
    const controls = items()
    const current = controls.indexOf(event.target as HTMLElement)
    if (current < 0) return
    const rtl = getComputedStyle(element).direction === 'rtl'
    const steps: Record<string, number> = {
      ArrowRight: rtl ? -1 : 1,
      ArrowLeft: rtl ? 1 : -1,
    }
    let next = current + (steps[event.key] ?? 0)
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = controls.length - 1
    if (!steps[event.key] && !['Home', 'End'].includes(event.key)) return
    event.preventDefault()
    controls[(next + controls.length) % controls.length]?.focus()
  }
  for (const [index, item] of items().entries()) item.tabIndex = index ? -1 : 0
  element.addEventListener('focusin', focusin)
  element.addEventListener('keydown', keydown)
  return () => {
    element.removeEventListener('focusin', focusin)
    element.removeEventListener('keydown', keydown)
  }
}
