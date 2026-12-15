import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import './AndroidStoragePanel.css'

type Report = {
  ok: true
  cleanableBytes: number
  protectedBytes: number
  clearedBytes: number
  skippedCount: number
  partial: boolean
  busy: boolean
}
type Method = 'getAndroidStorage' | 'clearAndroidStorage'
type Host = { invoke(method: Method): Promise<Report | { ok: false; code: string }> }
type Phase = 'scanning' | 'ready' | 'confirm' | 'cleaning' | 'done' | 'error'

function valid(report: Report) {
  return report?.ok === true && typeof report.busy === 'boolean' && typeof report.partial === 'boolean'
    && [report.cleanableBytes, report.protectedBytes, report.clearedBytes, report.skippedCount]
      .every(n => Number.isSafeInteger(n) && n >= 0)
}

// Android's file-size labels use decimal units. These are logical bytes in
// known playback folders, not a prediction of free blocks or OS usage totals.
function size(bytes: number) {
  const [factor, unit]: [number, string] = bytes >= 1e9 ? [1e9, 'GB'] : bytes >= 1e6 ? [1e6, 'MB'] : bytes >= 1e3 ? [1e3, 'KB'] : [1, 'B']
  return Number((bytes / factor).toFixed(factor === 1 ? 0 : 2)) + ' ' + unit
}

export function AndroidStoragePanel() {
  const [phase, change] = useState<Phase>('scanning')
  const [data, setData] = useState<Report | null>(null)
  const [error, fail] = useState('')
  const panel = useRef<HTMLElement>(null)
  const scan = useRef<HTMLButtonElement>(null)
  const clean = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const requestId = useRef(0)
  const writing = useRef(false)
  const pending = phase === 'scanning' || phase === 'cleaning'
  const confirming = phase === 'confirm'
  const canClean = !!data && !data.busy && data.cleanableBytes > 0 && !pending

  const request = useCallback(async (method: Method) => {
    if (writing.current) return
    const clear = method === 'clearAndroidStorage'
    const id = ++requestId.current
    writing.current = clear
    change(clear ? 'cleaning' : 'scanning')
    fail('')
    try {
      const result = await (window.streamSyncer as unknown as Host).invoke(method)
      if (id !== requestId.current) return
      if (!result.ok && result.code === 'busy') {
        setData(null)
        fail('请先关闭画面和解说，再重新扫描。')
        change('error')
        return
      }
      if (!result.ok || !valid(result)) throw new Error()
      setData(result)
      change(clear ? 'done' : 'ready')
    } catch {
      if (id !== requestId.current) return
      // A timeout after committing is ambiguous. Don't retry a deletion,
      // expose host error text or allow cleaning from a stale preview.
      setData(null)
      fail(clear ? '无法确认清理结果，请重新扫描。' : '暂时无法读取播放暂存，请重试。')
      change('error')
    } finally {
      if (id === requestId.current) writing.current = false
    }
  }, [])

  useEffect(() => {
    void request('getAndroidStorage')
    return () => { ++requestId.current }
  }, [request])

  const dismiss = useCallback(() => {
    restoreFocus.current = true
    change('ready')
  }, [])

  useLayoutEffect(() => {
    if (!confirming) return
    const dialog = panel.current?.closest('dialog')
    const back = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      dismiss()
    }
    cancel.current?.focus()
    dialog?.addEventListener('fy1-android-back', back, true)
    dialog?.addEventListener('cancel', back, true)
    return () => {
      dialog?.removeEventListener('fy1-android-back', back, true)
      dialog?.removeEventListener('cancel', back, true)
    }
  }, [confirming, dismiss])

  useLayoutEffect(() => {
    if (phase === 'ready' && restoreFocus.current) {
      restoreFocus.current = false
      clean.current?.focus({ preventScroll: true })
    }
    if (phase !== 'done' && phase !== 'error') return
    const pane = panel.current?.closest('.side-panel')
    if (pane) pane.scrollTop = 0
    if (phase === 'done') scan.current?.focus({ preventScroll: true })
  }, [phase])

  const partial = data && (data.partial || data.skippedCount > 0)
  const status = phase === 'scanning' ? '正在扫描播放暂存…'
    : phase === 'cleaning' ? '正在清理…'
    : phase === 'done' && data ? (data.clearedBytes ? '已清理 ' + size(data.clearedBytes) : '本次没有删除文件。')
    : data?.busy ? '请先关闭画面和解说，再重新扫描。'
    : data && !data.cleanableBytes && !partial ? '暂无可清理的暂存文件。' : ''

  return <section className="android-storage" ref={panel} aria-label="清理存储">
    <div className="storage-card">
      <div className="storage-heading">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none"
          stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12l3-8h10l3 8m-14 0h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2zm2 4h.1m3.9 0h.1" />
        </svg>
        <h3>可清理的播放暂存</h3>
      </div>
      <strong className="storage-amount">{data && !pending ? size(data.cleanableBytes) : '—'}</strong>
      {!!data?.protectedBytes && !pending && <div className="storage-kept">
        <span>正在使用或暂时保留</span><span>{size(data.protectedBytes)}</span>
      </div>}
      <div role="status" aria-live="polite" aria-atomic="true">
        {status && <p className="storage-status">{status}</p>}
        {partial && !pending && <p>{data.skippedCount ? '已跳过 ' + data.skippedCount + ' 项。' : '仅统计了部分文件。'}可稍后重新扫描。</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      {confirming && data ? <div className="storage-confirm">
        <h4>清理约 {size(data.cleanableBytes)} 的暂存文件？</h4>
        <p>仅删除未使用的临时文件，保留收藏、历史记录和设置。</p>
        <div className="storage-actions">
          <button type="button" className="btn-solid" disabled={!canClean}
            onClick={() => { if (canClean) void request('clearAndroidStorage') }}>确认清理</button>
          <button type="button" ref={cancel} className="btn-quiet" onClick={dismiss}>取消</button>
        </div>
      </div> : <div className="storage-actions">
        <button type="button" ref={scan} className="btn-quiet" disabled={pending}
          onClick={() => void request('getAndroidStorage')}>重新扫描</button>
        <button type="button" ref={clean} className="btn-solid" disabled={!canClean}
          onClick={() => { if (canClean) change('confirm') }}>清理暂存</button>
      </div>}
    </div>
    <div className="storage-note">
      {!confirming && <p>只清理未使用的播放临时文件，不会删除收藏、历史记录或设置。</p>}
      <p>这里不统计全部应用数据，数值与系统的「用户数据」或「缓存」不同。</p>
      {!!data?.protectedBytes && !pending && <p>刚中断的回看文件会短暂保留，可稍后重新扫描。</p>}
    </div>
  </section>
}
