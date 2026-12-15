import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { OnboardingStep } from './onboardingSteps'
import './onboarding.css'

export interface SpotlightRect {
  top: number
  left: number
  width: number
  height: number
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function findOpenDialogByLabel(label: string | undefined): HTMLDialogElement | null {
  if (!label || typeof document === 'undefined') return null
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
  for (const dialog of dialogs) {
    if (dialog.getAttribute('aria-label') === label) return dialog
  }
  return null
}

function hasBlockingNativeDialog(allowedDialogLabel?: string): boolean {
  if (typeof document === 'undefined') return false
  if (document.querySelector('[role="alertdialog"]') !== null) return true
  const dialogs = document.querySelectorAll('dialog[open]')
  for (const dialog of dialogs) {
    if (allowedDialogLabel && dialog.getAttribute('aria-label') === allowedDialogLabel) continue
    return true
  }
  return false
}

function readTitlebarBottom(): number {
  if (typeof document === 'undefined') return 0
  const bar = document.querySelector<HTMLElement>('.titlebar')
  if (!bar) return 0
  const rect = bar.getBoundingClientRect()
  return rect.height > 0 ? Math.max(0, Math.round(rect.bottom)) : 0
}

function isElementVisibleForTour(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.closest('[hidden], [inert]')) return false
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  const opacity = Number.parseFloat(style.opacity)
  if (Number.isFinite(opacity) && opacity <= 0.05) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function resolveTourTarget(selectors: readonly string[]): HTMLElement | null {
  if (typeof document === 'undefined') return null
  for (const selector of selectors) {
    const candidates = document.querySelectorAll<HTMLElement>(selector)
    for (const candidate of candidates) {
      if (!isElementVisibleForTour(candidate)) continue
      // Highlight the whole discovery group where it fits. A short
      // landscape viewport only has room for the target in the last row.
      if (candidate.matches('.intake-history, [data-tour="intake-schedule"]') &&
          document.documentElement.dataset.fy1Android === 'true' && window.innerHeight >= 600) {
        const group = candidate.closest<HTMLElement>('.intake-actions')
        if (group && group.offsetHeight + 240 <= window.innerHeight) return group
      }
      return candidate
    }
  }
  return null
}

function collectFocusables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []
  const list: HTMLElement[] = []
  if (container.matches(FOCUSABLE_SELECTOR) && isElementVisibleForTour(container)) {
    list.push(container)
  }
  for (const node of container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
    if (isElementVisibleForTour(node) && !list.includes(node)) {
      list.push(node)
    }
  }
  return list
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

// On short phones neither the field nor history necessarily starts on screen.
// Move only the intake pane, and only on a new step or rotation. The rest
// of the page (including the bottom dock) must not move under the finger.
function revealMobileTarget(target: HTMLElement | null): void {
  const pane = target?.closest<HTMLElement>('.android-intake-scroll')
  if (!target || !pane) return
  const rect = target.getBoundingClientRect()
  const view = pane.getBoundingClientRect()
  if (window.innerHeight < 600 || rect.top < view.top + 6 || rect.bottom > view.bottom - 6) {
    // The final history row cannot scroll to the top on a short phone.
    // Dock that row near the pane's bottom so the card fits above it.
    const delta = target.matches('.intake-history, [data-tour="intake-schedule"]')
      ? rect.bottom - view.bottom + 8 : rect.top - view.top - 12
    pane.scrollTop += Math.round(delta)
  }
}

function mobileCardPosition(hole: SpotlightRect, width: number, height: number, vw: number, vh: number) {
  const margin = 10, gap = 10
  const above = hole.top - gap - margin
  const below = vh - (hole.top + hole.height) - gap - margin
  const after = hole.left + hole.width + gap
  // Use the opposite column on a wide device rather than covering the next
  // row of the source form. Keep both edges visible when rotating the device.
  if (vw - margin >= after + width || hole.left >= margin + gap + width) {
    const left = vw - margin >= after + width ? after : hole.left - gap - width
    return { left, top: clamp(hole.top + (hole.height - height) / 2, margin, vh - height - margin) }
  }
  const left = clamp(hole.left + (hole.width - width) / 2, margin, vw - width - margin)
  const maxHeight = Math.max(0, above, below)
  return { left, top: above > below ? hole.top - gap - Math.min(height, maxHeight) : hole.top + hole.height + gap, maxHeight }
}

function computeCardPosition(
  hole: SpotlightRect | null,
  cardWidth: number,
  cardHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  topBound: number,
): { top: number; left: number } | null {
  if (!hole) return null
  const margin = 16
  const gap = 14
  const minTop = topBound + 12
  const maxTop = viewportHeight - cardHeight - margin
  const maxLeft = viewportWidth - cardWidth - margin
  const holeBottom = hole.top + hole.height
  const holeRight = hole.left + hole.width
  const centeredLeft = clamp(hole.left + (hole.width - cardWidth) / 2, margin, maxLeft)
  const centeredTop = clamp(hole.top + (hole.height - cardHeight) / 2, minTop, maxTop)

  // Prefer bottom -> top -> right -> left based on real clearance.
  if (viewportHeight - holeBottom - margin >= cardHeight + gap) {
    return { top: holeBottom + gap, left: centeredLeft }
  }
  if (hole.top - minTop >= cardHeight + gap) {
    return { top: hole.top - cardHeight - gap, left: centeredLeft }
  }
  if (viewportWidth - holeRight - margin >= cardWidth + gap) {
    return { top: centeredTop, left: holeRight + gap }
  }
  if (hole.left - margin >= cardWidth + gap) {
    return { top: centeredTop, left: hole.left - cardWidth - gap }
  }

  // Fallback: place on whichever vertical side has more space, clamped inside viewport.
  const spaceBelow = viewportHeight - holeBottom
  const spaceAbove = hole.top - minTop
  const top = spaceBelow >= spaceAbove
    ? clamp(holeBottom + gap, minTop, maxTop)
    : clamp(hole.top - cardHeight - gap, minTop, maxTop)
  return { top, left: centeredLeft }
}

export function OnboardingTour({
  step,
  stepIndex,
  totalSteps,
  stepToken,
  canGoBack,
  paused = false,
  useNoRoleFallback = false,
  onPrev,
  onNext,
  onSkip,
  onInteractiveAction,
}: {
  step: OnboardingStep | null
  stepIndex: number
  totalSteps: number
  stepToken: number
  canGoBack: boolean
  paused?: boolean
  useNoRoleFallback?: boolean
  onPrev: () => void
  onNext: () => void
  onSkip: (info?: { fromEscape?: boolean; takingControl?: boolean }) => void
  onInteractiveAction?: (trigger: NonNullable<OnboardingStep['trigger']>, token: number) => void
}): React.ReactNode {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const nextBtnRef = useRef<HTMLButtonElement | null>(null)
  const targetRef = useRef<HTMLElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const wasActiveRef = useRef(false)
  const triggeredTokenRef = useRef<number>(-1)
  const [domModalOpen, setDomModalOpen] = useState<boolean>(() => hasBlockingNativeDialog(step?.dialogLabel))
  const [portalHost, setPortalHost] = useState<HTMLDialogElement | null>(() => findOpenDialogByLabel(step?.dialogLabel))
  const [geometry, setGeometry] = useState<{
    hole: SpotlightRect | null
    topBound: number
    vw: number
    vh: number
  }>({ hole: null, topBound: 0, vw: 1280, vh: 800 })
  const [cardSize, setCardSize] = useState({ width: 360, height: 190 })

  const active = step !== null && !paused && !domModalOpen && (!step.dialogLabel || portalHost !== null)
  const mobile = step?.id.startsWith('android-') === true
  const selectors = step
    ? (useNoRoleFallback && step.fallbackTargetsWhenNoRole?.length ? step.fallbackTargetsWhenNoRole : step.targets)
    : []
  const selectorKey = selectors.join('|')

  // Track native <dialog open> (e.g. StartupUpdatePrompt, ScheduleSheet, SettingsSheet) and portal target.
  useEffect(() => {
    if (!step) {
      setDomModalOpen(false)
      setPortalHost(null)
      return
    }
    const allowed = step.dialogLabel
    const sync = (): void => {
      setDomModalOpen(hasBlockingNativeDialog(allowed))
      setPortalHost(findOpenDialogByLabel(allowed))
    }
    sync()
    if (typeof MutationObserver === 'undefined' || !document.body) return
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'role', 'aria-label'],
    })
    return () => observer.disconnect()
  }, [step])

  // Measure target rect and stay aligned across chrome transitions and resizes.
  const measure = useCallback(() => {
    if (!active || !step) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const topBound = readTitlebarBottom()
    const target = resolveTourTarget(selectors)
    targetRef.current = target
    const pane = mobile ? target?.closest('.android-intake-scroll')?.getBoundingClientRect() : null
    const bounds = target?.getBoundingClientRect()
    if (!target || !bounds || (pane && (bounds.top < pane.top || bounds.bottom > pane.bottom))) {
      setGeometry(prev => (prev.hole === null && prev.topBound === topBound && prev.vw === vw && prev.vh === vh
        ? prev
        : { hole: null, topBound, vw, vh }))
      return
    }
    const raw = bounds
    if (portalHost) {
      const hostRect = portalHost.getBoundingClientRect()
      const topInset = step.floatingPlacement === 'dialog-banner' ? 8 : 48
      const bottomInset = step.floatingPlacement === 'dialog-banner' ? 8 : 36
      if (hostRect.width > 0 && hostRect.height > 0 && (raw.bottom <= hostRect.top + topInset || raw.top >= hostRect.bottom - bottomInset)) {
        setGeometry(prev => (prev.hole === null && prev.topBound === topBound && prev.vw === vw && prev.vh === vh
          ? prev
          : { hole: null, topBound, vw, vh }))
        return
      }
    }
    const pad = mobile ? 4 : 8
    const left = clamp(Math.floor(raw.left - pad), 4, vw - 4)
    const top = clamp(Math.floor(raw.top - pad), topBound + 2, vh - 4)
    const right = clamp(Math.ceil(raw.right + pad), left + 12, vw - 4)
    const bottom = clamp(Math.ceil(raw.bottom + pad), top + 12, vh - 4)
    const nextHole: SpotlightRect = {
      left,
      top,
      width: Math.max(12, right - left),
      height: Math.max(12, bottom - top),
    }
    setGeometry(prev => (
      prev.hole
      && prev.hole.left === nextHole.left
      && prev.hole.top === nextHole.top
      && prev.hole.width === nextHole.width
      && prev.hole.height === nextHole.height
      && prev.topBound === topBound
      && prev.vw === vw
      && prev.vh === vh
        ? prev
        : { hole: nextHole, topBound, vw, vh }
    ))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, step, selectorKey, mobile])

  useLayoutEffect(() => {
    if (!active) {
      targetRef.current = null
      return
    }
    function align(): void {
      if (mobile) revealMobileTarget(resolveTourTarget(selectors))
      measure()
    }
    align()
    // Re-measure briefly while topbar/dock opacity or transform transitions settle.
    let rafId = 0
    const started = performance.now()
    const tick = (): void => {
      measure()
      if (performance.now() - started < 360) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)

    const onViewportChange = (): void => measure()
    window.addEventListener('resize', align)
    window.addEventListener('scroll', onViewportChange, true)

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(align)
      const pane = mobile ? targetRef.current?.closest('.android-intake-scroll') : null
      if (pane) resizeObserver.observe(pane)
      if (targetRef.current) resizeObserver.observe(targetRef.current)
      if (portalHost) resizeObserver.observe(portalHost)
      if (document.body) resizeObserver.observe(document.body)
    }

    // Inside an async dialog (e.g. 赛程 loading matches), re-measure when match stream buttons arrive.
    let mutationObserver: MutationObserver | null = null
    if (portalHost && typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => measure())
      mutationObserver.observe(portalHost, { childList: true, subtree: true })
    }

    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', align)
      window.removeEventListener('scroll', onViewportChange, true)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, measure, portalHost, stepToken, mobile, selectorKey])

  // Measure coachmark card size for accurate placement clamping.
  useLayoutEffect(() => {
    if (!active || !cardRef.current) return
    const updateCard = (): void => {
      const node = cardRef.current
      if (!node) return
      const rect = node.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setCardSize(prev => (Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
          ? prev
          : { width: rect.width, height: rect.height }))
      }
    }
    updateCard()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateCard)
    observer.observe(cardRef.current)
    return () => observer.disconnect()
  }, [active, step?.id, step?.body])

  // Focus entry & restoration.
  useEffect(() => {
    if (active && !wasActiveRef.current) {
      wasActiveRef.current = true
      const current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      previousFocusRef.current = current
    } else if (!active && wasActiveRef.current) {
      wasActiveRef.current = false
      const prev = previousFocusRef.current
      previousFocusRef.current = null
      if (step === null && prev && prev.isConnected && !hasBlockingNativeDialog()) {
        try { prev.focus() } catch { /* Ignore unfocusable elements. */ }
      }
    }
  }, [active, step])

  // Do not consume the first touch, refocus a stale button or leave a card
  // over the keyboard when the viewer decides to act instead of reading.
  useEffect(() => {
    if (!active || !mobile) return
    const takeControl = (event: Event) => {
      const node = event.target
      if (!(node instanceof Element) || node.closest('.onboarding-layer, .intake-guide')) return
      if (!node.closest('input, textarea, button, select, a[href], [role="button"], [role="slider"], .theater-main')) return
      previousFocusRef.current = null
      onSkip({ takingControl: true })
    }
    document.addEventListener('click', takeControl, true)
    document.addEventListener('input', takeControl, true)
    return () => {
      document.removeEventListener('click', takeControl, true)
      document.removeEventListener('input', takeControl, true)
    }
  }, [active, mobile, onSkip])

  useEffect(() => {
    if (!active || !step) return
    if (step.floatingInDialog) return
    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // In interactive mode (Variant B), never steal focus if the user or Intake focused inside the target hole.
    if (step.interactive && current && targetRef.current?.contains(current)) return
    if (current && cardRef.current?.contains(current)) return
    const timer = window.setTimeout(() => {
      if (!cardRef.current) return
      const latest = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (step.interactive && latest && targetRef.current?.contains(latest)) return
      if (step.interactive) cardRef.current.focus()
      else (nextBtnRef.current ?? cardRef.current).focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [active, step, stepToken])

  // Capture-phase Escape ownership + Tab focus cycling.
  useEffect(() => {
    if (!active || !step) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasBlockingNativeDialog(step.dialogLabel)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.repeat) return
        onSkip({ fromEscape: true })
        return
      }
      if (event.key !== 'Tab' || step.floatingInDialog) return
      const targetCycle = step.interactive ? collectFocusables(targetRef.current) : []
      const cardCycle = collectFocusables(cardRef.current)
      const cycle = [...targetCycle, ...cardCycle]
      if (cycle.length === 0) return
      const current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const index = current ? cycle.indexOf(current) : -1
      event.preventDefault()
      if (index === -1) {
        ;(event.shiftKey ? cycle[cycle.length - 1] : cycle[0])?.focus()
        return
      }
      const nextIndex = (index + (event.shiftKey ? -1 : 1) + cycle.length) % cycle.length
      cycle[nextIndex]?.focus()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active, step, onSkip])

  // Variant B native DOM listeners for player-stage real actions (once-only per stepToken).
  useEffect(() => {
    if (!active || !step?.interactive || !step.trigger || !onInteractiveAction) return
    const trigger = step.trigger
    if (
      trigger === 'intake-slot'
      || trigger === 'intake-locked-input'
      || trigger === 'intake-schedule'
      || trigger === 'schedule-watch'
      || trigger === 'intake-submit-commentary'
      || trigger === 'player-camera'
      || trigger === 'camera-framing'
    ) return

    const fireOnce = (): void => {
      if (triggeredTokenRef.current === stepToken) return
      triggeredTokenRef.current = stepToken
      onInteractiveAction(trigger, stepToken)
    }

    const onClick = (event: MouseEvent): void => {
      const target = targetRef.current
      const el = event.target instanceof Element ? event.target : null
      if (!target || !el || !target.contains(el)) return
      if (trigger === 'player-settings') {
        const settingsBtn = el.closest('[data-tour="topbar-settings"]')
        if (settingsBtn) fireOnce()
        return
      }
      if (trigger === 'player-volume') {
        if (el.closest('.volume-mute:not(:disabled)')) fireOnce()
        return
      }
      if (trigger === 'player-align') {
        if (el.closest('button:not(:disabled)')) fireOnce()
        return
      }
      if (trigger === 'player-view') {
        if (el.closest('button:not(:disabled), [role="button"]')) fireOnce()
      }
    }

    const onNativeChange = (event: Event): void => {
      if (trigger !== 'player-volume') return
      const target = targetRef.current
      const el = event.target instanceof HTMLInputElement ? event.target : null
      if (!target || !el || el.type !== 'range' || el.disabled || !target.contains(el)) return
      fireOnce()
    }

    document.addEventListener('click', onClick, true)
    document.addEventListener('change', onNativeChange, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('change', onNativeChange, true)
    }
  }, [active, step, stepToken, onInteractiveAction])

  if (!active || !step) return null

  const { hole, topBound, vw, vh } = geometry
  const floating = Boolean(step.floatingInDialog)
  const banner = floating && step.floatingPlacement === 'dialog-banner'
  const cardPos = mobile && hole ? mobileCardPosition(hole, cardSize.width, cardSize.height, vw, vh)
    : floating ? null : computeCardPosition(hole, cardSize.width, cardSize.height, vw, vh, topBound)
  const isLast = stepIndex >= totalSteps - 1
  const nextLabel = step.nextLabel ?? (isLast ? '完成引导' : '下一步')

  const layer = (
    <div
      className={`onboarding-layer${floating ? ' is-floating' : ''}${banner ? ' is-dialog-banner' : ''}`}
      data-tour-active="true"
      data-tour-step={step.id}
    >
      {floating ? (
        hole && (
          <div
            className="onboarding-ring is-interactive"
            style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
            aria-hidden="true"
          />
        )
      ) : hole ? (
        <>
          <div
            className="onboarding-shade"
            style={{ top: topBound, left: 0, width: vw, height: Math.max(0, hole.top - topBound) }}
            aria-hidden="true"
          />
          <div
            className="onboarding-shade"
            style={{ top: hole.top, left: 0, width: Math.max(0, hole.left), height: hole.height }}
            aria-hidden="true"
          />
          <div
            className="onboarding-shade"
            style={{
              top: hole.top,
              left: hole.left + hole.width,
              width: Math.max(0, vw - (hole.left + hole.width)),
              height: hole.height,
            }}
            aria-hidden="true"
          />
          <div
            className="onboarding-shade"
            style={{
              top: hole.top + hole.height,
              left: 0,
              width: vw,
              height: Math.max(0, vh - (hole.top + hole.height)),
            }}
            aria-hidden="true"
          />
          {!step.interactive && (
            <div
              className="onboarding-shield"
              style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
              aria-hidden="true"
            />
          )}
          <div
            className={`onboarding-ring${step.interactive ? ' is-interactive' : ''}`}
            style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
            aria-hidden="true"
          />
        </>
      ) : (
        <div
          className="onboarding-shade"
          style={{ top: topBound, left: 0, width: vw, height: Math.max(0, vh - topBound) }}
          aria-hidden="true"
        />
      )}

      <section
        ref={cardRef}
        className={`onboarding-card${banner ? ' is-dialog-banner' : floating ? ' is-floating-corner' : cardPos ? '' : ' is-centered'}`}
        style={cardPos ?? undefined}
        role="region"
        aria-label={`新手引导：${step.title}`}
        tabIndex={-1}
      >
        {mobile ? (
          <div className="onboarding-copy" aria-live="polite" aria-atomic="true" key={step.id}>
            <div className="onboarding-head">
              <h2 className="onboarding-title">{step.title}</h2>
              <span className="onboarding-progress">{stepIndex + 1} / {totalSteps}</span>
            </div>
            <p className="onboarding-body">{step.body}</p>
          </div>
        ) : banner ? (
          <div className="onboarding-banner-main">
            <div className="onboarding-head">
              <span className="onboarding-meta">
                <span className="onboarding-dot" aria-hidden="true" />
                <span>新手引导</span>
                <span className="onboarding-progress">{stepIndex + 1} / {totalSteps}</span>
              </span>
              <h2 className="onboarding-title">{step.title}</h2>
            </div>
            <p className="onboarding-body">{step.body}</p>
          </div>
        ) : (
          <>
            <div className="onboarding-head">
              <span className="onboarding-meta">
                <span className="onboarding-dot" aria-hidden="true" />
                <span>新手引导</span>
                <span className="onboarding-progress">{stepIndex + 1} / {totalSteps}</span>
              </span>
            </div>

            <h2 className="onboarding-title">{step.title}</h2>
            <p className="onboarding-body">{step.body}</p>
            {step.actionHint && <p className="onboarding-action-hint">{step.actionHint}</p>}
          </>
        )}

        <div className="onboarding-foot">
          <button
            type="button"
            className="link-btn onboarding-skip"
            onClick={() => onSkip()}
          >
            跳过引导
          </button>
          <div className="onboarding-nav">
            {canGoBack && (
              <button type="button" className="btn-quiet small" data-tour-back="" onClick={onPrev}>
                上一步
              </button>
            )}
            <button
              ref={nextBtnRef}
              type="button"
              className="btn-solid small"
              onClick={onNext}
            >
              {nextLabel}
            </button>
          </div>
        </div>
      </section>
    </div>
  )

  return portalHost ? createPortal(layer, portalHost) : layer
}
