import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  ANDROID_HISTORY_LIMIT, clearAndroidWatchHistory, getAndroidWatchHistory, recordAndroidWatch,
  removeAndroidWatch, type AndroidWatchEntry,
} from '../app/androidWatchHistory'
import { lastSource } from '../app/lastSources'
import { savedRoomKey } from '../core/savedRoomIdentity'
import { douyinDanmakuRoom } from '../core/sourceDanmaku'
import type { SourceRole } from '../core/types'
import type { RoleState } from '../media/mediaEngine'
import { Icon, Sheet } from './kit'
import { androidLoadError, PLATFORM_LABEL, ROLE_LABEL, useSourceLoader } from './sources'
import { isRoomPlatform } from './streams/combos'
import './AndroidHistorySheet.css'

const changes = new EventTarget()
const readFailed = '未能读取本机历史记录'

/** One write when each slot actually starts playing. Resolving another room
 * changes sourceRevision before we know it works, often leaving the old frame
 * on screen. Dedupe by room, not revision, so failure, quality changes and
 * pausing after a clear never bring a deleted entry back. */
export function useAndroidHistoryRecorder(
  android: boolean, role: SourceRole,
  media: Pick<RoleState, 'status' | 'descriptor' | 'paused' | 'firstFrame' | 'buffering' | 'seeking' | 'currentTime'>,
  audioOnly = false,
) {
  const previous = useRef<string | null>(null)
  const empty = media.status === 'empty'
  const audible = audioOnly && !media.buffering && !media.seeking && media.currentTime > 0
  const active = android && media.status === 'ready' && !media.paused && (media.firstFrame || audible)
    ? media.descriptor : null
  useEffect(() => {
    if (empty) previous.current = null
    if (!active) return
    if (!active.platform || ['direct', 'file', 'test'].includes(active.platform)) {
      previous.current = null
      return
    }
    // The public Douyin WebID survives stream restarts. sourceRoom can be
    // a one-off broadcast ID, and a shared short link can expire.
    const webId = active.platform === 'douyin' ? douyinDanmakuRoom(active)?.slice('douyin:'.length) : null
    const douyuId = active.platform === 'douyu' ? active.danmakuRoom ?? active.sourceRoom : null
    const canonical = webId ? 'https://live.douyin.com/' + webId
      : douyuId && /^[1-9]\d{0,11}$/.test(douyuId) ? 'https://www.douyu.com/' + douyuId : null
    const source = lastSource(canonical ? { ...active, input: canonical } : active)
    if (!source) return
    const key = new Date().toDateString() + ':' + savedRoomKey(source.platform, source.input)
    if (previous.current === key) return
    previous.current = key
    void recordAndroidWatch(source, role).then(() => changes.dispatchEvent(new Event('change')))
      .catch(() => { /* A failed history write must not interrupt the live stream. */ })
  }, [active, role, empty])
}

function dateLabel(at: number, now: Date) {
  const date = new Date(at)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const day = (date.getMonth() + 1) + '月' + date.getDate() + '日'
  if (date.toDateString() === now.toDateString()) return '今天 · ' + day
  if (date.toDateString() === yesterday.toDateString()) return '昨天 · ' + day
  return date.getFullYear() === now.getFullYear() ? day : date.getFullYear() + '年' + day
}

function clock(at: number) {
  const date = new Date(at)
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

function roomName(room: AndroidWatchEntry) {
  const platform = PLATFORM_LABEL[room.platform]
  const label = room.streamerName || room.label
  const name = label.startsWith(platform + ' ') ? label.slice(platform.length).trim() : label === platform ? '' : label
  if (name && name !== '直播') return name.replace(/^\/\s+/, '')
  const publicCode = room.platform === 'youtube' ? /(?:[?&]v=|\/channel\/|\/@)([A-Za-z0-9._-]+)/.exec(room.input)?.[1] : null
  return room.displayRoom || publicCode || platform + '直播'
}

type Confirm = { kind: 'clear' } | { kind: 'delete'; id: string }

// Studio receives each media tick. Don't redraw up to 200 entries on every tick.
export const AndroidHistorySheet = memo(function AndroidHistorySheet({ onClose }: { onClose: () => void }) {
  const loader = useSourceLoader()
  const [rooms, setRooms] = useState<AndroidWatchEntry[] | null>(null)
  const [date, setDate] = useState('')
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [working, setWorking] = useState('')
  const [error, setError] = useState('')
  const [failedRole, setFailedRole] = useState<SourceRole | null>(null)
  const [refresh, setRefresh] = useState(0)
  const mounted = useRef(false)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    mounted.current = true
    const reload = () => setRefresh(n => n + 1)
    changes.addEventListener('change', reload)
    return () => {
      mounted.current = false
      changes.removeEventListener('change', reload)
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    void getAndroidWatchHistory().then(items => {
      if (!cancelled) {
        setRooms(items)
        setError(prev => prev === readFailed ? '' : prev)
      }
    }).catch(() => {
      if (!cancelled) setError(readFailed)
    })
    return () => { cancelled = true }
  }, [refresh])

  const dates = useMemo(() => {
    const days = new Map<string, AndroidWatchEntry[]>()
    const now = new Date()
    for (const room of rooms ?? []) {
      const day = dateLabel(room.watchedAt, now)
      if (!days.has(day)) days.set(day, [])
      days.get(day)!.push(room)
    }
    return days
  }, [rooms])
  const selected = dates.has(date) ? date : ''
  const resetMessage = () => { setError(''); setFailedRole(null) }
  const busy = Boolean(working)
  const back = () => { if (confirm) setConfirm(null); else onClose() }

  const erase = async (choice: Confirm) => {
    if (busy) return
    setWorking('erase')
    resetMessage()
    try {
      if (choice.kind === 'clear') await clearAndroidWatchHistory()
      else await removeAndroidWatch(choice.id)
      if (!mounted.current) return
      setRooms(old => choice.kind === 'clear' ? [] : (old ?? []).filter(item => item.id !== choice.id))
      // An in-flight first-frame refresh may have raced the deletion.
      setRefresh(n => n + 1)
    } catch {
      setError('删除失败，请稍后重试')
    } finally {
      setWorking('')
      setConfirm(null)
    }
  }

  const watch = async (room: AndroidWatchEntry, role: SourceRole) => {
    if (busy || loader.state[role].busy) return
    setWorking(room.id + ':' + role)
    setConfirm(null)
    resetMessage()
    try {
      const ok = await loader.loadInput(role, room.input, isRoomPlatform(room.platform) ? room.platform : undefined)
      if (!mounted.current) return
      if (ok) onClose()
      else setFailedRole(role)
    } catch {
      setError('未能载入直播间，请稍后重试')
    } finally {
      setWorking('')
    }
  }

  const prompt = (choice: Confirm) => (
    <div className="ah-prompt">
      <button type="button" disabled={busy} onClick={() => setConfirm(null)}>取消</button>
      <button type="button" disabled={busy} className="ah-danger" onClick={() => void erase(choice)}>
        {choice.kind === 'clear' ? '确认清空' : '确认删除'}
      </button>
    </div>
  )
  const clearPrompt = (
    <div className="ah-confirm-clear">
      <p>清空全部日期的观看记录？收藏和「恢复上次」不受影响。</p>
      {prompt({ kind: 'clear' })}
    </div>
  )
  const problem = failedRole && loader.state[failedRole].problem
  const message = error || (problem ? androidLoadError(problem) : failedRole ? '载入失败，请检查开播状态和网络' : '')
  return (
    <Sheet title="历史记录" onClose={back} onAndroidBack={back}>
      <div className="android-history">
        {message && <div className="ah-alert" role="alert">{message}
          {!rooms && !confirm && <button type="button" onClick={() => { resetMessage(); setRefresh(n => n + 1) }}>重试</button>}
        </div>}
        {!rooms && !confirm && !error && <p role="status">正在读取本机历史记录…</p>}
        {!rooms && !confirm && error && <button type="button" onClick={() => setConfirm({ kind: 'clear' })}>清空历史</button>}
        {confirm?.kind === 'clear' && clearPrompt}
        {rooms?.length === 0 && (
          <div className="ah-empty"><Icon name="history" /><strong>还没有观看记录</strong>
            <p>直播间开始播放后，就能在这里按日期找回。</p>
          </div>
        )}
        {rooms && rooms.length > 0 && <>
          {confirm?.kind !== 'clear' && (
            <div className="ah-toolbar">
              {dates.size > 1 ? (
                <select value={selected} aria-label="按日期筛选" onChange={event => {
                  setDate(event.target.value); setConfirm(null); resetMessage()
                  if (list.current) list.current.scrollTop = 0
                }}>
                  <option value="">全部日期</option>
                  {Array.from(dates.keys(), day => <option key={day} value={day}>{day}</option>)}
                </select>
              ) : <span>仅保存在本机</span>}
              <button type="button" disabled={busy} onClick={() => { resetMessage(); setConfirm({ kind: 'clear' }) }}>清空历史</button>
            </div>
          )}
          <div className="ah-list" ref={list}>
            {Array.from(dates, ([day, items]) => selected && selected !== day ? null : (
              <section key={day} className="android-history-day">
                <h3>{day}</h3>
                {items.map(room => (
                  <article className="android-history-row" key={room.id} aria-label={roomName(room)}>
                    <div className="ah-description">
                      <h4>{roomName(room)}</h4>
                      <p>{PLATFORM_LABEL[room.platform]} · {clock(room.watchedAt)} · 上次：{ROLE_LABEL[room.role]}</p>
                    </div>
                    {confirm?.kind === 'delete' && confirm.id === room.id ? prompt(confirm) : <>
                      <button type="button" aria-label="删除记录" className="ah-remove" disabled={busy || Boolean(confirm)}
                        onClick={() => { resetMessage(); setConfirm({ kind: 'delete', id: room.id }) }}>
                        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7"
                          strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" /></svg>
                      </button>
                      <div className="ah-actions">
                        {(['official', 'commentary'] as const).map(role => (
                          <button key={role} type="button" disabled={busy || Boolean(confirm) || loader.state[role].busy}
                            onClick={() => void watch(room, role)}>
                            <Icon name={role === 'official' ? 'play' : 'volume'} />
                            {working === room.id + ':' + role ? '载入中…' : '载入' + ROLE_LABEL[role]}
                          </button>
                        ))}
                      </div>
                    </>}
                  </article>
                ))}
              </section>
            ))}
            <p className="ah-footnote">仅在本机保留最近 {ANDROID_HISTORY_LIMIT} 条记录。重新载入会打开当前直播，不是回放。</p>
          </div>
        </>}
      </div>
    </Sheet>
  )
})
