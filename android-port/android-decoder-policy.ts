import { androidVideoCodecs, type AndroidVideoCodec, type AndroidVideoPolicy } from '../src/core/androidVideo'

/**
 * Only the signed shell supplies the MediaCodecInfo probe. The renderer may
 * narrow this with its MSE codec sample results; it cannot create a new native
 * capability. No device/codec names, dynamic library handles or external calls.
 */
export function createAndroidDecoderPolicy(nativeTiers: string | undefined) {
  const tiers = new Map<AndroidVideoCodec, { height: number; fps: number }[]>()
  for (const token of (nativeTiers ?? '').slice(0, 1024).split(',')) {
    const parts = /^(avc|hevc|vp9|av1):(720|1080|1440|2160):(30|60)$/.exec(token)
    if (!parts) continue
    const codec = parts[1] as AndroidVideoCodec
    const list = tiers.get(codec) ?? []
    list.push({ height: Number(parts[2]), fps: Number(parts[3]) })
    tiers.set(codec, list)
  }
  let mse = new Set<AndroidVideoCodec>()
  const configure = (value: unknown) => {
    if (!Array.isArray(value) || value.length > androidVideoCodecs.length ||
        value.some(codec => !androidVideoCodecs.includes(codec)) || new Set(value).size !== value.length)
      return { ok: false, code: 'invalid-arguments', message: '播放能力参数无效' }
    mse = new Set(value)
    return { ok: true, value: androidVideoCodecs.filter(codec => mse.has(codec) && tiers.has(codec)) }
  }
  const policy: AndroidVideoPolicy = ({ codec, width, height, fps, hdr, otherAudio }) => {
    if (!codec) return 0
    const byWidth = width ? (width * 9 / 16) : 0
    const size = Math.max(height || 0, byWidth) || 1080
    const rate = fps || 30
    // Require a matching hardware tier AND a supported WebView media type for
    // modern codecs. HDR/10-bit doesn't inherit an 8-bit probe's capabilities.
    const hardware = !hdr && mse.has(codec) && tiers.get(codec)?.some(t => t.height >= size && t.fps >= rate)
    const compatible = mse.has(codec) || (!mse.size && codec === 'avc')
    // A generic WebView MIME probe doesn't establish that software can sustain
    // >1080p or >60fps on this device. Keep those manual choices, but don't
    // promote them over a verified compatible automatic candidate.
    const standardFallback = compatible && !hdr && size <= 1080 && rate <= 60
    const tier = hardware ? 4 : standardFallback ? (codec === 'avc' ? 3 : 2) : -1
    const pixels = Math.min(8192, height || 0)
    return tier * 100_000 + pixels * 8 + (otherAudio ? 0 : 4) + (codec === 'avc' ? 2 : 0)
  }
  return { configure, policy }
}
