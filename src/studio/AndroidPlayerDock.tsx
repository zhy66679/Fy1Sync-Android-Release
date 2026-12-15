import { useId, useRef, useState, type ComponentProps } from 'react'
import { useSession, useSessionSnapshot } from '../app/SessionContext'
import type { SourceRole } from '../core/types'
import { PlaybackControls } from '../media/playbackControls'
import { CameraButton } from './CameraButton'
import { Icon } from './kit'
import { NATIVE_REASON } from './PipButton'
import { QualityMenu } from './QualityMenu'
import { AutoAlign, SyncCapsule } from './sync'
import { DanmakuSwitch, PlayButton, Timeline, Volumes } from './transport'
import './AndroidPlayerDock.css'

type DockProps = ComponentProps<typeof CameraButton> & ComponentProps<typeof AutoAlign> & {
  fullscreen: boolean
  toggleFullscreen: () => void
  onSearch: (resumeTools: () => void) => void
  onFavorites: (resumeTools: () => void) => void
  onSettings: () => void
  onChat?: () => void
  statsOpen: boolean
  onToggleStats: () => void
  tuningOpen: boolean
  onTune: () => void
}

/** Keep the same playhead, gesture, quality and alignment handlers across rotations.
 * Layout follows the actual theater width, not a model name or the outer window. */
export function AndroidPlayerDock(props: DockProps): React.ReactNode {
  const { media, settings } = useSessionSnapshot()
  // Keep room for two quality menus during a reload, but don't offer alignment
  // or an inactive volume slider before the second source is actually ready.
  const twoSlots = media.official.status !== 'empty' && media.commentary.status !== 'empty'
  const paired = media.official.status === 'ready' && media.commentary.status === 'ready'
  const solo: SourceRole = media.official.status === 'ready' || media.commentary.status === 'empty'
    ? 'official' : 'commentary'
  const fullLabel = props.fullscreen ? '退出全屏' : '全屏'
  return (
    <div className="android-transport" data-tour="dock-primary" data-paired={paired || undefined} data-two-slots={twoSlots || undefined}>
      <Timeline />
      <PlayButton />
      <div className="android-adjust" data-tour={paired ? 'dock-align' : undefined}>
        <QualityMenu />
        <AndroidSoundControl only={paired ? undefined : solo} />
        {paired && <AutoAlign onOpenFrameSettings={props.onOpenFrameSettings} onOpenAlignSettings={props.onOpenAlignSettings} />}
        {props.onChat && <button className="android-chat" type="button" aria-label="展开弹幕" onClick={props.onChat}>
          <Icon name="chat" /><span>弹幕</span>
        </button>}
      </div>
      {paired && settings.showManualAdjustControls && <SyncCapsule />}
      <AndroidPlayerTools {...props} />
      <button type="button" className="android-tool android-full" onClick={props.toggleFullscreen}
        aria-pressed={props.fullscreen} aria-label={fullLabel}>
        <Icon name={props.fullscreen ? 'shrink' : 'expand'} />
        <span>{props.fullscreen ? '退出' : '全屏'}</span>
      </button>
    </div>
  )
}

function AndroidSoundControl({ only }: { only?: SourceRole }): React.ReactNode {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const nativePopover = typeof HTMLElement.prototype.showPopover === 'function'
  return <>
    <button type="button" className="android-sound" aria-label="声音" aria-haspopup="dialog"
      aria-expanded={open} aria-controls={id} data-tour="android-sound"
      popoverTarget={nativePopover ? id : undefined}
      onClick={nativePopover ? undefined : () => setOpen(!open)}>
      <Icon name="volume" /><span>声音</span>
    </button>
    <div ref={panel} id={id} className="pop android-sound-panel" role="dialog" aria-label="声音"
      popover={nativePopover ? 'auto' : undefined}
      data-open={open || undefined} data-popover-open={open || undefined}
      onToggle={event => {
        if (event.target === event.currentTarget) setOpen(event.newState === 'open')
      }}>
      <div className="android-tools-heading">
        <strong>声音</strong>
        <button type="button" aria-label="关闭声音" onClick={() => {
          if (nativePopover && panel.current?.matches(':popover-open')) panel.current.hidePopover()
          setOpen(false)
        }}><Icon name="close" /></button>
      </div>
      <Volumes only={only} />
    </div>
  </>
}

function AndroidPlayerTools(props: DockProps): React.ReactNode {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const session = useSession()
  const { mainRole, media } = useSessionSnapshot()
  const nativePopover = typeof HTMLElement.prototype.showPopover === 'function'
  const nativePip = media[mainRole].status === 'ready' && document.pictureInPictureEnabled === true
    && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function'
    && !session.engine.element(mainRole).disablePictureInPicture
  const close = () => {
    if (nativePopover && panel.current?.matches(':popover-open')) panel.current.hidePopover()
    setOpen(false)
  }
  const resume = () => {
    const button = trigger.current
    if (!button?.isConnected || button.getAttribute('aria-expanded') === 'true') return
    button.click()
  }
  const togglePip = () => {
    close()
    const controls = new PlaybackControls(session.engine.element(mainRole))
    void controls.toggleNativePip().then(result => {
      if (!result.ok) session.notice('info', NATIVE_REASON[result.reason ?? 'failed'] ?? '无法开启画中画')
    }).catch(() => session.notice('info', '无法开启画中画')).finally(() => controls.dispose())
  }
  return <>
    <button ref={trigger} type="button" data-tour="mobile-more" className="android-tool android-more"
      aria-expanded={open} aria-label="更多" aria-haspopup="dialog"
      popoverTarget={nativePopover ? id : undefined}
      onClick={nativePopover ? undefined : () => setOpen(!open)}>
      <Icon name="more" /><span>更多</span>
    </button>
    <div ref={panel} id={id} className="pop android-player-tools" role="dialog" aria-label="播放工具"
      popover={nativePopover ? 'auto' : undefined}
      data-open={open || undefined} data-popover-open={open || undefined}
      onToggle={event => {
        if (event.target === event.currentTarget) setOpen(event.newState === 'open')
      }}>
      <div className="android-tools-heading">
        <strong>播放工具</strong>
        <button type="button" aria-label="关闭播放工具" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="android-tools-quick">
        <button type="button" aria-label="搜索直播间" onClick={() => { close(); props.onSearch(resume) }}>
          <Icon name="search" />搜索
        </button>
        <button type="button" aria-label="收藏直播间" onClick={() => { close(); props.onFavorites(resume) }}>
          <Icon name="star" />收藏
        </button>
        <button type="button" aria-label="播放统计信息" aria-pressed={props.statsOpen}
          onClick={() => { close(); props.onToggleStats() }}>
          <Icon name="stats" />统计
        </button>
        <button type="button" aria-haspopup="dialog" onClick={() => { close(); props.onSettings() }}>
          <Icon name="gear" />设置
        </button>
      </div>
      <div className="android-tools-extra">
        <div className="android-tools-danmaku"><span>弹幕</span>
          <DanmakuSwitch tuningOpen={props.tuningOpen} onTune={() => { close(); props.onTune() }} />
        </div>
        {nativePip && <button type="button" className="android-native-pip" onClick={togglePip}>
          <Icon name="pip" />{document.pictureInPictureElement ? '退出画中画' : '画中画'}
        </button>}
        <CameraButton camera={props.camera} upscale={props.upscale} stageRef={props.stageRef}
          safeInsets={props.safeInsets} onFrame={() => { close(); props.onFrame() }} />
      </div>
    </div>
  </>
}
