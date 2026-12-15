import { describe, expect, it } from 'vitest'
import { douyinKeyword, explicitDouyinInput, localDouyinMatches, toDouyinCard } from './androidDouyinSearch'
import type { AndroidWatchEntry } from '../../app/androidWatchHistory'
import type { SavedRoom } from '../savedRooms'

const saved: SavedRoom = { id: 'A', platform: 'douyin', role: 'official', input: '123', label: '讲解 A', savedAt: 0 }
const history: AndroidWatchEntry = {
  id: 'B', platform: 'douyin', role: 'commentary', input: 'https://live.douyin.com/123',
  label: '历史标签', streamerName: '讲解 A', watchedAt: 1700000000000,
}

describe('本机抖音搜索', () => {
  it('finds aliases, normalizes, deduplicates and ignores other platforms', () => {
    expect(localDouyinMatches('讲解ａ', [saved], [history, history], true))
      .toMatchObject([{ title: '讲解 A', url: history.input, detail: '收藏 · 房号 123' }])
    expect(localDouyinMatches('历史', [saved], [history], true)).toHaveLength(1)
    expect(localDouyinMatches('讲解', [{ ...saved, platform: 'huya' }], [{ ...history, platform: 'douyu' }], true)).toEqual([])
  })
  it('only offers a new numeric room when explicitly selected, without inventing a live status', () => {
    expect(explicitDouyinInput('123')).toBe(false)
    expect(localDouyinMatches('123', [], [], false)).toEqual([])
    expect(localDouyinMatches('123', [], [], true)).toMatchObject([{ url: history.input, detail: '待载入 · 房号 123' }])
    expect(localDouyinMatches('123', [saved], [history], true)).toHaveLength(1)
    expect(localDouyinMatches('https://www.douyin.com/video/1', [], [], true)).toEqual([])
  })
  it('does not match or render URL parameters or invalid local labels', () => {
    const unsafe = { ...saved, input: 'https://v.douyin.com/Abc/?share_id=secret', label: 'https://example.org/?token=secret' }
    expect(localDouyinMatches('secret', [unsafe], [], true)).toEqual([])
    expect(localDouyinMatches('secret', [{ ...unsafe, label: 'secret', input: 'https://evil.example/123' }], [], true)).toEqual([])
  })
})

describe('Android 抖音统一搜索', () => {
  it('keeps keywords separate from direct room numbers and shares', () => {
    expect(douyinKeyword(' 吕德华 ')).toBe('吕德华')
    for (const term of ['', '123', '抖音：123', 'https://v.douyin.com/aaa', 'a'.repeat(101)])
      expect(douyinKeyword(term)).toBe('')
  })
  it('accepts only local preview tokens, never direct remote images', () => {
    const item = {
      id: 'douyin:online:123', platform: 'douyin' as const, roomId: '123', nickname: '直播间',
      title: '赛事', url: 'https://live.douyin.com/123', viewerText: '1.2万',
    }
    const coverUrl = '/search-image/' + 'a'.repeat(32)
    expect(toDouyinCard({ ...item, coverUrl, avatarUrl: 'https://example.org/avatar.jpg' }, 2))
      .toMatchObject({ coverUrl, avatarUrl: null, status: 'live', relevanceRank: 2, viewerText: '1.2万' })
    expect(toDouyinCard(item, 0)).toMatchObject({ coverUrl: null, avatarUrl: null })
  })
})
