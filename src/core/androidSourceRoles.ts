import type { BufferState } from '../../electron/bufferManager'

/**
 * One Android WebView owns one pair of producers. Their capability URLs,
 * producer identities and media routes never move. Mirror only the three
 * role-addressed producer calls and their events, not history, log or preferences.
 * No persistence: a new WebView starts with a new producer pair.
 */
export class AndroidSourceRoles {
  private reversed = false

  swap(): void { this.reversed = !this.reversed }

  request(method: string, args: unknown) {
    if (!this.reversed || !['resolve', 'switchQuality', 'stopBuffer'].includes(method)
      || !args || typeof args !== 'object' || Array.isArray(args) || !('role' in args)
      || (args.role !== 'official' && args.role !== 'commentary')) return { method, args }
    const role = args.role === 'official' ? 'commentary' : 'official'
    // The initial quality policy uses the viewer-facing role, not the producer key.
    return { method, args: { ...args, role }, ...(method === 'resolve' ? { swapped: true } : {}) }
  }

  event(state: BufferState): BufferState {
    if (!this.reversed || (state.role !== 'official' && state.role !== 'commentary')) return state
    return { ...state, role: state.role === 'official' ? 'commentary' : 'official' }
  }
}

export const androidSourceRoles = new AndroidSourceRoles()
