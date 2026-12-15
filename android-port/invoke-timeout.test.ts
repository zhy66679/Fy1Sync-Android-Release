import { expect, it } from 'vitest'
import { androidInvokeTimeout } from './invoke-timeout'

it('gives stream startup enough time for extraction and HLS priming without altering ordinary calls', () => {
  for (const method of ['resolve', 'switchQuality'])
    expect(androidInvokeTimeout(method)).toBeGreaterThan(120_000 + 60_000)
  for (const method of ['health', 'loginStatus', 'stopBuffer', 'getAcquisitionDiagnostics'])
    expect(androidInvokeTimeout(method)).toBe(40_000)
})
