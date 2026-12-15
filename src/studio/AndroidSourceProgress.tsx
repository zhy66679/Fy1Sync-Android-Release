import { useEffect, useState } from 'react'
import { useSessionSnapshot } from '../app/SessionContext'
import { SOURCE_ROLES, type SourceRole } from '../core/types'
import type { BufferState } from '../../electron/bufferManager'
import { PLATFORM_LABEL, ROLE_LABEL, useSourceLoader, type RoleLoad, type SlotMediaView } from './sources'
import './AndroidSourceProgress.css'

const SLOW_MS = 8_000

/** Only observed transitions drive the copy; time never advances the playback stage. */
export function loadStage(load: RoleLoad, media: SlotMediaView, buffer: BufferState | null, playing: boolean) {
  if (load.problem) return null
  const resolving = load.busy && load.progress?.phase === 'resolve'
  // A replacement may still be showing the previous stream or its decode error.
  if (!resolving && media.status === 'error') return null
  const current = load.busy && buffer === load.staleBuffer ? null : buffer
  if (current?.state === 'failed') return null
  if (current?.state === 'reconnecting') {
    return { stage: 'reconnect', text: current.attempt ? '正在重连 · 第 ' + current.attempt + ' 次' : '正在重连' }
  }
  if (current?.state === 'stalled') return { stage: 'stall', text: '正在等待新的直播数据' }
  if (!resolving && media.firstFrame) return null
  const waitingForVideo = media.status === 'ready' && playing && !current?.audioOnly
    && current?.hasVideo !== false && (current?.hasVideo || media.descriptor?.videoCodec)
  if (!load.busy && media.status !== 'loading' && !waitingForVideo) return null
  if (current?.state === 'starting') return { stage: 'connect', text: '正在连接直播源' }
  if (current?.state === 'buffering') return { stage: 'buffer', text: '正在缓冲直播数据' }
  if (resolving && current?.state !== 'ready') return { stage: 'resolve', text: '正在获取播放地址' }
  if (current?.audioOnly || current?.hasVideo === false) return { stage: 'audio', text: '正在准备音频' }
  return { stage: 'frame', text: '正在等待首帧' }
}

/** A single wake-up per active request; no polling or changes to the session's render clock. */
function Status({ role, stage, text, startedAt, player, canCancel }: {
  role: SourceRole; stage: string; text: string; startedAt?: number; player: boolean; canCancel: boolean
}) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const delay = startedAt === undefined ? SLOW_MS : SLOW_MS - (performance.now() - startedAt)
    if (delay <= 0) { setSlow(true); return }
    const timer = window.setTimeout(() => setSlow(true), delay)
    return () => window.clearTimeout(timer)
  }, [startedAt])

  return (
    <div className="android-source-progress" role="status" aria-atomic="true"
      data-role={role} data-stage={stage} data-slow={slow || undefined}>
      <span className="android-source-spinner" aria-hidden="true" />
      <span>{text}{slow && <small>{player ? ' · 较慢' : canCancel ? '载入较慢，可取消后重试' : '等待较久，请检查网络'}</small>}</span>
    </div>
  )
}

export function AndroidSourceProgress({ player = false }: { player?: boolean }) {
  const snapshot = useSessionSnapshot()
  const loader = useSourceLoader()
  const status = SOURCE_ROLES.map(role => {
    const load = loader.state[role]
    const media = snapshot.media[role]
    const buffer = snapshot.buffers[role]
    const step = loadStage(load, media, buffer, snapshot.playing)
    if (!step) return null
    // The existing inline SourceIssue already includes failure details and a retry button.
    if (!player && buffer?.failure && (!load.busy || buffer !== load.staleBuffer)) return null
    const platform = load.busy ? load.progress?.platform : media.descriptor?.platform
    const label = ROLE_LABEL[role] + (platform ? ' · ' + PLATFORM_LABEL[platform] : '')
    const start = load.busy || step.stage === 'frame' ? load.progress?.startedAt : undefined
    return <Status key={role + ':' + start} role={role} stage={step.stage} text={label + '　' + step.text}
      startedAt={start} player={player} canCancel={load.busy} />
  })
  if (!status.some(Boolean)) return null
  return player ? <div className="android-loading-overlay">{status}</div> : <>{status}</>
}
