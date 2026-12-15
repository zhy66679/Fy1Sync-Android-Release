import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '../app/SessionContext'
import { Session } from '../app/session'
import { forgetAll, remember, remembered } from '../app/remembered'
import { loadSettings } from '../app/settings'
import { SettingsSheet, type SettingsTarget } from './SettingsSheet'

// The backup form has its own host/file tests. Keep navigation tests independent
// of native bridges, and assert the form is mounted only on the backup page.
vi.mock('./AndroidBackupPanel', () => ({
  AndroidBackupPanel: () => <section aria-label="备份表单" />,
}))
const invoke = vi.fn(async () => ({ ok: false, code: 'not-available' }))
let session: Session
beforeEach(() => {
  forgetAll()
  document.documentElement.dataset.fy1Android = 'true'
  vi.stubGlobal('streamSyncer', { invoke })
  session = new Session({ createSampler: () => null })
  invoke.mockClear()
})
afterEach(() => {
  cleanup()
  session.dispose()
  delete document.documentElement.dataset.fy1Android
  vi.unstubAllGlobals()
})
function sheet(target: SettingsTarget, onClose: () => void = () => {}) {
  return <SessionProvider session={session}>
    <SettingsSheet target={target} room="321" onClose={onClose} onWatch={() => {}} onFill={() => {}} />
  </SessionProvider>
}
describe('Android settings routes', () => {
  it.each([
    ['1.0.16-rc.1', 'Android 1.0.16-rc.1'],
    ['1.0.16-rc.2', 'Android 1.0.16-rc.2'],
    ['1.0.16-rc.6', 'Android 1.0.16-rc.6'],
    ['1.0.16-rc.7', 'Android 1.0.16-rc.7'],
    ['1.0.1', 'Android 1.0.1'],
    ['1.0.0', 'Android 1.0.0'],
    ['0.9.2-android-dev32', 'Android 测试版 Test32'],
  ])('uses the installed Android build, not the upstream version, for %s', async (versionName, label) => {
    vi.stubGlobal('streamSyncer', { invoke: async (method: string) => {
      expect(method).toBe('getAndroidBuildInfo')
      return { ok: true, value: { versionName } }
    } })
    render(sheet({ section: 'general', general: 'about' }))
    const about = screen.getByRole('tabpanel', { name: '关于' })
    expect(await within(about).findByText(label)).toBeInTheDocument()
    for (const term of [
      'Fy1Sync Android', 'zhy 基于 Fy1ng 及贡献者的 Fy1Sync 0.9.2 源码', '独立安卓移植版（非官方）', 'GPL-3.0-or-later',
      'Copyright (C) 2026 Fy1ng', '安卓适配中的原创部分 Copyright (C) 2026 zhy',
      '后续可能很少更新', '欢迎 Fork 项目', '继续维护', '修改和再分发', '注明改动及日期', '不提供担保', 'assets/licenses/',
      'Android 8.0', 'arm64-v8a', '手机和平板', '解说', '系统 WebView', '需要联网', '平台访问权限',
      'K100PM', '小米平板 7 Ultra', '澎湃 OS 4', '从 1.0.16-rc.6 覆盖升级到 1.0.16-rc.7', '两台设备均保留原有设置，且可正常播放', '其他机型不保证完全适配', '换机备份',
    ]) {
      expect(about).toHaveTextContent(term)
    }
    expect(about).not.toHaveTextContent(/检查更新|桌面更新器|实机试用|实测通过|已通过真机验证|本版真机结果待确认|正式版已通过真机测试/)
  })
  it('distinguishes unreadable proxy settings from current network and allows explicit clearing', async () => {
    const dispatch = vi.fn(async (method: string) => method === 'getAndroidMediaRouting'
      ? { ok: false, message: '已保存的代理无法读取' }
      : { ok: true, value: { foreignProxyUrl: '' } })
    vi.stubGlobal('streamSyncer', { invoke: dispatch })
    render(sheet({ section: 'general', general: 'network' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('已保存的代理无法读取')
    expect(screen.queryByText(/使用设备当前网络/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '清除代理' }))
    expect(await screen.findByText(/已保存。重新载入/)).toBeInTheDocument()
    expect(dispatch).toHaveBeenCalledWith('setAndroidMediaRouting', { foreignProxyUrl: '' })
    expect(screen.getByText(/使用设备当前网络/)).toBeInTheDocument()
  })
  it('keeps one horizontal dock and lets Back close the sheet after switching either row of tabs', () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      media, matches: media.includes('min-width'), addEventListener() {}, removeEventListener() {},
    }))
    const onClose = vi.fn()
    const { container } = render(sheet({ section: 'general', general: 'quality' }, onClose))
    const dialog = container.querySelector<HTMLDialogElement>('dialog:has(.android-settings)')!
    const dock = within(dialog).getByRole('tablist', { name: '设置分区' })
    expect(dock).toHaveAttribute('data-config-dock', 'sheet')
    expect(dock).toHaveAttribute('aria-orientation', 'horizontal')
    expect(within(dock).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['播放', '外观', '网络', '工具'])
    const tap = (name: string) => fireEvent.click(within(dialog).getByRole('tab', { name }))
    const back = () => fireEvent(dialog, new Event('fy1-android-back', { cancelable: true }))
    const check = (name: string, page: string) => {
      expect(dialog).toHaveAccessibleName(name)
      expect(within(dialog).getByRole('heading', { level: 2 })).toHaveTextContent(name)
      const selected = within(dock).getByRole('tab', { selected: true })
      expect(selected).toHaveAccessibleName(name)
      const body = within(dialog).getByRole('tabpanel', { name })
      expect(selected).toHaveAttribute('aria-controls', body.id)
      expect(body).toHaveAttribute('aria-labelledby', selected.id)
      expect(body.querySelector('.side-panel')).toHaveAttribute('data-page', page)
    }
    check('播放', 'quality')
    tap('同步')
    tap('外观')
    tap('播放')
    check('播放', 'align')
    tap('工具')
    check('工具', 'backup')
    expect(within(dialog).getByRole('region', { name: '备份表单' })).toBeInTheDocument()
    tap('使用指南')
    tap('工具')
    check('工具', 'touch')
    expect(within(dialog).queryByRole('region', { name: '备份表单' })).not.toBeInTheDocument()
    // No tab consumes the bridge event. Native dialog cancellation closes
    // the sheet directly; it must not render any of the intermediate tabs.
    expect(back()).toBe(true)
    check('工具', 'touch')
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('always opens the backup form from Tools even after a visit to another tool', () => {
    remember('android-settings:last', 'tools')
    render(sheet({ section: 'general', androidConfig: 'tools' }))
    const tabs = within(screen.getByRole('tablist', { name: '工具' })).getAllByRole('tab')
    expect(tabs.map(tab => tab.textContent)).toEqual(['换机备份', '使用指南', '清理存储', '取流工具', '报错日志', '关于'])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(tabs[1]!)
    expect(screen.getByRole('tabpanel', { name: '使用指南' })).toHaveTextContent('账号与画质')
    fireEvent.click(screen.getByRole('tab', { name: '外观' }))
    fireEvent.click(screen.getByRole('tab', { name: '工具' }))
    expect(screen.getByRole('tabpanel', { name: '换机备份' })).toBeInTheDocument()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('retains old frame-matching, tool status and version deep links without changing the new destinations', () => {
    remember('android-settings:last', 'align')
    const view = render(sheet({ section: 'general', androidConfig: 'playback' }))
    const selected = (name: string) => expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
    selected('画质')
    view.rerender(sheet({ section: 'frame-matching' }))
    selected('播放')
    selected('画面匹配')
    view.rerender(sheet({ section: 'general', general: 'tools' }))
    selected('工具')
    selected('取流工具')
    view.rerender(sheet({ section: 'general', general: 'about' }))
    selected('工具')
    selected('关于')
    view.rerender(sheet({ section: 'general', androidConfig: 'tools' }))
    selected('换机备份')
  })

  it('uses independent arrow-key navigation for the two tab rows', () => {
    render(sheet({ section: 'general', androidConfig: 'playback' }))
    const tab = (name: string) => screen.getByRole('tab', { name })
    fireEvent.keyDown(tab('播放'), { key: 'ArrowLeft' })
    expect(tab('工具')).toHaveFocus()
    expect(tab('换机备份')).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(tab('换机备份'), { key: 'ArrowRight' })
    expect(tab('使用指南')).toHaveFocus()
    expect(tab('使用指南')).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(tab('工具'), { key: 'Home' })
    expect(tab('播放')).toHaveFocus()
    expect(tab('画质')).toHaveAttribute('aria-selected', 'true')
  })

  it('reveals a focused draft on a directly opened form when the keyboard resizes the viewport', () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
    vi.stubGlobal('visualViewport', viewport)
    render(sheet({ section: 'general', general: 'appearance' }))
    const panel = screen.getByRole('tabpanel', { name: '外观' }).querySelector<HTMLElement>('.side-panel')!
    const input = screen.getByLabelText('自定义颜色')
    vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 400, 240, 48))
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 56, 390, 600))
    input.focus()
    fireEvent.change(input, { target: { value: '#123AB' } })
    expect(panel.scrollTop).toBe(0)
    viewport.height = 320
    viewport.dispatchEvent(new Event('resize'))
    expect(panel.scrollTop).toBe(136)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('#123AB')
  })


  it.each(['target', 'last', 'general'])('redirects the old shortcuts %s to the touch guide', (source) => {
    if (source === 'last') remember('android-settings:last', 'shortcuts')
    if (source === 'general') remember('android-settings:general', 'shortcuts')
    render(sheet({ section: 'general', general: source === 'target' ? 'shortcuts' : undefined }))
    expect(screen.getByRole('tab', { name: '工具' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: '使用指南' })).toHaveAttribute('aria-selected', 'true')
    const panel = screen.getByRole('tabpanel', { name: '使用指南' })
    expect(panel).toHaveTextContent('更多 → 设置')
    for (const term of ['主播名或关键词', '轻点画面', '再点一次', '静置约 3 秒', '拖动进度条', '追新', '自动对齐', '显示手动调整按钮', '更多', '有权访问', '暂不支持账号登录', '换机备份', '未加密']) {
      expect(panel).toHaveTextContent(term)
    }
    expect(screen.queryByRole('tab', { name: '快捷键' })).not.toBeInTheDocument()
    expect(panel.querySelector('.shortcut-table, kbd, input, button')).toBeNull()
    expect(panel).not.toHaveTextContent(/快捷键|Shift|抖音/)
    expect(remembered('android-settings:last')).toBe('touch')
    // The relocated guide cannot become the remembered Playback tab.
    fireEvent.click(screen.getByRole('tab', { name: '播放' }))
    expect(screen.getByRole('tab', { name: '画质' })).toHaveAttribute('aria-selected', 'true')
    expect(remembered('android-settings:general')).toBe('quality')
    expect(invoke).not.toHaveBeenCalled()
  })
  it('exposes the touch step without changing saved keyboard preferences', () => {
    const shortcuts = { ...session.settings.shortcuts, autoAlign: ['KeyJ'] }
    session.updateSettings({ shortcuts, shortcutsEnabled: false, smallStepSeconds: 0.25, largeStepSeconds: 5 })
    render(sheet({ section: 'general', general: 'quality' }))
    const tabs = within(screen.getByRole('tablist', { name: '播放' })).getAllByRole('tab')
    expect(tabs.map(tab => tab.textContent)).toEqual(['画质', '同步', '解码', '画面匹配'])
    fireEvent.click(screen.getByRole('tab', { name: '同步' }))
    expect(screen.getByRole('tabpanel', { name: '同步' })).not.toHaveTextContent(/快捷键|Shift|单击步长/)
    const steps = screen.getByRole('radiogroup', { name: '轻点步长' })
    fireEvent.click(within(steps).getByRole('radio', { name: '10 秒' }))
    expect(loadSettings()).toMatchObject({ shortcuts, shortcutsEnabled: false, smallStepSeconds: 0.25, largeStepSeconds: 10 })
  })
  it.each([
    [{ section: 'accounts', account: 'douyu' }, '账号与画质'],
    [{ section: 'records', records: { tab: 'history' } }, '弹幕记录'],
    [{ section: 'insights' }, '房间数据'],
    [{ section: 'general', general: 'capture' }, '截图与画中画'],
    [{ section: 'general', general: 'pip' }, '截图与画中画'],
    [{ section: 'general', general: 'about', focusFeedback: 1 }, '反馈问题'],
  ] as [SettingsTarget, string][])('opens help instead of a non-functional desktop form: %j', (target, heading) => {
    render(sheet(target))
    expect(screen.getByRole('tab', { name: '使用指南' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('heading', { level: 3 })[0]).toHaveTextContent(heading)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(invoke).not.toHaveBeenCalled()
  })
  it('ignores stale desktop keys, supports a new live target, and preserves valid navigation', () => {
    remember('android-settings:last', 'pip')
    remember('android-settings:general', 'capture')
    const view = render(sheet({ section: 'general' }))
    const tab = (name: string) => screen.getByRole('tab', { name })
    expect(tab('画质')).toHaveAttribute('aria-selected', 'true')
    view.rerender(sheet({ section: 'general', general: 'align' }))
    expect(tab('同步')).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(tab('外观'))
    expect(screen.getByLabelText('自定义颜色')).toBeInTheDocument()
    fireEvent.click(tab('播放'))
    expect(tab('同步')).toHaveAttribute('aria-selected', 'true')
  })
})
