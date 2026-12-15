import { expect, it } from 'vitest'
import { reconnectPlaylistStart } from './hlsController'

const playlist = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:15\n#EXTINF:2.3,\na\n#EXT-X-DISCONTINUITY\n#EXT-X-PART:DURATION=0.6,URI="b0"\n#EXTINF:1.8,\nb\n#EXTINF:2.5,\nc\n'

it('starts inside a sealed fragment after the gap without counting part durations twice', () => {
  expect(reconnectPlaylistStart(playlist, 17)).toBeCloseTo(4.2)
})
it('uses the first fragment once the requested one leaves the rewind window', () => {
  expect(reconnectPlaylistStart(playlist, 13)).toBeCloseTo(0.1)
})
it('leaves startup unchanged if the requested media is not sealed or the sequence is invalid', () => {
  expect(reconnectPlaylistStart(playlist, 18)).toBeUndefined()
  expect(reconnectPlaylistStart(playlist, Number.NaN)).toBeUndefined()
  expect(reconnectPlaylistStart('#EXTM3U\n#EXTINF:1,\nx.ts', 1)).toBeUndefined()
})
