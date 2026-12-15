import { memo, useLayoutEffect, useRef, useState } from 'react'
import type { AndroidPlaybackNetwork } from '../../electron/contracts'
import { apiClient } from '../app/apiClient'
import { SOURCE_ROLES, type SourceRole } from '../core/types'
import type { RoleState } from '../media/mediaEngine'
import './AndroidPlaybackMeter.css'

function formatDownload(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate) || rate < 0) return '—'
  if (rate < 1_000) return `${Math.round(rate)} B/s`
  if (rate < 1_000_000) return `${(rate / 1_000).toFixed(rate < 100_000 ? 1 : 0)} KB/s`
  return `${(rate / 1_000_000).toFixed(rate < 10_000_000 ? 2 : 1)} MB/s`
}

function formatBandwidth(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate) || rate <= 0) return '—'
  // Reserve 30% over the actual media bitrate, not the much burstier transport rate.
  const tenths = Math.ceil((rate * 13) / 1_000_000)
  return `≈${(tenths / 10).toFixed(1)} Mbps`
}

function canSample(): boolean { return !document.hidden }

const hint = '下载均速统计近 6 秒的直播数据，包含等待新分片的时间，不代表网络或代理的最高速度。建议带宽按近期媒体码率预留 30%。数据不足时显示 —。'

/** One cancellable local read at a time, independent of the playback clock. */
const Meter = memo(function Meter({ streams }: { streams: number }) {
  // undefined: not visible; null: visible but no reliable sample.
  const [sample, setSample] = useState<AndroidPlaybackNetwork | null | undefined>(undefined)
  const label = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let current: AbortController | undefined
    let timer: number | undefined
    let active = false
    let disposed = false
    let pageAway = false
    let inView = typeof IntersectionObserver !== 'function'
    const poll = async (): Promise<void> => {
      if (!active || !canSample()) return
      const request = new AbortController()
      current = request
      timer = window.setTimeout(() => request.abort(), 2000)
      const next = await apiClient.getAndroidPlaybackNetwork(request.signal)
      // An old response must not overwrite the first reading after resume.
      if (current !== request) return
      current = undefined
      window.clearTimeout(timer)
      if (!active || !canSample()) return
      setSample(!request.signal.aborted && next?.activeStreams === streams ? next : null)
      timer = window.setTimeout(poll, 2000)
    }
    const stop = () => {
      active = false
      window.clearTimeout(timer)
      current?.abort()
      current = undefined
    }
    const sync = (event?: Event) => {
      if (disposed) return
      // A delayed visibility event cannot undo pagehide.
      if (event?.type === 'pagehide') pageAway = true
      if (event?.type === 'pageshow') pageAway = false
      const visible = !pageAway && canSample()
      if (!visible || !inView) {
        if (active) stop()
        setSample(visible ? null : undefined)
      } else if (!active) {
        active = true
        setSample(null)
        void poll()
      }
    }
    // A short window can hide this readout with CSS even while the video
    // remains visible. Let the browser notify us; do not poll layout.
    const observer = inView ? null : new IntersectionObserver(entries => {
      const last = entries.at(-1)
      if (!last) return
      inView = last.isIntersecting
      sync()
    })
    if (label.current) observer?.observe(label.current)
    const events = ['visibilitychange']
    for (const event of events) document.addEventListener(event, sync)
    window.addEventListener('pagehide', sync)
    window.addEventListener('pageshow', sync)
    sync()
    return () => {
      disposed = true
      observer?.disconnect()
      stop()
      for (const event of events) document.removeEventListener(event, sync)
      window.removeEventListener('pagehide', sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [streams])

  return (
    <div ref={label} style={sample === undefined ? { display: 'none' } : undefined}
      className="android-playback-network" role="status" aria-label="播放网络" aria-live="off"
      aria-description={hint} title={hint}>
      {streams > 1 && <span className="network-total">双路合计</span>}
      <span>下载均速 <b data-metric="download">{formatDownload(sample?.downloadBytesPerSecond ?? null)}</b></span>
      <span>建议带宽 <b data-metric="bandwidth">{formatBandwidth(sample?.mediaBitsPerSecond ?? null)}</b></span>
    </div>
  )
})

type MeterMedia = Record<SourceRole, Pick<RoleState, 'status' | 'firstFrame' | 'paused'>>
export function AndroidPlaybackMeter({ media }: { media: MeterMedia }) {
  const streams = SOURCE_ROLES.filter(role => media[role].status === 'ready')
  if (!streams.some(role => media[role].firstFrame && !media[role].paused)) return null
  return <Meter key={streams.join(':')} streams={streams.length} />
}
