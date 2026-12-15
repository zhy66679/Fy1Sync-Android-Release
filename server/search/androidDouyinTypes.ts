export interface DouyinOnlineRoom {
  id: string
  platform: 'douyin'
  roomId: string
  nickname: string
  title: string
  url: string
  viewerText: string
  /** Local /search-image/ tokens only. The renderer must not load remote URLs. */
  coverUrl?: string | null
  avatarUrl?: string | null
}

export interface DouyinDiscovery {
  scope: string
  items: DouyinOnlineRoom[]
}

