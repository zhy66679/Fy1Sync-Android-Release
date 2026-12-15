import type { MediaDescriptor } from '../core/types'

const numericRoom = /^[1-9]\d{0,19}$/
const platformRoom = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,47}$/
const videoId = /^[A-Za-z0-9_-]{11}$/
const channelId = /^UC[A-Za-z0-9_-]{22}$/
const twitchLogin = /^[A-Za-z0-9_]{1,25}$/

/** Rebuild a public room URL from validated identities; never forward a stream URL, token, or arbitrary query. */
export function officialViewerUrl(source: MediaDescriptor | null): string | undefined {
  if (!source) return
  const { input, sourceChannel, sourceRoom, displayRoom } = source
  let original: URL | undefined
  try {
    const parsed = new URL(input)
    if (!parsed.username && !parsed.password && !parsed.port && ['https:', 'http:'].includes(parsed.protocol)) original = parsed
  } catch { /* Numeric IDs and unavailable links are handled below. */ }
  const slug = original?.pathname.match(/^\/([A-Za-z0-9_-]+)\/?$/)?.[1]
  const confirmedNumber = (...values: (string | undefined)[]) => values.find(value => !!value && numericRoom.test(value))
  switch (source.platform) {
    case 'bilibili': {
      const room = confirmedNumber(sourceRoom, displayRoom, sourceChannel, original?.hostname === 'live.bilibili.com' ? slug : input)
      if (room) return 'https://live.bilibili.com/' + room
      return
    }
    case 'douyu': {
      const room = confirmedNumber(sourceRoom, displayRoom, sourceChannel, original?.hostname === 'www.douyu.com' ? slug : input)
      if (room) return 'https://www.douyu.com/' + room
      return
    }
    case 'douyin': {
      // The internal room ID is not the public web_rid in general.
      const room = confirmedNumber(displayRoom, original?.hostname === 'live.douyin.com' ? slug : undefined)
      if (room) return 'https://live.douyin.com/' + room
      return
    }
    case 'huya': {
      const id = [sourceChannel, sourceRoom, original?.hostname === 'www.huya.com' ? slug : undefined].find(value => !!value && platformRoom.test(value))
      if (id) return 'https://www.huya.com/' + id
      return
    }
    case 'twitch': {
      const id = [sourceChannel, sourceRoom, original?.hostname === 'www.twitch.tv' ? slug : undefined].find(value => !!value && twitchLogin.test(value))
      if (id) return 'https://www.twitch.tv/' + id
      return
    }
    case 'youtube': {
      const hosts = ['www.youtube.com', 'm.youtube.com', 'youtube.com']
      const main = original && hosts.includes(original.hostname)
      const byUrl = original?.hostname === 'youtu.be' ? slug : main ? original?.searchParams.get('v') ?? undefined : undefined
      const id = [sourceChannel, byUrl].find(value => !!value && videoId.test(value))
      if (id) return 'https://www.youtube.com/watch?v=' + id
      const channel = [sourceRoom, sourceChannel, main ? original?.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/live)?\/?$/)?.[1] : undefined]
        .find(value => !!value && channelId.test(value))
      if (channel) return 'https://www.youtube.com/channel/' + channel + '/live'
    }
  }
}
