/** Android's Back closes one actually open layer. Never guess from DOM order
 * when a dialog/popover mounted earlier was brought to the top later. */
const DIALOG = 'dialog[open]'
const FALLBACK_POP = '.pop[data-popover-open="true"]'
const FLOATS = '.float-panel[data-popover-open="true"], .quick-say[data-open="true"]'
const CLOSE_IN_FLOAT = 'button[aria-label="关闭弹幕设置"],button[aria-label="关闭礼物面板"],button[aria-label="收起快捷发弹幕"]'
const FALLBACK_EVENT = 'fy1-android-back'
const trackers = new WeakMap<Document, { rank: WeakMap<Element, number>; flush: () => void }>()

export function trackAndroidPlayerLayers(doc: Document): void {
  if (trackers.has(doc)) return
  const rank = new WeakMap<Element, number>()
  let next = 0
  const mark = (el: Element) => rank.set(el, ++next)
  doc.addEventListener('beforetoggle', event => {
    const el = event.target
    if (el instanceof Element && el.matches('dialog, .pop') && (event as ToggleEvent).newState === 'open') mark(el)
  }, true)
  const read = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        const el = record.target
        if (el instanceof Element && (record.oldValue === null || record.oldValue === 'false')
          && el.matches(DIALOG + ',' + FALLBACK_POP + ',' + FLOATS)) mark(el)
        continue
      }
      for (const el of record.addedNodes) {
        if (!(el instanceof Element)) continue
        const selector = DIALOG + ',' + FALLBACK_POP + ',' + FLOATS
        for (const added of [el, ...(el.childElementCount ? el.querySelectorAll(selector) : [])]) {
          if (added.matches(selector) && !rank.has(added)) mark(added)
        }
      }
    }
  }
  const observer = new MutationObserver(read)
  observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeOldValue: true,
    attributeFilter: ['open', 'data-popover-open', 'data-open'] })
  trackers.set(doc, { rank, flush: () => read(observer.takeRecords()) })
}

function available(el: HTMLElement): boolean {
  return !el.closest('[inert], [hidden], [aria-hidden="true"]') && el.getClientRects().length !== 0
}

function click(el: HTMLButtonElement | null): boolean {
  if (!el || el.disabled || !available(el)) return false
  el.click()
  return true
}

function backEvent(el: Element): boolean {
  return !el.dispatchEvent(new Event(FALLBACK_EVENT, { cancelable: true }))
}

export function closeAndroidPlayerLayer(doc: Document, nativeFullscreen = false): boolean {
  const tracker = trackers.get(doc)
  tracker?.flush()
  const top = <T extends HTMLElement>(scope: ParentNode, selector: string): T | undefined => {
    let result: T | undefined, latest = -1
    for (const el of scope.querySelectorAll<T>(selector)) {
      if (!available(el)) continue
      const order = tracker?.rank.get(el) ?? 0
      if (order >= latest) { latest = order; result = el }
    }
    return result
  }
  const modal = top<HTMLDialogElement>(doc, DIALOG)
  const scope = modal ?? doc
  const native = typeof doc.documentElement.hidePopover === 'function'
  const menu = top<HTMLElement>(scope, native ? '.pop:popover-open' : FALLBACK_POP)
  if (menu) {
    if (native) menu.hidePopover()
    else if (!backEvent(menu)) click(menu.querySelector('button[aria-label="关闭播放工具"]'))
    return true
  }
  if (modal) {
    if (backEvent(modal)) return true
    if (typeof modal.requestClose === 'function') modal.requestClose()
    else if (modal.dispatchEvent(new Event('cancel', { cancelable: true }))) modal.close()
    return true
  }
  const float = top<HTMLElement>(doc, FLOATS)
  if (float) {
    const close = float.querySelector<HTMLButtonElement>(CLOSE_IN_FLOAT)
    if (close) { click(close); return true }
  }
  // Back should close the composer/drawer, not the full-screen container.
  if (click(doc.querySelector('.studio[data-chat="open"] .drawer button[aria-label="收起弹幕"]'))) return true
  if (click(doc.querySelector('button[data-tour-back]')) || click(doc.querySelector('button.onboarding-skip'))) return true
  if (click(doc.querySelector('.studio .stats-hud .stats-hud-close'))) return true
  // The native custom view owns its own transition back to windowed playback.
  if (nativeFullscreen) return false
  if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
    void doc.exitFullscreen().catch(() => {})
    return true
  }
  // On Android Intake is home, not a sheet to dismiss via its forward button.
  // Only a second Back from home should reach the native exit confirmation.
  const studio = doc.querySelector('.studio')
  if (studio?.matches('[data-intake="open"]')) {
    return click(studio.querySelector('.intake .direct-toggle[aria-expanded="true"]'))
  }
  return !!studio && backEvent(studio)
}
