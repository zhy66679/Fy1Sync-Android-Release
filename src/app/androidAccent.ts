/** An Android preference, not a video/filter setting. Only serialized #RRGGBB values cross IPC. */
export const DEFAULT_ANDROID_ACCENT = '#FFAEC8'
const MINT = '#A2E6CB'
export const ANDROID_ACCENTS = [
  { name: '桃粉', value: DEFAULT_ANDROID_ACCENT },
  { name: '薄荷', value: MINT },
  { name: '晴空', value: '#91CBFF' },
  { name: '雾紫', value: '#C8B0FF' },
  { name: '杏橙', value: '#FFBC8D' },
  { name: '麦黄', value: '#F5DA80' },
] as const

export function parseAndroidAccent(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^#?[0-9a-f]{6}$/i.test(raw.trim())) return null
  return '#' + raw.trim().replace(/^#/, '').toUpperCase()
}

function channels(color: string): number[] {
  return [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16))
}
function hex(channels: number[]): string {
  return '#' + channels.map(value => Math.round(value).toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function accentContrast(first: string, second: string): number {
  const luminance = (color: string) => channels(color).reduce((sum, channel, index) => {
    const unit = channel / 255
    return sum + [0.2126, 0.7152, 0.0722][index]! *
      (unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4)
  }, 0)
  const x = luminance(first), y = luminance(second)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Keep the chosen hue, lighten dark foregrounds only as much as needed on dark controls. */
export function androidAccentStyle(value: unknown) {
  const input = parseAndroidAccent(value) ?? DEFAULT_ANDROID_ACCENT
  const source = channels(input)
  const mix = (rgb: number[], tint: string, amount: number) => hex(channels(tint)
    .map((channel, index) => (1 - amount) * channel + amount * rgb[index]!))
  let accent = input
  for (let step = 1; step <= 20 && accentContrast(accent, '#383D42') < 4.6; step++) {
    accent = mix(source, '#FFFFFF', 1 - step / 20)
  }
  const rgb = channels(accent)
  // The original hand-tuned mint palette belongs to that hue, not to the default slot.
  const original = input === MINT
  return {
    '--android-accent': accent,
    '--android-on-accent': original ? '#102A23' : '#11171C',
    '--android-surface': original ? '#1B2527' : mix(rgb, '#0F1116', 0.095),
    '--appearance-glow': original ? '#17332D' : mix(rgb, '#070B11', 0.18),
    '--appearance-selected': original ? '#263F37' : mix(rgb, '#101318', 0.18),
    '--appearance-line': original ? '#77BDA4' : mix(rgb, '#101318', 0.72),
    '--appearance-stroke': original ? '#344343' : mix(rgb, '#101318', 0.24),
    '--appearance-field': original ? '#121C1D' : mix(rgb, '#0B0E14', 0.065),
    '--appearance-control': original ? '#243531' : mix(rgb, '#0B0E14', 0.15),
  }
}

/** Hue strip is usable on WebView versions without a platform color picker. */
export function hueAccent(hue: number): string {
  const h = Math.max(0, Math.min(359, hue)) / 30
  return hex([0, 8, 4].map(offset => {
    const x = (h + offset) % 12
    return 255 * (0.74 - 0.24 * Math.max(-1, Math.min(x - 3, 9 - x, 1)))
  }))
}

export function accentHue(color: string): number {
  const [r, g, b] = channels(color) as [number, number, number]
  const max = Math.max(r, g, b), span = max - Math.min(r, g, b)
  if (span === 0) return 0
  const sector = max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4
  return Math.round(360 + 60 * sector) % 360
}
