import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  BACKUP_MAX_BYTES, createAndroidBackup, mergeAndroidBackupSettings, parseAndroidBackup, type AndroidBackup,
} from '../app/androidBackup'
import { useSession, useSessionSelector } from '../app/SessionContext'
import { apiClient, type ApiResult } from '../app/apiClient'
import { useSavedRoomsState } from './savedRooms'
import './AndroidBackupPanel.css'

type Outcome = { message: string; failed?: boolean }
type ImportResult = { added: number; duplicates: number; skipped: number }
type AndroidHost = {
  flushAndroidSettings(): Promise<boolean>
  invoke(method: 'importAndroidBackupRooms', rooms: AndroidBackup['rooms']): Promise<ApiResult<ImportResult>>
}
type SaveBridge = { saveJson(id: string, json: string): void }
type Operation = 'export' | 'read' | 'import'

const countSettings = (backup: AndroidBackup) => Object.keys(backup.settings).length
const fail = (message: string): Outcome => ({ message, failed: true })

/** Only a browser preview can download blobs. The installed app needs a confirmed SAF write. */
function downloadPreview(json: string, date: string) {
  if ('Fy1AndroidScreen' in window || /\bwv\b/i.test(navigator.userAgent)) throw new Error()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  a.download = 'Fy1Sync-' + date.slice(0, 10) + '.json'
  try { a.click() } finally { window.setTimeout(() => URL.revokeObjectURL(a.href), 30_000) }
}

export function AndroidBackupPanel() {
  const session = useSession()
  const settings = useSessionSelector(snapshot => snapshot.settings)
  const { rooms, loading, error, retry } = useSavedRoomsState()
  const available = useMemo(() => {
    if (!rooms) return null
    try { return createAndroidBackup(settings, rooms) } catch { return null }
  }, [settings, rooms])
  const [preview, setPreview] = useState<AndroidBackup | null>(null)
  const [withRooms, selectRooms] = useState(false)
  const [withSettings, selectSettings] = useState(false)
  const [status, report] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState<Operation | null>(null)
  const panel = useRef<HTMLElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef<string | null>(null)

  useLayoutEffect(() => {
    // In phone landscape the file picker or confirm button may be below the fold.
    const pane = panel.current?.closest('.side-panel')
    if (pane) pane.scrollTop = 0
  }, [preview, status])

  function finish(result: Outcome | null) {
    pending.current = null
    setBusy(null)
    report(result)
  }

  useLayoutEffect(() => {
    function onSaved(event: Event) {
      const detail = (event as CustomEvent).detail
      if (!pending.current || detail?.id !== pending.current) return
      finish(detail.status === 'saved' ? { message: '备份已保存。把文件传到新设备，再点「导入备份」。' }
        : detail.status === 'cancelled' ? { message: '已取消导出。' }
        : fail('保存失败，请检查剩余空间或换个文件夹。'))
    }
    window.addEventListener('fy1-backup-save-result', onSaved)
    return () => window.removeEventListener('fy1-backup-save-result', onSaved)
  }, [])

  useLayoutEffect(() => {
    if (busy !== 'export') return
    const timer = window.setTimeout(() => finish(fail('未收到保存结果，请先在文件管理器中核对。')), 180_000)
    return () => window.clearTimeout(timer)
  }, [busy])

  // Dismiss just the confirmation step before Back can close the sheet.
  useLayoutEffect(() => {
    const dialog = panel.current?.closest('dialog')
    if (!preview || !dialog) return
    const back = (event: Event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!busy) setPreview(null)
    }
    dialog.addEventListener('fy1-android-back', back, true)
    return () => dialog.removeEventListener('fy1-android-back', back, true)
  }, [preview, busy])

  async function exportBackup() {
    if (busy || preview) return
    setBusy('export')
    report(null)
    try {
      // Re-read at the point of export, not from a possibly stale favorites subscription.
      const reply = await apiClient.feature('listSavedRooms', undefined)
      if (!panel.current) return
      if (!reply.ok || !Array.isArray(reply.value)) return finish(fail('收藏读取失败，未导出备份。请重试。'))
      const backup = createAndroidBackup(session.settings, reply.value)
      const json = JSON.stringify(backup)
      const native = (window as Window & { Fy1AndroidBackup?: SaveBridge }).Fy1AndroidBackup
      if (!native) {
        downloadPreview(json, backup.createdAt)
        return finish({ message: '已发起下载，请在下载列表中核对。' })
      }
      pending.current = crypto.getRandomValues(new Uint32Array(4)).join('-')
      native.saveJson(pending.current, json)
    } catch {
      finish(fail('无法导出备份，请重试或检查应用版本。'))
    }
  }

  async function readFile(file: File) {
    if (busy || preview) return
    setBusy('read')
    report(null)
    if (file.size > BACKUP_MAX_BYTES) return finish(fail('备份文件太大，请选择不超过 512 KB 的文件。'))
    let text: string
    try { text = await file.text() }
    catch { return finish(fail('无法读取文件，请先把备份保存到本机。')) }
    try {
      const backup = parseAndroidBackup(text)
      if (!backup.rooms.length && !countSettings(backup)) return finish(fail('备份里没有可导入的收藏或设置。'))
      selectRooms(backup.rooms.length > 0)
      selectSettings(countSettings(backup) > 0)
      setPreview(backup)
      finish(null)
    } catch (error) {
      finish(fail(error instanceof Error ? error.message : '备份格式无效。'))
    }
  }

  async function applyRooms(host: AndroidHost, backup: AndroidBackup): Promise<Outcome> {
    try {
      const result = await host.invoke('importAndroidBackupRooms', backup.rooms)
      if (result.ok) {
        const { added, duplicates, skipped } = result.value
        if (added) retry() // The file picker may have interrupted the saved-rooms subscription.
        return { message: '收藏新增 ' + added + '，重复 ' + duplicates + (skipped ? '，跳过 ' + skipped + '（已满或不支持）' : '') }
      }
    } catch { /* Do not expose bridge errors or links. */ }
    return fail('未能确认收藏写入，请核对后重试')
  }

  async function applySettings(host: AndroidHost, backup: AndroidBackup): Promise<Outcome> {
    try {
      const merged = mergeAndroidBackupSettings(session.settings, backup.settings)
      // Keep private filters, and avoid resetting the alignment sampler by
      // passing unrelated, unchanged frame regions back to the session.
      const keys = Object.keys(backup.settings) as (keyof typeof merged)[]
      const changed = keys.filter(key => JSON.stringify(merged[key]) !== JSON.stringify(session.settings[key]))
      session.updateSettings(Object.fromEntries(changed.map(key => [key, merged[key]])))
    } catch { return fail('应用设置失败，请重试') }
    try {
      if (await host.flushAndroidSettings()) return { message: '已应用 ' + countSettings(backup) + ' 项设置' }
    } catch { /* Session values may be live even if persistence could not be verified. */ }
    return fail('设置已应用，但未确认保存，重启后可能丢失')
  }

  async function confirm() {
    if (!preview || busy || !(withRooms || withSettings)) return
    setBusy('import')
    const host = window.streamSyncer as unknown as AndroidHost
    const results = await Promise.all([
      ...(withRooms ? [applyRooms(host, preview)] : []),
      ...(withSettings ? [applySettings(host, preview)] : []),
    ])
    setPreview(null)
    finish({ message: results.map(item => item.message).join('；') + '。', failed: results.some(item => item.failed) })
  }

  return <section ref={panel} className="android-backup" aria-label="换机备份">
    {status && <p className="backup-result" role={status.failed ? 'alert' : 'status'}>{status.message}</p>}
    {preview ? <div className="backup-card" data-backup-preview="">
      <h3>确认导入内容</h3>
      <p>备份时间：{new Date(preview.createdAt).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
      <label>
        <input type="checkbox" aria-label="合并收藏" checked={withRooms} disabled={!!busy || !preview.rooms.length}
          onChange={event => selectRooms(event.currentTarget.checked)} />
        <span>合并收藏 · {preview.rooms.length} 个<small>保留本机收藏，重复的直播间不再添加。</small></span>
      </label>
      <label>
        <input type="checkbox" aria-label="应用设置" checked={withSettings} disabled={!!busy || !countSettings(preview)}
          onChange={event => selectSettings(event.currentTarget.checked)} />
        <span>应用设置 · {countSettings(preview)} 项<small>替换对应偏好，不改本机代理和登录状态。</small></span>
      </label>
      {!!preview.skippedRooms && <p>另有 {preview.skippedRooms} 个收藏不支持迁移。</p>}
      <div className="backup-actions">
        <button type="button" className="btn-quiet" disabled={!!busy} onClick={() => setPreview(null)}>取消</button>
        <button type="button" className="btn-solid" disabled={!!busy || !(withRooms || withSettings)}
          onClick={confirm}>{busy ? '导入中…' : '确认导入'}</button>
      </div>
    </div> : <>
      <div className="backup-options">
        <section className="backup-card">
          <h3>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" /></svg>
            备份到文件
          </h3>
          {available ? <p>可导出 {available.rooms.length} 个收藏 · {countSettings(available)} 项设置
            {!!available.skippedRooms && <small>另有 {available.skippedRooms} 个收藏不支持迁移。</small>}</p>
            : <p>{loading || (!error && !rooms) ? '正在读取收藏…' : '暂时无法读取完整备份。'}</p>}
          {!available && !loading && (error || rooms)
            ? <button type="button" className="btn-quiet" onClick={retry}>重新读取</button>
            : <button type="button" className="btn-solid" disabled={!!busy || !available}
              onClick={exportBackup}>{busy === 'export' ? '等待保存…' : '导出备份'}</button>}
        </section>
        <section className="backup-card">
          <h3>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" /></svg>
            从文件恢复
          </h3>
          <p>选择旧设备导出的 JSON 文件，确认后再导入。</p>
          <input ref={picker} type="file" accept=".json,application/json" hidden aria-label="选择备份文件"
            onChange={event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void readFile(file)
            }} />
          <button type="button" className="btn-quiet" disabled={!!busy}
            onClick={() => picker.current?.click()}>{busy === 'read' ? '正在读取…' : '导入备份'}</button>
        </section>
      </div>
      <p className="backup-note">文件未加密，不会自动上传。备份不含账号、密码、代理地址、历史记录和带签名的直链。</p>
    </>}
  </section>
}
