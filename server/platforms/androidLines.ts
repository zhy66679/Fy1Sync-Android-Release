import { createHmac, randomBytes } from 'node:crypto'
import type { PlatformKind, QualityOption, ResolverDeps } from './types'

const secret = randomBytes(32)

/**
 * Show only the current rendition's distinct provider candidates, never raw endpoints.
 * Selection must match a fresh platform response, even when ordering/signatures change.
 * No client-controlled string is ever used to construct a media URL.
 */
export function androidLines<T>(
  deps: Pick<ResolverDeps, 'androidVideo' | 'selectedLineId'>,
  platform: PlatformKind, channel: string, quality: string | undefined, candidates: readonly T[],
  identity: (item: T) => string, label?: (item: T) => 'FLV' | 'HLS',
) {
  const idOf = (item: T) => createHmac('sha256', secret)
    .update(JSON.stringify([platform, channel, quality, identity(item)])).digest('hex').slice(0, 24)
  const unique = new Map<string, T>()
  if (deps.androidVideo && quality) {
    for (const item of candidates) {
      const id = idOf(item)
      if (!unique.has(id)) unique.set(id, item)
      if (unique.size >= 128) break
    }
  }
  return {
    requested: deps.selectedLineId ? unique.get(deps.selectedLineId) : undefined,
    annotate(qualities: QualityOption[] | undefined, current?: T) {
      if (unique.size < 2 || current === undefined || !quality || !qualities) return qualities
      const selected = idOf(current)
      if (!unique.has(selected)) return qualities
      const options = Array.from(unique, ([id, item]) => ({ id, ...(label ? { label: label(item) } : {}) }))
      return qualities.map(option => option.id !== quality ? option : { ...option, lines: { selected, options } })
    },
  }
}

export function activeLine(stream: { qualities?: QualityOption[]; quality?: string }) {
  return stream.qualities?.find(option => option.id === stream.quality)?.lines
}
