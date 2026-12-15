import { memo, useRef, useState } from 'react'
import { useSession, useSessionSelector } from '../app/SessionContext'
import { ANDROID_ACCENTS, DEFAULT_ANDROID_ACCENT, accentHue, androidAccentStyle, hueAccent, parseAndroidAccent } from '../app/androidAccent'

/** Use a native range: some Android WebViews don't implement input[type=color]. */
export const AndroidAppearance = memo(function AndroidAppearance() {
  const session = useSession()
  const saved = useSessionSelector(snapshot => snapshot.settings.androidAccent)
  const [draft, setDraft] = useState(saved)
  const [hue, setHue] = useState(() => accentHue(saved))
  const dragging = useRef(false)
  const parsed = parseAndroidAccent(draft)
  const preview = androidAccentStyle(parsed ?? saved)['--android-accent']
  function apply(color: string, angle = accentHue(color)) {
    setDraft(color)
    setHue(angle)
    if (saved !== color) session.updateSettings({ androidAccent: color })
  }
  return (
    <div className="appearance">
      <div className="appearance-heading">
        <strong>主题色</strong>
        <button type="button" onClick={() => apply(DEFAULT_ANDROID_ACCENT)}>恢复默认</button>
      </div>
      <div className="appearance-palette" role="group" aria-label="预设颜色">
        {ANDROID_ACCENTS.map(({ name, value }) => (
          <button type="button" key={value} aria-pressed={saved === value} onClick={() => apply(value)}>
            <span aria-hidden="true" style={{ background: value }}>{saved === value ? '✓' : ''}</span>
            {name}
          </button>
        ))}
      </div>
      <strong>自定义</strong>
      <input type="range" className="appearance-hue" aria-label="色相" min={0} max={359} value={hue}
        onPointerDown={() => { dragging.current = true }}
        onChange={e => {
          const angle = e.currentTarget.valueAsNumber
          if (dragging.current) {
            setHue(angle)
            setDraft(hueAccent(angle))
          } else apply(hueAccent(angle), angle)
        }}
        onPointerUp={e => {
          dragging.current = false
          const angle = e.currentTarget.valueAsNumber
          apply(hueAccent(angle), angle)
        }}
        onPointerCancel={() => { dragging.current = false; apply(saved) }} />
      <form className="appearance-hex" onSubmit={e => { e.preventDefault(); if (parsed) apply(parsed) }}>
        <label>
          <span aria-hidden="true" style={{ background: preview }} />
          <input type="text" spellCheck={false} autoComplete="off" aria-label="自定义颜色"
            autoCapitalize="characters" enterKeyHint="done" placeholder="#RRGGBB"
            aria-invalid={!parsed} maxLength={7} value={draft} onChange={e => setDraft(e.target.value.toUpperCase())} />
        </label>
        <button type="submit" className="btn-solid" disabled={!parsed || saved === parsed}>应用</button>
      </form>
      <p role="status">{!parsed ? '请输入六位十六进制色值，如 #91CBFF。'
        : parsed !== preview ? '为保证文字清晰，深色会自动提亮。' : '拖动色条或输入色值。仅调整界面，不改变视频颜色。'}</p>
    </div>
  )
})
