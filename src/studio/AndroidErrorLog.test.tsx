import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AndroidErrorLog } from './AndroidErrorLog'

const read = 'getAndroidErrorLog'
const toggle = 'setAndroidErrorLogEnabled'
const clear = 'clearAndroidErrorLog'
const row = { at: 1797257358000, category: 'decode', platform: 'douyu', role: 'official' }
const reply = (enabled: boolean, entries: unknown[] = []) => ({ ok: true, value: { enabled, entries } })
const show = (invoke: ReturnType<typeof vi.fn>) => {
  vi.stubGlobal('streamSyncer', { invoke })
  return render(<dialog open><AndroidErrorLog /></dialog>)
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('Android local error log', () => {
  it('reads without opting in, updates only by explicit choice and refreshes without polling', async () => {
    const invoke = vi.fn().mockResolvedValueOnce(reply(false)).mockResolvedValueOnce(reply(true))
      .mockResolvedValueOnce(reply(true, [row])).mockResolvedValueOnce(reply(false, [row]))
    const view = show(invoke)
    const control = await screen.findByRole('switch', { name: '记录报错' })
    expect(control).not.toBeChecked()
    expect(invoke.mock.calls).toEqual([[read, undefined]])
    fireEvent.click(control)
    await waitFor(() => expect(control).toBeChecked())
    expect(invoke).toHaveBeenCalledWith(toggle, { enabled: true })
    act(() => { window.dispatchEvent(new Event('fy1-android-log-changed')) })
    expect(await screen.findByText('音视频解码')).toBeInTheDocument()
    fireEvent.click(control)
    await waitFor(() => expect(control).not.toBeChecked())
    expect(screen.getByText('斗鱼 · 画面')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith(toggle, { enabled: false })
    view.unmount()
    window.dispatchEvent(new Event('fy1-android-log-changed'))
    expect(invoke).toHaveBeenCalledTimes(4)
  })

  it('does not expose links, extra fields, unknown values or raw data on screen or clipboard', async () => {
    const secret = 'https://example.invalid/?private-token'
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const invoke = vi.fn().mockResolvedValue(reply(false, [
      { ...row, message: secret }, { ...row, category: secret }, null, { ...row, at: secret },
      { ...row, category: 'network', platform: secret, role: 'constructor' },
    ]))
    show(invoke)
    await screen.findByText('网络连接')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(document.body).not.toHaveTextContent(secret)
    expect(writeText).not.toHaveBeenCalled()
    click('复制日志')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]![0]).toMatch(/音视频解码 · 斗鱼 · 画面\n.*网络连接$/)
    expect(writeText.mock.calls[0]![0]).not.toMatch(/private-token|constructor/)
    expect(await screen.findByRole('status')).toHaveTextContent('已复制')
  })

  it('hides clipboard on insecure surfaces and confirms clear; Back and cancel are non-destructive', async () => {
    vi.stubGlobal('isSecureContext', false)
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } })
    const invoke = vi.fn().mockResolvedValueOnce(reply(true, [row])).mockResolvedValueOnce(reply(true))
    show(invoke)
    await screen.findByText('音视频解码')
    expect(screen.queryByRole('button', { name: '复制日志' })).toBeNull()
    click('清空日志')
    expect(fireEvent(screen.getByRole('dialog'), new Event('fy1-android-back', { cancelable: true }))).toBe(false)
    click('清空日志')
    click('取消')
    expect(invoke).toHaveBeenCalledTimes(1)
    click('清空日志')
    click('确认清空')
    await screen.findByText('已清空本机报错日志。')
    expect(invoke).toHaveBeenCalledWith(clear, undefined)
    expect(screen.getByRole('switch')).toBeChecked()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('can recover a corrupted store only after explicit confirmation', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ok: false, code: 'error-log-storage', message: 'private-token' })
      .mockResolvedValueOnce(reply(false))
    show(invoke)
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private-token')
    click('清空日志')
    expect(invoke).toHaveBeenCalledTimes(1)
    click('确认清空')
    expect(await screen.findByRole('switch')).not.toBeChecked()
    expect(invoke.mock.calls).toEqual([[read, undefined], [clear, undefined]])
  })

  it('fails closed, hides host errors and retries without changing opt-in', async () => {
    const invoke = vi.fn().mockRejectedValueOnce(new Error('private-token')).mockResolvedValueOnce(reply(false))
    show(invoke)
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private-token')
    expect(screen.queryByRole('switch')).toBeNull()
    click('重新读取')
    expect(await screen.findByRole('switch')).not.toBeChecked()
    expect(invoke.mock.calls).toEqual([[read, undefined], [read, undefined]])
  })
})
