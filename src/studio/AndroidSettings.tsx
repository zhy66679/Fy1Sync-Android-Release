import { useEffect, useId, useLayoutEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SettingsTarget } from './SettingsSheet'
import { remember, remembered } from '../app/remembered'
import { Sheet } from './kit'
import { AndroidBackupPanel } from './AndroidBackupPanel'
import { AndroidStoragePanel } from './AndroidStoragePanel'
import { AndroidErrorLog } from './AndroidErrorLog'
import { ANDROID_CONFIG_ITEMS, AndroidConfigDock, type AndroidConfigId } from './AndroidConfigDock'
import './AndroidSettings.css'

const PLAYBACK = [
  { id: 'quality', label: '画质' }, { id: 'align', label: '同步' },
  { id: 'decoding', label: '解码' }, { id: 'frame-matching', label: '画面匹配' },
] as const
const TOOLS = [
  { id: 'backup', label: '换机备份' }, { id: 'touch', label: '使用指南' },
  { id: 'storage', label: '清理存储' }, { id: 'tools', label: '取流工具' }, { id: 'error-log', label: '报错日志' }, { id: 'about', label: '关于' },
] as const
type Page = Exclude<AndroidConfigId, 'playback' | 'tools'> | typeof PLAYBACK[number]['id'] | typeof TOOLS[number]['id']

// Explicit launcher destinations never depend on which subpage was last visited.
// The pre-dock 'general: tools' link still means the read-only stream inspector.
const LANDING = {
  playback: 'quality', appearance: 'appearance', network: 'network', tools: 'backup',
} as const satisfies Record<AndroidConfigId, Page>

function contextualHelp(target: SettingsTarget): boolean {
  return target.section === 'accounts' || target.section === 'records' || target.section === 'insights'
    || target.focusFeedback !== undefined || !!target.feedbackTrigger
    || target.general === 'capture' || target.general === 'pip'
}

function resolveTarget(target: SettingsTarget): Page {
  if (target.androidConfig) return LANDING[target.androidConfig]
  if (target.section === 'frame-matching') return 'frame-matching'
  if (contextualHelp(target)) return 'touch'
  const wanted = target.general ?? remembered<string>('android-settings:last') ?? remembered<string>('android-settings:general')
  if (wanted === 'shortcuts' || wanted === 'help') return 'touch'
  return PLAYBACK.find(tab => tab.id === wanted)?.id ?? TOOLS.find(tab => tab.id === wanted)?.id
    ?? (wanted === 'network' || wanted === 'appearance' ? wanted : 'quality')
}

function SecondaryTabs<T extends string>({ id, label, items, current, select }: {
  id: string; label: string; items: readonly { id: T; label: string }[]
  current: T; select: (key: T) => void
}): ReactNode {
  function move(event: KeyboardEvent<HTMLElement>) {
    const index = items.findIndex(item => current === item.id)
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!delta && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    event.stopPropagation()
    const destination = items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + delta + items.length) % items.length]!
    select(destination.id)
    document.getElementById(id + '-' + destination.id)?.focus()
  }
  return <nav role="tablist" aria-label={label} aria-orientation="horizontal" onKeyDown={move}>
    {items.map(({ id: key, label: title }) => (
      <button key={key} id={id + '-' + key} type="button" role="tab" tabIndex={key === current ? 0 : -1}
        aria-label={title} aria-selected={key === current} aria-controls={id} onClick={() => select(key)}>
        {label === '工具' && title.length === 4 ? <span>
          {key === 'storage' || key === 'tools'
            ? <>{title.slice(0, 2)}<span className="long-tool-label">{title.slice(2)}</span></>
            : <><span className="long-tool-label">{title.slice(0, 2)}</span>{title.slice(2)}</>}
        </span> : title}
      </button>
    ))}
  </nav>
}

const TOUCH_GUIDE = [
  ['开始观看', [
    ['添加画面', '点「画面」或「解说」旁的「导入」，粘贴链接或输入房间号。点「载入」后，再点右下角圆形播放键（▶）。', 'M9 15l6-6M7 11l-2 2a4 4 0 0 0 6 6l2-2m-2-10 2-2a4 4 0 0 1 6 6l-2 2'],
    ['海外直播缓冲', 'YouTube 和 Twitch 的普通 HLS 直播会先缓冲约 6 秒的内容，减少短时卡顿。模拟测试中，起播比原来多等约 1 秒，实际耗时因线路而异。此优化不会降低画质。', 'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 7v5l3 2'],
    ['退出单路片源', '在首页点「画面」或「解说」卡片右侧的 ×，只退出该路。正在载入时也能退出，不影响另一路和收藏。', 'M6 6l12 12M18 6L6 18'],
    ['寻找直播间', '点「搜索直播间」，输入主播名或关键词。也可以从「收藏夹」或「历史记录」打开直播间。本版不提供在线赛程。观看 CS2 比赛时，请直接粘贴直播间链接。', 'M16 16l5 5M3 10a7 7 0 1 0 14 0 7 7 0 0 0-14 0'],
    ['返回上一级', '侧滑或按系统返回键，先关弹窗，再退出全屏。切换底部栏目后，返回一次就能回到打开面板前的界面。', 'M10 5l-7 7 7 7M3 12h11a6 6 0 0 1 6 6'],
  ]],
  ['全屏播放', [
    ['播放控件', '轻点画面显示控件，再点一次收起。播放中静置约 3 秒也会自动收起。点分辨率查看画质与线路，点「更多 → 统计」查看播放统计。观看时，点「更多 → 设置」打开首页底栏的四个栏目。', 'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M10 8l6 4-6 4z'],
    ['回看直播', '在可回看范围内拖动进度条，松手后跳转。', 'M3 12h4m6 0h8M10 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6'],
    ['回到直播', '点「追新」回到最新直播进度。', 'M4 6l9 6-9 6zM19 6v12'],
  ]],
  ['双路直播', [
    ['同步画面', '点「解说」添加同一场比赛的另一路直播。两路有相同画面时，可自动对齐。点左上角任一片源可开小画面；按住拖动，轻点互换主副。', 'M4 10a8 8 0 0 1 14-3l2 2m0-5v5h-5M20 14a8 8 0 0 1-14 3l-2-2m0 5v-5h5'],
    ['手动微调', '在「播放 → 同步」开启「显示手动调整按钮」。长按回退按钮连续调整，点中间数字可输入秒数。', 'M3 8h5m4 0h9M10 5v6M3 16h10m4 0h4M15 13v6'],
    ['调节音量', '单路点「声音」调音量或静音。两路都就绪后，默认只听解说，点「自动对齐」左侧的「声音」可分别调音量。', 'M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12'],
  ]],
  ['外观与数据', [
    ['更改主题色', '在底栏「外观」选预设或自定义色值。「恢复默认」回到桃粉，不会改变直播画面颜色。', 'M12 3a9 9 0 1 0 9 9M12 7v10m-5-5h10'],
    ['清理存储', '先点 × 关闭画面和解说，再到「工具 → 清理存储」确认清理。只移除未使用的临时文件，不会删除收藏、历史记录或设置。', 'M4 12l3-8h10l3 8M4 12h16v8H4zM8 16h1m3 0h1'],
    ['迁移收藏与设置', '在「工具 → 换机备份」导出文件，再在新设备导入。观看历史、账号和代理地址不会迁移。', 'M4 16v4h16v-4M12 3v12m-4-4 4 4 4-4'],
  ]],
] as const

function AndroidTouchGuide(): ReactNode {
  return <div className="android-touch-guide">
    {TOUCH_GUIDE.map(([title, rows]) => <section key={title}>
      <h3>{title}</h3>
      <dl>{rows.map(([label, text, path]) => <div key={label}>
        <dt>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor"
            strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" fill="none"><path d={path} /></svg>
          {label}
        </dt>
        <dd>{text}</dd>
      </div>)}</dl>
    </section>)}
  </div>
}

const HELP = [
  ['accounts', '账号与画质', '请只观看有权访问的直播。安卓版暂不支持账号登录或导入，默认优先选择本应用可获取、设备能播放的最高公开档位。要沿用手选档位，可在「播放 → 画质」开启「记住上次画质」。若需登录或会员权限，请在官方应用观看。'],
  ['backup', '换机与隐私', '在「工具 → 换机备份」导出收藏和设置，再到新设备导入。文件未加密，请妥善保管。代理地址、账号和历史记录不会迁移。'],
  ['records', '弹幕记录', '在支持的直播间可打开实时弹幕。安卓版暂不保存弹幕历史，也不能收藏单条弹幕。要保存直播间，请使用「收藏」。'],
  ['insights', '房间数据', '安卓版暂不提供房间统计。想找主播或再次观看，可在「添加直播间」里打开搜索或收藏。'],
  ['capture', '截图与画中画', '请使用设备自带的截图功能。安卓版暂不支持录制 GIF 和增强画中画。'],
  ['feedback', '反馈问题', '请记录版本、设备型号、平台和操作步骤。可在「工具 → 报错日志」开启本机记录，默认关闭。分享截图前请遮挡账号及私密链接。'],
] as const

function AndroidHelp({ target }: { target: SettingsTarget }): ReactNode {
  const first = target.focusFeedback !== undefined || target.feedbackTrigger ? 'feedback'
    : target.general === 'capture' || target.general === 'pip' ? 'capture' : target.section
  const rows = [...HELP.filter(([id]) => id === first), ...HELP.filter(([id]) => id !== first)]
  return <section className="group" aria-label="功能说明">
    {rows.map(([key, title, text]) => <div className="android-settings-tip" key={key}>
      <h3>{title}</h3><p className="muted">{text}</p>
    </div>)}
  </section>
}

// Sheet defers mounting its content until the modal opens. A callback ref also
// observes the first page when a user goes straight to a form via the dock.
function observePanel(panel: HTMLDivElement | null) {
  // Rotation and the IME can shrink the panel after the browser has focused the field.
  // Scroll only this pane, not the whole sheet (which would also move its header).
  if (!panel) return
  const viewport = window.visualViewport
  const reveal = () => {
    const field = document.activeElement
    if (!field || !panel.contains(field) || !field.matches('input[type="text"], input[type="number"], input[type="url"], textarea')) return
    const rect = field.getBoundingClientRect()
    const bounds = panel.getBoundingClientRect()
    const top = Math.max(bounds.top, viewport?.offsetTop ?? 0)
    const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight)
    if (bottom <= top) return
    const gap = Math.min(8, Math.max(0, (bottom - top - rect.height) / 2))
    if (rect.top < top) panel.scrollTop -= Math.ceil(top - rect.top + gap)
    else if (rect.bottom > bottom) panel.scrollTop += Math.ceil(rect.bottom - bottom + gap)
  }
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reveal) : null
  observer?.observe(panel)
  viewport?.addEventListener('resize', reveal)
  panel.addEventListener('focusin', reveal)
  return () => {
    observer?.disconnect()
    viewport?.removeEventListener('resize', reveal)
    panel.removeEventListener('focusin', reveal)
  }
}

export function AndroidSettings({ target, onClose, onReplay, pages }: {
  onReplay?: () => void
  target: SettingsTarget; onClose: () => void; pages: Record<Exclude<Page, 'backup' | 'touch' | 'storage' | 'error-log'>, ReactNode>
}): ReactNode {
  const primaryId = useId()
  const secondaryId = useId()
  // Both tab rows select content within one sheet. Only actual child layers
  // (e.g. a backup confirmation) may consume Back before the sheet closes.
  const [page, selectPage] = useState<Page>(() => resolveTarget(target))
  useLayoutEffect(() => {
    selectPage(resolveTarget(target))
  }, [target])
  const playback = PLAYBACK.find(item => item.id === page)
  const utility = TOOLS.find(item => item.id === page)
  const primary = ANDROID_CONFIG_ITEMS.find(item => item.id === (playback ? 'playback' : utility ? 'tools' : page))!
  const secondary = playback ? PLAYBACK : utility ? TOOLS : null
  const helpFirst = contextualHelp(target)
  useEffect(() => {
    if (playback) remember('android-settings:general', playback.id)
    if (page !== 'touch' || !helpFirst) remember('android-settings:last', page)
  }, [playback, page, helpFirst])
  const open = (id: AndroidConfigId) => {
    if (id === primary.id) return
    const previous = remembered<string>('android-settings:general')
    selectPage(id === 'playback' ? PLAYBACK.find(item => item.id === previous)?.id ?? LANDING.playback : LANDING[id])
  }
  return <Sheet title={primary.label} onClose={onClose} wide>
    <div className="settings android-settings">
      <AndroidConfigDock placement="sheet" active={primary.id} onSelect={open} controls={primaryId} idPrefix={primaryId} />
      <div className="settings-body" id={primaryId} role="tabpanel" aria-label={primary.label}
        aria-labelledby={primaryId + '-' + primary.id}>
        {secondary && <div className="side-nav">
          <SecondaryTabs<Page> id={secondaryId} label={primary.label} items={secondary} current={page} select={selectPage} />
        </div>}
        <div key={page} ref={observePanel} id={secondaryId} className="side-panel" tabIndex={0} data-page={page}
          role={secondary ? 'tabpanel' : undefined} aria-label={playback?.label ?? utility?.label}>
          <div className="settings-page">
            {page === 'backup' ? <AndroidBackupPanel />
              : page === 'storage' ? <AndroidStoragePanel />
              : page === 'error-log' ? <AndroidErrorLog />
              : page === 'touch' ? <>
                {helpFirst && <AndroidHelp target={target} />}
                {onReplay && <button type="button" className="btn-quiet" onClick={onReplay}>重看新手引导</button>}
                <AndroidTouchGuide />
                {!helpFirst && <AndroidHelp target={target} />}
              </> : pages[page]}
          </div>
        </div>
      </div>
    </div>
  </Sheet>
}
