/** Actual intrinsic decoded video size, not the CSS box or the provider's rendition name. */
export interface DecodedResolution { width: number; height: number }

export function readDecodedResolution(
  video: Pick<HTMLVideoElement, 'videoWidth' | 'videoHeight' | 'readyState'>,
): DecodedResolution | null {
  if (video.readyState < 2) return null
  const { videoWidth: width, videoHeight: height } = video
  return [width, height].every(value => Number.isInteger(value) && value > 0 && value <= 16384)
    ? { width, height } : null
}

export function shortEdge(resolution: DecodedResolution): number {
  return Math.min(resolution.width, resolution.height)
}

export function decodedQualityLabel(resolution: DecodedResolution): string {
  return `${shortEdge(resolution)}p`
}

/** Only compare numeric source claims. 原画 / 高清 / 蓝光 alone tell us no pixel count. */
export function nominalSourceHeight(label: string, advertisedHeight?: number): number | undefined {
  if (advertisedHeight && Number.isInteger(advertisedHeight) && advertisedHeight >= 144 && advertisedHeight <= 8192)
    return advertisedHeight
  const parsed = /(?:^|[^0-9])([1-9][0-9]{2,3})\s*p(?=[^a-z]|$)/i.exec(label)
  if (parsed) return Number(parsed[1])
  if (/(?:^|[^a-z0-9])4k(?=[^a-z0-9]|$)/i.test(label)) return 2160
  return undefined
}

export function differsFromNominal(height: number, resolution: DecodedResolution): boolean {
  // Slight crops of standard streams (e.g. 1088/1080) should not resemble a new tier.
  return Math.abs(shortEdge(resolution) - height) > 32
}
