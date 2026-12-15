import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AndroidErrorLog as LogSnapshot } from '../../android-port/android-error-log'
import type { ApiResult } from '../app/apiClient'
import { Switch } from './kit'
import './AndroidErrorLog.css'

type Method = 'getAndroidErrorLog' | 'setAndroidErrorLogEnabled' | 'clearAndroidErrorLog'
type Host = { invoke(method: Method, args?: { enabled: boolean }): Promise<ApiResult<LogSnapshot>> }
type Row = { when: string; category: string; context: string }
type Report = { enabled: boolean; rows: Row[] }

const CATEGORIES = {
  network: '网络连接', resolve: '片源解析', playback: '直播播放', decode: '音视频解码',
  search: '直播搜索', storage: '本地存储', sync: '双路同步', runtime: '应用运行',
}
const PLATFORMS = {
  douyu: '斗鱼', huya: '虎牙', bilibili: '哔哩哔哩', douyin: '抖音', youtube: 'YouTube', twitch: 'Twitch', direct: '纯直播流',
}
const ROLES = { official: '画面', commentary: '解说' }
function label(map: Record<string, string>, value: unknown) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(map, value) ? map[value] : undefined
}

// Both the screen and clipboard use this allowlist. Never render raw host errors,
// extra fields, room URLs or unrecognised identifiers, even from an older build.
function report(value: LogSnapshot): Report {
  if (typeof value?.enabled !== 'boolean' || !Array.isArray(value.entries)) throw new Error()
  const rows: Row[] = []
  for (const entry of value.entries.slice(0, 100)) {
    const category = label(CATEGORIES, entry?.category)
    if (!category || !Number.isSafeInteger(entry.at) || entry.at <= 0 || entry.at > 253402300799999) continue
    const date = new Date(entry.at)
    const when = new Date(entry.at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ')
    const context = [label(PLATFORMS, entry.platform), label(ROLES, entry.role)].filter(Boolean).join(' · ')
    rows.push({ when, category, context })
  }
  return { enabled: value.enabled, rows }
}

function canCopy() {
  try { return window.isSecureContext && typeof navigator.clipboard?.writeText === 'function' }
  catch { return false }
}

export function AndroidErrorLog() {
  const [data, setData] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'storage' | 'unknown' | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [message, setMessage] = useState('')
  const panel = useRef<HTMLElement>(null)
  const version = useRef(0)
  const writing = useRef(false)
  const refreshAfterWrite = useRef(false)

  const request = useCallback(async (method: Method = 'getAndroidErrorLog', enabled?: boolean) => {
    if (writing.current) {
      if (method === 'getAndroidErrorLog') refreshAfterWrite.current = true
      return
    }
    const id = ++version.current
    const update = method !== 'getAndroidErrorLog'
    if (update) {
      writing.current = true
      setBusy(true)
      setConfirm(false)
      setMessage('')
    }
    setFailure(null)
    let storageError = false
    try {
      const host = window.streamSyncer as unknown as Host
      const result = await host.invoke(method, enabled === undefined ? undefined : { enabled })
      if (version.current !== id) return
      if (!result.ok) {
        storageError = result.code === 'error-log-storage'
        throw new Error()
      }
      setData(report(result.value))
      if (method === 'clearAndroidErrorLog') setMessage('已清空本机报错日志。')
    } catch {
      if (version.current !== id) return
      setData(null)
      setFailure(storageError ? 'storage' : 'unknown')
      setConfirm(false)
      setMessage('')
    } finally {
      if (update && version.current === id) {
        writing.current = false
        setBusy(false)
        if (refreshAfterWrite.current) {
          refreshAfterWrite.current = false
          void request()
        }
      }
    }
  }, [])
  useEffect(() => {
    const refresh = () => { void request() }
    refresh()
    window.addEventListener('fy1-android-log-changed', refresh)
    return () => {
      ++version.current
      window.removeEventListener('fy1-android-log-changed', refresh)
    }
  }, [request])
  useLayoutEffect(() => {
    if (!confirm) return
    const dialog = panel.current?.closest('dialog')
    const back = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      setConfirm(false)
    }
    dialog?.addEventListener('fy1-android-back', back, true)
    return () => dialog?.removeEventListener('fy1-android-back', back, true)
  }, [confirm])

  const copy = async () => {
    if (!data?.rows.length || !canCopy()) return
    const text = data.rows.map(row => [row.when, row.category, row.context].filter(Boolean).join(' · ')).join('\n')
    setBusy(true)
    try {
      await navigator.clipboard.writeText(text)
      setMessage('已复制到剪贴板，分享前请核对内容。')
    } catch { setMessage('无法写入剪贴板，请长按下方记录手动复制。') }
    finally { setBusy(false) }
  }
  const erase = confirm ? <>
    <p>清空本机全部报错日志？清空后无法恢复。</p>
    <button type="button" className="btn-quiet" onClick={() => setConfirm(false)}>取消</button>
    <button type="button" className="btn-solid" onClick={() => void request('clearAndroidErrorLog')}>确认清空</button>
  </> : <button type="button" className="btn-quiet" disabled={busy}
    onClick={() => { setMessage(''); setConfirm(true) }}>清空日志</button>
  if (failure) return <section className="android-error-log" ref={panel} aria-label="本机报错日志">
    <p role="alert">{failure === 'storage' ? '无法读写本机日志。请检查剩余空间，或清空日志后重试。' : '无法确认本机日志状态，请重新读取。'}</p>
    <div className="log-actions">
      {!confirm && <button className="btn-quiet" type="button" onClick={() => void request()}>重新读取</button>}
      {failure === 'storage' && erase}
    </div>
  </section>
  if (!data) return <p role="status">正在读取本机报错日志…</p>
  return <section className="android-error-log" ref={panel} aria-label="本机报错日志">
    <Switch label="记录报错" ariaLabel="记录报错" checked={data.enabled} disabled={busy || confirm}
      detail="默认关闭。开启后只在本机保留最近 100 条，不会自动上传。"
      onChange={enabled => void request('setAndroidErrorLogEnabled', enabled)} />
    <p>日志只含时间、错误类型、平台和片源标记（画面或解说），不含房间号、链接或账号。关闭后停止记录，已有日志可手动清空。</p>
    {message && <p role="status">{message}</p>}
    {data.rows.length ? <>
      <div className="log-actions">
        {!confirm && canCopy() && <button type="button" className="btn-quiet" disabled={busy} onClick={() => void copy()}>复制日志</button>}
        {erase}
      </div>
      <ol aria-label="最近报错">
        {data.rows.map(({ when, category, context }, index) => (
          <li key={index}>
            <strong>{category}</strong>
            {context && <span>{context}</span>}
            <time dateTime={when.replace(' ', 'T')}>{when}</time>
          </li>
        ))}
      </ol>
    </> : <p className="log-empty">{data.enabled ? '暂无报错。遇到问题后，可回到这里查看。' : '尚无日志。如需排查问题，请先开启记录，再重复刚才的操作。'}</p>}
  </section>
}
