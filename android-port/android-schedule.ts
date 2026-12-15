/**
 * This independent Android build does not use the desktop project's shared
 * services. Reject even requests from an older cached renderer before dispatch;
 * there is no polling, alternate data source, WebSocket or cache read here.
 */
export function androidRelayReply(method: string) {
  switch (method) {
    case 'getCs2Schedule':
    case 'getStreamTitles':
    case 'setCs2ScheduleFocus':
    case 'openLiquipediaVerification':
    case 'refreshCs2ScheduleAfterVerification':
      return { ok: false, code: 'not-available', message: '安卓版未启用在线赛程，请直接粘贴直播间链接' } as const
    case 'findHuyaOfficialStream':
      // Optional congestion hint, not a request to open a room.
      return { ok: true, value: null } as const
    case 'peerSyncConnect':
    case 'peerSyncSend':
    case 'peerSyncDisconnect':
    case 'peerSyncStatus':
      return { ok: false, code: 'not-available', message: '安卓版未启用好友同步，可在本机对齐画面和解说' } as const
    default:
      return undefined
  }
}
