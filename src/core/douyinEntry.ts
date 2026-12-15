import { parseDouyinInput } from './douyinInput'
import { parseRoomInput } from './sourceDanmaku'

/** Canonicalize a Douyin share or an explicitly identified room number. The unified input must not interpret bare numbers as Douyin without a platform selection. */
export function douyinEntryUrl(raw: string): string | null {
  if (raw.length > 8192 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(raw)) return null
  const text = raw.trim()
  // A single-line input otherwise joins a copied URL to the next line of
  // caption. Reject wrapped URL fragments rather than guessing another room.
  if (/[a-z0-9?=#.+_%&-][\r\n\t]+[a-z0-9/?=#.+_%&-]/i.test(text)) return null
  const candidate = text.replace(/[\r\n\t]+/g, ' ')
  const typed = parseRoomInput(candidate)
  return parseDouyinInput(typed?.platform === 'douyin' ? typed.room : candidate)?.url ?? null
}
