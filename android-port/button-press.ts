/**
 * In a scrolling WebView :active may only arrive with the synthetic mouse
 * click, well after touch-down. Give feedback on the actual pointer instead.
 * Never capture, cancel or synthesize input; scrolling still sends pointercancel.
 */
let held: { id: number; button: HTMLButtonElement } | undefined
const passive = { capture: true, passive: true } as const
function releaseButton(event?: PointerEvent): void {
  if (!held || (event && event.pointerId !== held.id)) return
  delete held.button.dataset.androidPress
  held = undefined
}

document.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || event.pointerType === 'mouse') return
  releaseButton()
  const button = event.target instanceof Element ? event.target.closest('button') : null
  if (!button || button.matches(':disabled,[aria-disabled=true],.favorite-handle')
    || !button.closest('.android-transport,.topbar,.sheet,.intake-body,.theater-empty,[data-config-dock]')) return
  held = { id: event.pointerId, button }
  button.dataset.androidPress = ''
}, passive)
document.addEventListener('pointerup', releaseButton, passive)
document.addEventListener('pointercancel', releaseButton, passive)
document.addEventListener('lostpointercapture', releaseButton, passive)
document.addEventListener('visibilitychange', () => releaseButton())
window.addEventListener('blur', () => releaseButton())
