/**
 * The first screen: one field, and under it the two sides. The viewer picks 画面 or 解说
 * first, then types into the field for that side; nothing is sorted by guessing from the
 * link. A bare room number asks for its platform as soon as it is typed, without waiting
 * for Enter.
 *
 * It steps aside as soon as a source presents a frame, and can always be skipped: settings, the
 * Douyu desk and a single source are all reachable from the player without both links.
 */

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { apiClient } from '../app/apiClient'
import { ANDROID_APP_NAME } from '../app/androidBrand'
import { lastSourceDisplayTitle, type LastSource } from '../app/lastSources'
import { useSession, useSessionSnapshot } from '../app/SessionContext'
import { EMPTY_DIRECT_DRAFT, hasDirectDraft, hasDirectOptions, parseDirectDraft, type DirectStreamDraft } from '../core/directStream'
import { douyinEntryUrl } from '../core/douyinEntry'
import { parseSourceInput } from '../core/mediaSources'
import { isRtmpScheme } from '../core/rtmpUrl'
import { savedRoomCanonicalKey, savedRoomKey } from '../core/savedRoomIdentity'
import { isGenericPlatformRoomLabel, sanitizeStreamerName } from '../core/streamerName'
import { SOURCE_ROLES, type SourceRole } from '../core/types'
import { DirectStreamFields } from './DirectStreamFields'
import { AndroidConfigDock, type AndroidConfigId } from './AndroidConfigDock'
import { AndroidSourceProgress } from './AndroidSourceProgress'
import androidLogo from '../../android-port/branding/zhy-dual-track.svg'
import './intakeMobile.css'
import { Icon } from './kit'
import { supportsMotion } from './motion'
import { useSavedRooms } from './savedRooms'
import { LoginOffer, PLATFORM_LABEL, ROLE_LABEL, SOURCE_HINT, SOURCE_KINDS, SourceIssue, parseRoomInput, sourceTitle, useSourceLoader, type RoomPlatform } from './sources'

const ROOM_PLATFORMS: RoomPlatform[] = ['douyu', 'bilibili', 'huya', 'douyin']

/** Memory only: never write unsubmitted links or custom headers to storage. */
export interface AndroidIntakeDraft {
  role: SourceRole
  text: string
  roomPlatform: RoomPlatform | null
  directDraft: DirectStreamDraft
  directOpen: boolean
}

export function Intake({
  onClose,
  initialDraft,
  onSchedule,
  onFavorites,
  onHistory,
  onSearch,
  onOpenSettings,
  onOpenAndroidConfig,
  mode = 'overlay',
  playerPresented = false,
  onOpenPlayer,
  temporarilyHidden = false,
  suppressEscape = false,
  tourLockInput = false,
  onTourLockedInputClick,
  onStartOnboarding,
  onRoleSelected,
  onSourceSubmitted,
}: {
  onClose: (draft?: AndroidIntakeDraft) => void
  initialDraft?: AndroidIntakeDraft
  /** Open 赛程, to pick the official broadcast by match. */
  onSchedule: () => void
  onFavorites?: () => void
  onHistory?: () => void
  onSearch?: (role: SourceRole | null) => void
  onOpenSettings?: () => void
  onOpenAndroidConfig?: (id: AndroidConfigId) => void
  /** `window` renders inside the standalone Start Menu window instead of an overlay dialog. */
  mode?: 'overlay' | 'window'
  playerPresented?: boolean
  onOpenPlayer?: () => void
  /** Temporarily hides the overlay without unmounting so user drafts survive a tour round-trip. */
  temporarilyHidden?: boolean
  /** Prevents Escape from closing Intake while an upper modal or onboarding tour owns Escape. */
  suppressEscape?: boolean
  /** Temporarily locks typing in the link field during Stage 1's schedule teaser step; clicking advances the tour. */
  tourLockInput?: boolean
  onTourLockedInputClick?: () => void
  onStartOnboarding?: () => void
  onRoleSelected?: (role: SourceRole) => void
  onSourceSubmitted?: (ok: boolean, role: SourceRole) => void
}): React.ReactNode {
  const session = useSession()
  const snapshot = useSessionSnapshot()
  const loader = useSourceLoader()
  const media = loader.slotMedia ?? snapshot.media
  const mediaRef = useRef(media)
  mediaRef.current = media
  const standalone = mode === 'window'
  const android = typeof document !== 'undefined' && document.documentElement.dataset.fy1Android === 'true'
  const [role, setRole] = useState<SourceRole | null>(() => android && !tourLockInput
    ? initialDraft?.role ?? SOURCE_ROLES.find(side => media[side].status === 'empty') ?? snapshot.mainRole
    : null)
  const [text, setText] = useState(initialDraft?.text ?? '')
  const [pasteHint, setPasteHint] = useState('')
  const [roomPlatform, setRoomPlatform] = useState<RoomPlatform | null>(initialDraft?.roomPlatform ?? null)
  const [directDraft, setDirectDraft] = useState<DirectStreamDraft>(() => initialDraft?.directDraft ?? { ...EMPTY_DIRECT_DRAFT })
  const [directOpen, setDirectOpen] = useState(initialDraft?.directOpen ?? false)
  const [directProblem, setDirectProblem] = useState<string | null>(null)
  const [restoreSucceeded, setRestoreSucceeded] = useState(false)
  const draftRevision = useRef(0)
  const pendingDraft = useRef<Partial<Record<SourceRole, (restore: boolean) => void>>>({})
  const [pendingSubmissions, setPendingSubmissions] = useState(0)
  const field = useRef<HTMLInputElement | null>(null)
  const scrollArea = useRef<HTMLDivElement | null>(null)
  const picturesAtOpen = useRef<Record<SourceRole, number | null>>({
    official: media.official.firstFrame ? session.sourceRevision('official') : null,
    commentary: media.commentary.firstFrame ? session.sourceRevision('commentary') : null,
  })
  const allSidesReady = SOURCE_ROLES.every(side => media[side].status === 'ready' && media[side].firstFrame)
  const anyNewPicture = SOURCE_ROLES.some(side => media[side].status === 'ready' && media[side].firstFrame
    && picturesAtOpen.current[side] !== session.sourceRevision(side))
  const bothPicturesReady = !standalone && allSidesReady && anyNewPicture
  const anyLoaded = SOURCE_ROLES.some((side) => media[side].status !== 'empty')
  const anyBusy = SOURCE_ROLES.some((side) => loader.state[side].busy)
  const officialBusy = loader.state.official.busy
  const officialStatus = media.official.status
  const officialProblem = loader.state.official.problem
  const prevOfficialRef = useRef({
    busy: officialBusy,
    status: officialStatus,
    problem: officialProblem,
  })
  const bare = parseRoomInput(text)?.platform === null ? parseRoomInput(text)!.room : null
  const askVisible = bare !== null && role !== null
  const [askExit, setAskExit] = useState<{
    prevVisible: boolean
    prevRole: SourceRole | null
    leaving: { bare: string; platform: RoomPlatform | null } | null
    handoffDirect: boolean
  }>({ prevVisible: askVisible, prevRole: role, leaving: null, handoffDirect: false })
  const lastAskRef = useRef<{ bare: string; platform: RoomPlatform | null } | null>(null)
  if (askVisible && bare !== null) {
    lastAskRef.current = { bare, platform: roomPlatform }
  }
  let leavingAsk = askExit.leaving
  let handoffDirect = askExit.handoffDirect
  if (askVisible !== askExit.prevVisible || role !== askExit.prevRole) {
    if (askVisible || role !== askExit.prevRole || temporarilyHidden) {
      leavingAsk = null
      handoffDirect = false
    } else if (askExit.prevVisible && supportsMotion() && lastAskRef.current) {
      leavingAsk = lastAskRef.current
      handoffDirect = true
    } else {
      leavingAsk = null
      handoffDirect = false
    }
    setAskExit({ prevVisible: askVisible, prevRole: role, leaving: leavingAsk, handoffDirect })
  }
  useEffect(() => {
    if (!leavingAsk) return
    const timer = setTimeout(() => {
      setAskExit(current => (current.leaving ? { ...current, leaving: null } : current))
    }, 130)
    return () => clearTimeout(timer)
  }, [leavingAsk])
  useEffect(() => {
    if (!handoffDirect) return
    const timer = setTimeout(() => {
      setAskExit(current => (current.handoffDirect ? { ...current, handoffDirect: false } : current))
    }, 270)
    return () => clearTimeout(timer)
  }, [handoffDirect])
  const keepFieldFocusOnClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    // Prevent primary pointer clicks on platform/slot buttons from blurring the active input and blinking its underline.
    if (event.button === 0 && document.activeElement === field.current) {
      event.preventDefault()
    }
  }
  const canSubmit = role !== null && text.trim() !== '' && (bare === null || roomPlatform !== null) && !loader.state[role].busy

  // Desktop advances even on failure. On Android keep the draft and retry controls
  // on 画面 until a real picture arrives.
  useEffect(() => {
    const prev = prevOfficialRef.current
    const started = officialBusy && !prev.busy
    const becameReady = officialStatus === 'ready' && prev.status !== 'ready'
    const becameError = officialStatus === 'error' && prev.status !== 'error'
    const newProblem = officialProblem !== null && officialProblem !== prev.problem
    prevOfficialRef.current = {
      busy: officialBusy,
      status: officialStatus,
      problem: officialProblem,
    }
    const advance = android ? becameReady && !officialProblem && !text
      : started || becameReady || becameError || newProblem
    if (pendingSubmissions === 0 && advance && (role === null || role === 'official')) {
      draftRevision.current++
      setRole('commentary')
      setText('')
        setRoomPlatform(null)
      setDirectDraft({ ...EMPTY_DIRECT_DRAFT })
      setDirectOpen(false)
      setDirectProblem(null)
    }
  }, [android, officialBusy, officialStatus, officialProblem, pendingSubmissions, role, text])

  useEffect(() => {
    if (role && !temporarilyHidden && !tourLockInput && !android) field.current?.focus()
  }, [role, temporarilyHidden, tourLockInput, android])
  useEffect(() => {
    const pane = scrollArea.current
    if (!pane) return
    // An IME may resize the WebView after focus. Only scroll the form, never the dock.
    const viewport = window.visualViewport
    const reveal = () => {
      const node = document.activeElement
      if (!node || !pane.contains(node) || !node.matches('input,textarea')) return
      const bounds = pane.getBoundingClientRect()
      const top = Math.max(bounds.top, viewport?.offsetTop ?? 0)
      const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : innerHeight)
      const rect = node.getBoundingClientRect()
      if (bottom - top < rect.height) return
      const gap = Math.min(8, (bottom - top - rect.height) / 2)
      if (rect.bottom > bottom - gap) pane.scrollTop += Math.ceil(rect.bottom - bottom + gap)
      else if (rect.top < top + gap) pane.scrollTop -= Math.ceil(top - rect.top + gap)
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    observer?.observe(pane)
    viewport?.addEventListener('resize', reveal)
    return () => {
      observer?.disconnect()
      viewport?.removeEventListener('resize', reveal)
    }
  }, [])
  // Escape leaves from anywhere in overlay mode: after a choice button disappears, focus is no longer inside.
  useEffect(() => {
    if (standalone || temporarilyHidden || suppressEscape) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, standalone, temporarilyHidden, suppressEscape])
  useEffect(() => {
    if (standalone || temporarilyHidden || anyBusy || pendingSubmissions > 0 || loader.restoring) return
    if ((bothPicturesReady || restoreSucceeded) && !text.trim() && !(android && officialProblem)) onClose()
  }, [standalone, temporarilyHidden, bothPicturesReady, restoreSucceeded, text, anyBusy, pendingSubmissions, loader.restoring, onClose, android, officialProblem])

  const pick = (next: SourceRole): void => {
    if (next !== role) draftRevision.current++
    setRole(next)
    setDirectProblem(null)
    setPasteHint('')
    loader.clearProblem(next)
    onRoleSelected?.(next)
  }
  const beginImport = (side: SourceRole): void => {
    // Keep focus inside this tap so WebView can show the IME. After a locked
    // tour step the shared field may still need to be enabled before focus.
    // Selecting a destination neither reads the clipboard nor submits a draft.
    if (field.current?.disabled) flushSync(() => pick(side))
    else pick(side)
    field.current?.focus()
  }
  const unload = (side: SourceRole): void => {
    // End only this submission. The other slot may own a draft or a pending load.
    pendingDraft.current[side]?.(false)
    setRestoreSucceeded(false)
    loader.unloadRole?.(side)
  }
  const changeText = (next: string): void => {
    draftRevision.current++
    setText(next)
    if (parseRoomInput(next)?.platform === null && directOpen) setDirectOpen(false)
    setDirectProblem(null)
    setPasteHint('')
    if (role) loader.clearProblem(role)
  }
  const publicDouyinShare = (input: string) => android
    && /(?:live\.douyin\.com|v\.douyin\.com|webcast\.amemv\.com)/i.test(input)
    ? douyinEntryUrl(input) : null
  const pasteLink = async (): Promise<void> => {
    const revision = ++draftRevision.current
    field.current?.focus({ preventScroll: true })
    try {
      const value = (await navigator.clipboard?.readText())?.trim()
      if (revision !== draftRevision.current) return
      if (!value) {
        setPasteHint('先复制直播间链接，也可以用键盘的粘贴功能。')
        return
      }
      changeText(publicDouyinShare(value) ?? value)
    } catch {
      if (revision === draftRevision.current) setPasteHint('当前不能直接读取剪贴板，请用键盘的粘贴功能。')
    }
  }
  const submit = (): void => {
    if (!canSubmit || !role) return
    // Recognize public Douyin shares in the common field, but keep bare
    // room numbers in the existing multi-platform picker.
    const douyinShare = publicDouyinShare(text)
    const submittedText = douyinShare ?? text
    const opts = (bare !== null && roomPlatform === 'douyin') || douyinShare
      ? EMPTY_DIRECT_DRAFT : directDraft
    const parsedDirect = parseDirectDraft(opts, submittedText)
    if (!parsedDirect.ok) {
      setDirectProblem(parsedDirect.message)
      setDirectOpen(true)
      return
    }
    setDirectProblem(null)
    const side = role
    const submittedPlatform = roomPlatform
    const submittedDraft = directDraft
    const normalizedInput = bare !== null
      ? (submittedPlatform === 'douyin' ? `https://live.douyin.com/${bare}`
        : submittedPlatform === 'huya' ? `https://www.huya.com/${bare}` : bare)
      : (isRtmpScheme(submittedText) ? submittedText : submittedText.trim())
    const syntaxInvalid = !parseSourceInput(normalizedInput).ok
    const revision = draftRevision.current
    setText('')
    setRoomPlatform(null)
    setDirectDraft({ ...EMPTY_DIRECT_DRAFT })
    setDirectOpen(false)
    setPendingSubmissions(count => count + 1)
    const loading = loader.loadInput(
      side,
      isRtmpScheme(submittedText) ? submittedText : submittedText.trim(),
      bare !== null ? submittedPlatform! : undefined,
      ...(hasDirectOptions(parsedDirect.options) ? [parsedDirect.options] : []),
    )
    const owner = loader.requestOwner?.(side)
    const ownsDraft = () => revision === draftRevision.current && (!android || owner === loader.requestOwner?.(side))
    const restore = () => {
      setText(text)
      setRoomPlatform(submittedPlatform)
      setDirectDraft(submittedDraft)
      if (android || hasDirectOptions(parsedDirect.options)) setDirectOpen(android ? directOpen : true)
    }
    // Release the form immediately on cancel. An old network request may take
    // much longer to settle, but must never overwrite a new draft or block playback.
    let settled = false
    const finish = (restoreDraft: boolean) => {
      if (settled) return
      settled = true
      if (pendingDraft.current[side] === finish) delete pendingDraft.current[side]
      if (restoreDraft && ownsDraft()) restore()
      setPendingSubmissions(count => count - 1)
    }
    if (android) {
      pendingDraft.current[side]?.(false)
      pendingDraft.current[side] = finish
    }
    void loading.then((ok) => {
      if (settled || !ownsDraft()) return
      if (side === 'official' && !syntaxInvalid && (ok || !android)) {
        onSourceSubmitted?.(ok, side)
        setRole('commentary')
        setRoomPlatform(null)
        setDirectProblem(null)
        return
      }
      if (!ok) {
        restore()
        onSourceSubmitted?.(false, side)
        return
      }
      onSourceSubmitted?.(true, side)
      // Ready for the other side, if it is still empty.
      const other = SOURCE_ROLES.find((next) => next !== side && mediaRef.current[next].status === 'empty' && !loader.state[next].busy)
      if (other) setRole(other)
    }).finally(() => finish(false))
  }

  const publicYouTubeInput = apiClient.triesPublicYouTube() ? parseSourceInput(text.trim()) : null
  const load = role ? loader.state[role] : null
  const savedRooms = useSavedRooms()
  const previous = loader.previousSources ?? {}
  const restorable = SOURCE_ROLES.filter(side => previous[side] && !loader.state[side].busy && ['empty', 'error'].includes(media[side].status))
  const savedNicknameFor = (entry: LastSource): string | null => {
    if (!savedRooms) return null
    const key = savedRoomKey(entry.platform, entry.input)
    const match = savedRooms.find(room => room.platform === entry.platform
      && (savedRoomKey(room.platform, room.input) === key || savedRoomCanonicalKey(room) === key))
    if (!match) return null
    const nickname = sanitizeStreamerName(match.metadata?.nickname)
    if (nickname) return nickname
    return match.label && !isGenericPlatformRoomLabel(match.label) ? match.label : null
  }
  const restoreHint = SOURCE_ROLES
    .filter(side => previous[side])
    .map(side => `${ROLE_LABEL[side]}：${lastSourceDisplayTitle(previous[side]!, savedNicknameFor(previous[side]!))}`)
    .join('\n')
  const content = (
      <div className="intake-body">
        <div className="intake-heading">
          <div className="intake-title-block">
            {android && <p className="intake-brand"><img src={androidLogo} alt="" width={30} height={30} />{ANDROID_APP_NAME}</p>}
            <h1 className="intake-title">添加直播间</h1>
            {android && <p className="intake-lead">先添加画面，再按需加一路解说。</p>}
          </div>
          <button type="button" className="btn-glass small intake-restore" disabled={loader.restoring || restorable.length === 0}
            title={restoreHint || '暂无可恢复的直播间'} onClick={() => {
              const willFillBoth = SOURCE_ROLES.every(side => media[side].status !== 'empty' || Boolean(previous[side]))
              void loader.restorePrevious().then(ok => setRestoreSucceeded(ok && willFillBoth))
            }}><Icon name="history" />{loader.restoring ? '恢复中…' : '恢复上次'}</button>
        </div>
        {loader.restoreProblem && <p className="intake-error" role="alert">{loader.restoreProblem}</p>}
        <div className="intake-compose" data-tour="intake-compose">
          {android && <h2 className="android-section-title">添加片源</h2>}
          <div className="intake-slots" role="radiogroup" aria-label="添加到" data-tour="intake-slots">
            {SOURCE_ROLES.map((side) => (
              <Slot
                key={side}
                role={side}
                selected={side === role}
                onPick={() => pick(side)}
                onImport={android && !tourLockInput && !temporarilyHidden ? () => beginImport(side) : undefined}
                onUnload={android && loader.unloadRole && !tourLockInput ? () => unload(side) : undefined}
                onPickMouseDown={!tourLockInput ? keepFieldFocusOnClick : undefined}
              />
            ))}
          </div>

          <div className="intake-input-group" data-tour="intake-input-group">
            <form
              className="intake-field"
              data-disabled={role === null || tourLockInput}
              data-tour-locked={tourLockInput || undefined}
              data-tour="intake-field"
              onClick={tourLockInput ? (event) => { event.preventDefault(); onTourLockedInputClick?.() } : undefined}
              onSubmit={(event) => {
                event.preventDefault()
                if (tourLockInput) { onTourLockedInputClick?.(); return }
                submit()
              }}
            >
              <input ref={field} value={text} disabled={role === null} readOnly={tourLockInput}
                aria-disabled={role === null || tourLockInput || undefined}
                onPaste={android && !tourLockInput ? event => {
                  const url = publicDouyinShare(event.clipboardData.getData('text/plain'))
                  if (!url) return
                  event.preventDefault()
                  changeText(url)
                } : undefined}
                onChange={(event) => {
                  if (tourLockInput) return
                  changeText(event.target.value)
                }}
                onKeyDown={tourLockInput ? (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onTourLockedInputClick?.()
                  }
                } : undefined}
                aria-label="直播间链接" spellCheck={false} autoComplete="off"
                autoCapitalize={android ? 'none' : undefined} autoCorrect={android ? 'off' : undefined}
                enterKeyHint={android ? 'go' : undefined} inputMode={android ? 'url' : undefined}
                placeholder={role === null ? '先选择画面或解说' : android ? '直播间链接或房间号' : SOURCE_HINT} />
              {android && !text && !load?.busy && <button type="button" className="intake-paste"
                onClick={() => void pasteLink()} disabled={role === null || tourLockInput}>粘贴</button>}
              {role && load?.busy
                ? <button key="cancel" type="button" className="btn-quiet small" onClick={() => {
                  pendingDraft.current[role]?.(true)
                  draftRevision.current++
                  loader.cancelLoad(role)
                }}>
                  {media[role].descriptor ? '停止此片源' : '取消载入'}
                </button>
                : <button key="submit" type="submit" className="intake-go" disabled={!canSubmit || tourLockInput} aria-label="添加" title={android ? '载入直播间' : '添加（回车）'}>
                  <Icon name="enter" />
                  {android && <span>载入</span>}
                </button>}
            </form>
            {pasteHint && <small className="intake-paste-hint" role="status">{pasteHint}</small>}

            {publicYouTubeInput?.ok && publicYouTubeInput.platform === 'youtube' && (
              <small>安卓版会尝试播放公开直播，暂不支持登录 YouTube。</small>
            )}

            <div className="intake-subrow" data-handoff={handoffDirect || undefined}>
              {android && !temporarilyHidden && <AndroidSourceProgress />}
              {role !== null && bare === null && (
                <DirectStreamFields
                  input={text}
                  draft={directDraft}
                  open={directOpen}
                  disabled={Boolean(load?.busy) || tourLockInput}
                  onToggle={() => { if (!tourLockInput) setDirectOpen(open => !open) }}
                  onChange={next => { if (tourLockInput) return; draftRevision.current++; setDirectDraft(next); setDirectProblem(null) }}
                />
              )}

              {askVisible && bare !== null && (
                <div className="intake-ask" role="radiogroup" aria-label="选择房间号所属平台">
                  <span className="intake-ask-q" title={`房间 ${bare} 属于`}>房间 {bare} 属于</span>
                  {ROOM_PLATFORMS.map((platform) => (
                    <button key={platform} type="button" role="radio" aria-checked={roomPlatform === platform}
                      className={roomPlatform === platform ? 'btn-solid small' : 'btn-glass small'}
                      onMouseDown={keepFieldFocusOnClick}
                      onClick={() => { if (platform !== roomPlatform) draftRevision.current++; setRoomPlatform(platform); field.current?.focus() }}>{PLATFORM_LABEL[platform]}</button>
                  ))}
                </div>
              )}

              {!askVisible && leavingAsk && (
                <div
                  className="intake-ask is-leaving"
                  aria-hidden="true"
                  inert
                  onAnimationEnd={() => setAskExit(current => (current.leaving ? { ...current, leaving: null } : current))}
                >
                  <span className="intake-ask-q">房间 {leavingAsk.bare} 属于</span>
                  {ROOM_PLATFORMS.map((platform) => (
                    <span
                      key={platform}
                      className={leavingAsk.platform === platform ? 'btn-solid small' : 'btn-glass small'}
                    >
                      {PLATFORM_LABEL[platform]}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {directProblem && <p className="intake-error" role="alert">{directProblem}</p>}
        {(role !== null ? [role, ...SOURCE_ROLES.filter(side => side !== role)] : SOURCE_ROLES).map(side => (
          <SourceIssue key={side} role={side} className="intake-error" />
        ))}

        <div className="intake-actions" aria-label={android ? '寻找直播间' : undefined}>
          {android && <h2 className="android-section-title">寻找直播间</h2>}
          {!android && <button type="button" className="intake-find" data-tour="intake-schedule" onClick={onSchedule}>
            <Icon name="trophy" />
            <span>CS2 赛程</span>
            <small>支持一键选择直播间</small>
          </button>}
          {onSearch && (
            <button type="button" className="intake-find" aria-label={android ? '搜索直播间' : undefined} onClick={() => onSearch(role)}>
              <Icon name="search" />
              <span>搜索直播间</span>
              <small>{android ? '搜主播、房间' : '多平台搜主播和直播'}</small>
            </button>
          )}
          {onFavorites && <button type="button" className={android ? 'intake-find' : 'intake-find intake-find-single'}
            aria-label={android ? '收藏夹' : undefined} onClick={onFavorites}><Icon name="star" /><span>收藏夹</span>
            {android && <small>打开已收藏</small>}
          </button>}
          {android && onHistory && <button type="button" className="intake-find intake-history"
            aria-label="历史记录" onClick={onHistory}>
            <Icon name="history" /><span>历史记录</span><small>重新载入看过的直播</small>
          </button>}
        </div>

        <p className="intake-foot">
          {onStartOnboarding && (
            <button type="button" className="link-btn intake-guide" onClick={onStartOnboarding}>新手引导</button>
          )}
          {standalone ? (
            <button type="button" className={`${anyLoaded ? 'btn-solid' : 'btn-glass'} intake-skip`} onClick={onOpenPlayer ?? (() => onClose())}>
              <span>{playerPresented ? '切换到播放画面' : anyLoaded ? '打开播放画面' : '打开空播放窗口'}</span>
              <Icon name="forward" />
            </button>
          ) : (
            <button type="button" className={`${anyLoaded ? 'btn-solid' : 'btn-glass'} intake-skip${android && anyLoaded ? ' intake-play-circle' : ''}`}
              aria-label={android && anyLoaded ? '开始观看' : undefined} title={android && anyLoaded ? '开始观看' : undefined} data-tour="intake-skip" onClick={() => {
              if (android && role && (text || hasDirectDraft(directDraft))) onClose({ role, text, roomPlatform, directDraft, directOpen })
              else onClose()
            }}>
              {android && anyLoaded ? <Icon name="play" /> : <>
                <span>{anyLoaded ? '开始观看' : '跳过'}</span>
                <Icon name="forward" />
              </>}
            </button>
          )}
        </p>
      </div>
  )

  return standalone ? (
    <main className="intake is-window" aria-label="添加直播间">{content}</main>
  ) : (
    <div
      className={`intake${temporarilyHidden ? ' is-tour-hidden' : ''}`}
      data-intake-config={android && !!onOpenAndroidConfig || undefined}
      role="dialog"
      aria-modal={!temporarilyHidden || undefined}
      aria-label="添加直播间"
      aria-hidden={temporarilyHidden || undefined}
      hidden={temporarilyHidden}
      inert={temporarilyHidden || undefined}
    >
      {!android && onOpenSettings && (
        <div className="intake-bar">
          <button type="button" className="icon-btn glass" onClick={onOpenSettings} aria-label="设置" title="设置">
            <Icon name="gear" />
          </button>
        </div>
      )}
      {android && onOpenAndroidConfig ? <>
        <div className="android-intake-scroll" ref={scrollArea}>{content}</div>
        <AndroidConfigDock placement="intake" onSelect={onOpenAndroidConfig} />
      </> : content}
    </div>
  )
}

function Slot({ role, selected, onPick, onImport, onUnload, onPickMouseDown }: {
  role: SourceRole
  selected: boolean
  onPick: () => void
  onImport?: () => void
  onUnload?: () => void
  onPickMouseDown?: React.MouseEventHandler<HTMLButtonElement>
}): React.ReactNode {
  const snapshot = useSessionSnapshot()
  const loader = useSourceLoader()
  const state = loader.slotMedia?.[role] ?? snapshot.media[role]
  const load = loader.state[role]
  const status = load.busy ? 'loading' : state.status
  const descriptor = state.descriptor
  const unloadLabel = `退出${ROLE_LABEL[role]}片源`
  return (
    <div className="slot" data-role={role} data-status={status} data-selected={selected} data-slide-active={selected ? 'true' : undefined} data-tour={`intake-slot-${role}`}>
      <button type="button" className="slot-pick" role="radio" aria-checked={selected} onMouseDown={onPickMouseDown} onClick={onPick}>
        <span className="slot-role">{ROLE_LABEL[role]}</span>
        <span className="slot-what">
          {load.loggingIn ? '等待登录'
            : status === 'loading' ? '载入中…'
              : descriptor ? sourceTitle(descriptor)
                : (load.problem || state.status === 'error') ? '载入失败'
                  : SOURCE_KINDS}
        </span>
      </button>
      {onImport && status === 'empty' && !load.loggingIn && (
        <button type="button" className="android-slot-import" aria-label={`导入${ROLE_LABEL[role]}`}
          onMouseDown={onPickMouseDown} onClick={onImport}>
          <span><Icon name="plus" />导入</span>
        </button>
      )}
      {onUnload && status !== 'empty' && (
        <button type="button" className="slot-unload" aria-label={unloadLabel} title={unloadLabel}
          onMouseDown={onPickMouseDown} onClick={onUnload}>
          <Icon name="close" />
        </button>
      )}
      {!load.problem && !(state.status === 'error' && state.error) && <LoginOffer role={role} />}
    </div>
  )
}
