import { describe, expect, it } from 'vitest'
import { ANDROID_ACCENTS, DEFAULT_ANDROID_ACCENT, accentContrast, accentHue, androidAccentStyle, hueAccent, parseAndroidAccent } from './androidAccent'
import { mergeSettings } from './settings'

describe('Android appearance preferences', () => {
  it('uses peach pink for clean installs without reinterpreting stored mint as the default', () => {
    expect(ANDROID_ACCENTS[0]).toEqual({ name: '桃粉', value: '#FFAEC8' })
    expect(mergeSettings({}).androidAccent).toBe('#FFAEC8')
    expect(androidAccentStyle(undefined)).toMatchObject({
      '--android-accent': '#FFAEC8', '--appearance-selected': '#3B2F38',
    })
    const legacy = mergeSettings({ androidAccent: '#a2e6cb' })
    expect(legacy.androidAccent).toBe('#A2E6CB')
    expect(androidAccentStyle(legacy.androidAccent)).toMatchObject({
      '--android-accent': '#A2E6CB', '--appearance-selected': '#263F37',
    })
  })
  it('normalizes hexadecimal colors without allowing arbitrary CSS or alpha', () => {
    expect(parseAndroidAccent(' 0ab9cd ')).toBe('#0AB9CD')
    for (const value of [null, {}, 123456, '#123', 'rgb(0,0,0)', '#deadbeef', '#AF0111; url(x)']) {
      expect(parseAndroidAccent(value)).toBeNull()
      expect(mergeSettings({ androidAccent: value }).androidAccent).toBe(DEFAULT_ANDROID_ACCENT)
    }
    expect(mergeSettings({}).androidAccent).toBe(DEFAULT_ANDROID_ACCENT)
    expect(mergeSettings({ androidAccent: 'Aba654', volume: { official: 0.65 } }))
      .toMatchObject({ androidAccent: '#ABA654', volume: { official: 0.65 } })
  })
  it('preserves all six presets and keeps text legible on controls', () => {
    expect(new Set(ANDROID_ACCENTS.map(item => item.value)).size).toBe(6)
    for (const { value } of ANDROID_ACCENTS) expect(androidAccentStyle(value)['--android-accent']).toBe(value)
    for (const color of [...ANDROID_ACCENTS.map(item => item.value), '#000000', '#0000FF', '#333333', '#FFFFFF', '#FF1000']) {
      const style = androidAccentStyle(color)
      for (const bg of ['#383D42', style['--android-on-accent'], style['--appearance-selected'], style['--android-surface']]) {
        expect(accentContrast(style['--android-accent'], bg)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
  it('maps each hue tick onto the color strip', () => {
    expect([0, 120, 240].map(hueAccent)).toEqual(['#FA8080', '#80FA80', '#8080FA'])
    for (let angle = 0; angle < 360; angle++) expect(accentHue(hueAccent(angle))).toBe(angle)
  })
})
