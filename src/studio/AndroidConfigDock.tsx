import { useId, type KeyboardEvent } from 'react'
import './AndroidConfigDock.css'

export const ANDROID_CONFIG_ITEMS = [
  { id: 'playback', label: '播放', path: 'M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM10 8l5 3-5 3zM9 21h6' },
  { id: 'appearance', label: '外观', path: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1.5 1.4-2.7C12.3 16 14 15 16 15h1a4 4 0 0 0 4-4c0-4-4.1-8-9-8M7 10h.5m3-3h.5m3.5.5h.5M17 11h.5M7 14h.5' },
  { id: 'network', label: '网络', path: 'M3 12h18m-9-9c-5 5-5 13 0 18 5-5 5-13 0-18a9 9 0 1 0 .01 0' },
  { id: 'tools', label: '工具', path: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17h6m-3-3v6' },
] as const

export type AndroidConfigId = typeof ANDROID_CONFIG_ITEMS[number]['id']

interface AndroidConfigDockProps {
  placement: 'intake' | 'sheet'
  active?: AndroidConfigId
  onSelect: (id: AndroidConfigId) => void
  controls?: string
  idPrefix?: string
}

/** The home launcher opens a dialog. Only the dock in that dialog controls a tab panel. */
export function AndroidConfigDock({ placement, active, onSelect, controls, idPrefix }: AndroidConfigDockProps) {
  const generatedId = useId()
  const prefix = idPrefix ?? controls ?? generatedId
  const sheet = placement === 'sheet'
  const current = active ?? (sheet ? 'playback' : undefined)
  const index = ANDROID_CONFIG_ITEMS.findIndex(item => item.id === current)

  function move(event: KeyboardEvent<HTMLElement>) {
    const count = ANDROID_CONFIG_ITEMS.length
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
      : event.key === 'ArrowRight' ? (index + 1) % count
      : event.key === 'ArrowLeft' ? (index + count - 1) % count : -1
    if (next < 0) return
    event.preventDefault()
    event.stopPropagation()
    const id = ANDROID_CONFIG_ITEMS[next]!.id
    onSelect(id)
    document.getElementById(prefix + '-' + id)?.focus({ preventScroll: true })
  }

  return <nav className="android-config-dock" data-config-dock={placement}
    role={sheet ? 'tablist' : undefined} aria-label={sheet ? '设置分区' : '播放配置'}
    aria-orientation={sheet ? 'horizontal' : undefined} onKeyDown={sheet ? move : undefined}>
    {index >= 0 && <span className="android-config-indicator" aria-hidden="true"
      style={{ transform: 'translateX(' + index * 100 + '%)' }} />}
    {ANDROID_CONFIG_ITEMS.map(({ id, label, path }) => {
      const selected = current === id
      return <button type="button" key={id} id={prefix + '-' + id} data-config-id={id}
        role={sheet ? 'tab' : undefined} tabIndex={sheet && !selected ? -1 : 0}
        aria-controls={controls} aria-selected={sheet ? selected : undefined}
        aria-current={!sheet && selected ? 'true' : undefined} aria-haspopup={sheet ? undefined : 'dialog'}
        onClick={() => onSelect(id)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8"
          strokeLinejoin="round" strokeLinecap="round" fill="none"><path d={path} /></svg>
        <span>{label}</span>
      </button>
    })}
  </nav>
}
