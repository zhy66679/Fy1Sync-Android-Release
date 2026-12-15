import { parseMoovMetadata, parseMoofMetadata, type ParsedMoovMetadata } from './llhlsSegmenter'

function* boxes(bytes: Buffer, wanted: string): Generator<Buffer> {
  // FFmpeg's local fMP4 output uses explicit 32-bit box sizes here.
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    if (size < 8 || offset + size > bytes.length) return
    if (bytes.toString('ascii', offset + 4, offset + 8) === wanted) yield bytes.subarray(offset, offset + size)
    offset += size
  }
}
export function reconnectTracks(bytes: Uint8Array): ParsedMoovMetadata | undefined {
  const box = boxes(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'moov').next().value
  if (!box) return
  const meta = parseMoovMetadata(box)
  if (meta.audioTrackIds.length === 1 && meta.videoTrackIds.length === 1) return meta
}
export function reconnectFragmentStarts(bytes: Uint8Array, tracks: ParsedMoovMetadata): { audio?: number; video?: number } {
  const result: { audio?: number; video?: number } = {}
  for (const moof of boxes(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'moof')) {
    const meta = parseMoofMetadata(moof, tracks)
    if (meta.audioStartSeconds !== undefined) result.audio ??= meta.audioStartSeconds
    if (meta.videoStartSeconds !== undefined) result.video ??= meta.videoStartSeconds
    if (result.audio !== undefined && result.video !== undefined) break
  }
  return result
}
export interface ReconnectAudioGapProbe {
  firstVideo?: number
  firstAudio?: number
  scanned?: number
  closed?: boolean
  resumeSequence?: number
}
/** Keep looking only during the first few newly sealed fragments, once per restarted producer. */
export function observeReconnectAudioGap(
  probe: ReconnectAudioGapProbe,
  sequence: number,
  starts: ReturnType<typeof reconnectFragmentStarts>,
): void {
  if (probe.closed) return
  probe.scanned = (probe.scanned ?? 0) + 1
  if (probe.scanned >= 4) probe.closed = true
  const priorVideo = probe.firstVideo
  probe.firstVideo ??= starts.video
  probe.firstAudio ??= starts.audio
  if (probe.firstVideo === undefined || probe.firstAudio === undefined) return
  const gap = probe.firstAudio - probe.firstVideo
  if (gap < 0.75 || gap > 4) { probe.closed = true; return }
  // Do not start inside the leading gap. Use a later sealed segment with
  // both tracks already present and normal small AAC / video boundary drift.
  if (priorVideo !== undefined && starts.audio !== undefined && starts.video !== undefined
    && starts.video > priorVideo && Math.abs(starts.audio - starts.video) <= 0.25) {
    probe.resumeSequence = sequence
    probe.closed = true
  }
}
