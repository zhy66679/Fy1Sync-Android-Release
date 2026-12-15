/** The native resolver can spend 120 s extracting HLS and another 60 s priming it. */
export function androidInvokeTimeout(method: string): number {
  return method === 'resolve' || method === 'switchQuality' ? 210_000 : 40_000
}
