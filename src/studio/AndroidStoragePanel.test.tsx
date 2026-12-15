import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AndroidStoragePanel } from './AndroidStoragePanel'

const sample = {
  ok: true, cleanableBytes: 1_010_000_000, protectedBytes: 5_120_000, clearedBytes: 0,
  skippedCount: 0, partial: false, busy: false,
}
const preview = () => screen.getByRole('button', { name: '清理暂存' })
const confirm = () => screen.getByRole('button', { name: '确认清理' })
const rescan = () => screen.getByRole('button', { name: '重新扫描' })
function show(...responses: unknown[]) {
  const invoke = vi.fn(async (_method: string) => responses.shift())
  vi.stubGlobal('streamSyncer', { invoke })
  const view = render(<dialog open><AndroidStoragePanel /></dialog>)
  return { invoke, ...view }
}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
describe('Android playback storage control', () => {
  it('only scans on entry, previews protected vs reclaimable bytes and never clears via cancel or Back', async () => {
    const { invoke } = show(sample)
    await screen.findByText('1.01 GB')
    expect(screen.getByText('5.12 MB')).toBeInTheDocument()
    expect(screen.getByText(/不会删除收藏、历史记录或设置/)).toBeInTheDocument()
    for (const action of ['cancel', 'back', 'native']) {
      fireEvent.click(preview())
      const cancel = screen.getByRole('button', { name: '取消' })
      expect(cancel).toHaveFocus()
      if (action === 'cancel') fireEvent.click(cancel)
      else {
        const event = new Event(action === 'back' ? 'fy1-android-back' : 'cancel', { cancelable: true })
        fireEvent(screen.getByRole('dialog'), event)
        expect(event.defaultPrevented).toBe(true)
      }
      expect(preview()).toHaveFocus()
    }
    expect(invoke.mock.calls).toEqual([['getAndroidStorage']])
  })

  it('requires confirmation, blocks repeated requests, shows actual cleaned bytes instead of preview', async () => {
    let finish!: (reply: unknown) => void
    const { invoke } = show(sample, new Promise(resolve => { finish = resolve }))
    await screen.findByText('1.01 GB')
    fireEvent.click(preview())
    expect(screen.getByRole('heading', { name: /清理约 1.01 GB/ })).toBeInTheDocument()
    fireEvent.click(confirm())
    expect(rescan()).toBeDisabled()
    expect(preview()).toBeDisabled()
    await act(async () => finish({ ...sample, clearedBytes: 470_000_000, cleanableBytes: 0, skippedCount: 2, partial: true }))
    expect(screen.getByRole('status')).toHaveTextContent('已清理 470 MB')
    expect(screen.getByRole('status')).toHaveTextContent('已跳过 2 项')
    expect(preview()).toBeDisabled()
    expect(invoke.mock.calls).toEqual([['getAndroidStorage'], ['clearAndroidStorage']])
  })

  it('does not allow clearing while active or when nothing is disposable, and refreshes on request', async () => {
    const { invoke } = show({ ...sample, busy: true }, { ...sample, cleanableBytes: 0 }, sample)
    await screen.findByText(/请先关闭画面和解说/)
    expect(preview()).toBeDisabled()
    fireEvent.click(rescan())
    await screen.findByText(/暂无可清理/)
    expect(preview()).toBeDisabled()
    fireEvent.click(rescan())
    await screen.findByText('1.01 GB')
    expect(preview()).toBeEnabled()
    expect(invoke.mock.calls).toEqual([['getAndroidStorage'], ['getAndroidStorage'], ['getAndroidStorage']])
  })

  it.each([
    [{ ok: false, code: 'busy', message: '/private' }, '请先关闭画面和解说'],
    [{ ok: false, code: 'request-timeout', message: '/private' }, '无法确认清理结果'],
    [{ ...sample, cleanableBytes: -1 }, '无法确认清理结果'],
  ])('does not treat failed or invalid cleanup as success', async (response, message) => {
    const { invoke } = show(sample, response)
    await screen.findByText('1.01 GB')
    fireEvent.click(preview())
    fireEvent.click(confirm())
    expect(await screen.findByRole('alert')).toHaveTextContent(String(message))
    expect(screen.queryByText(/private|已清理/)).toBeNull()
    expect(preview()).toBeDisabled()
    expect(rescan()).toBeEnabled()
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('allows a retry after an unsupported host without showing raw data or stale counts', async () => {
    show({ ok: false, message: '/private' }, { ...sample, protectedBytes: 0, cleanableBytes: 40 })
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private')
    expect(preview()).toBeDisabled()
    fireEvent.click(rescan())
    expect(await screen.findByText('40 B')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
