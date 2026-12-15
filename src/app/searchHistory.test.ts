import { describe, expect, it } from 'vitest'
import { normalizeRecentSearch, readRecentQueries, RECENT_SEARCH_STORAGE_KEY, writeRecentQueries } from './searchHistory'

describe('live search history', () => {
  it('keeps up to six unique recent queries and rejects malformed/control-bearing entries', () => {
    expect(normalizeRecentSearch(['  虎牙 ', 'CS2', 'cs2', 'bad\u202einput', 'a', 'b', {}, '', 'c', 'd', 'e']))
      .toEqual(['虎牙', 'CS2', 'a', 'b', 'c', 'd'])
    expect(normalizeRecentSearch({ bad: 'no' })).toEqual([])
  })

  it('reads and clears the existing renderer history key', () => {
    writeRecentQueries(['斗鱼', '英雄联盟'])
    expect(readRecentQueries()).toEqual(['斗鱼', '英雄联盟'])
    writeRecentQueries([])
    expect(localStorage.getItem(RECENT_SEARCH_STORAGE_KEY)).toBe('[]')
    expect(readRecentQueries()).toEqual([])
    localStorage.removeItem(RECENT_SEARCH_STORAGE_KEY)
  })
})
