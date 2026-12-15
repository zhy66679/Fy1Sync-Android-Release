/** Bounded metadata reads; media segments use their separate streaming path. */
export const MAX_PLATFORM_RESPONSE_BYTES = 2 * 1_048_576
const MAX_CHUNKS = 16_384
const cancelled = () => new DOMException('Platform response cancelled.', 'AbortError')
const invalid = () => new Error('Platform response could not be read safely.')

export function readPlatformBytes(response: Response, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return readBoundedBytes(response, signal, MAX_PLATFORM_RESPONSE_BYTES)
}

async function readBoundedBytes(response: Response, signal: AbortSignal, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const cancelBody = () => { void response.body?.cancel().catch(() => {}) }
  if (signal.aborted) { cancelBody(); throw cancelled() }
  const advertised = response.headers.get('content-length')
  if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised) > limit)) {
    cancelBody()
    throw invalid()
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      if (signal.aborted) throw cancelled()
      const chunk = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        const abort = () => { signal.removeEventListener('abort', abort); reject(cancelled()) }
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) { abort(); return }
        reader.read().then(value => {
          signal.removeEventListener('abort', abort)
          if (signal.aborted) reject(cancelled())
          else resolve(value)
        }, error => { signal.removeEventListener('abort', abort); reject(error) })
      })
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit || chunks.length >= MAX_CHUNKS) throw invalid()
      chunks.push(chunk.value)
    }
    if (signal.aborted) throw cancelled()
    return new Uint8Array(Buffer.concat(chunks))
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export async function readPlatformText(response: Response, signal: AbortSignal): Promise<string> {
  const bytes = await readPlatformBytes(response, signal)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw invalid() }
}

// Public Douyin directories include a large application bootstrap before the
// room list. Do not raise the ordinary metadata limit for other providers.
export async function readDouyinDirectoryHtml(response: Response, signal: AbortSignal): Promise<string> {
  const bytes = await readBoundedBytes(response, signal, 4 * 1_048_576)
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
