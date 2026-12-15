const KEY = 'fy1sync:live-search-recent'
const MAX_QUERIES = 6
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>
let customStorage: Storage | undefined

export const RECENT_SEARCH_STORAGE_KEY = KEY
export const MAX_RECENT_QUERIES = MAX_QUERIES
export function setRecentSearchStorage(storage: Storage) { customStorage = storage }

export function normalizeRecentSearch(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const matches = new Set<string>()
  const queries: string[] = []
  for (const input of value.slice(0, MAX_QUERIES * 2)) {
    if (typeof input !== 'string' || CONTROL.test(input) || input.length > 100) continue
    const trimmed = input.trim(), key = trimmed.toLowerCase()
    if (!trimmed || matches.has(key)) continue
    matches.add(key)
    queries.push(trimmed)
    if (queries.length >= MAX_QUERIES) break
  }
  return queries
}

export function readRecentQueries(): string[] {
  try {
    const raw = (customStorage ?? window.localStorage).getItem(KEY)
    return raw ? normalizeRecentSearch(JSON.parse(raw)) : []
  } catch { return [] }
}

export function writeRecentQueries(queries: readonly string[]): void {
  try {
    (customStorage ?? window.localStorage).setItem(KEY, JSON.stringify(normalizeRecentSearch(queries)))
  } catch { /* Search still works if history storage is unavailable. */ }
}
