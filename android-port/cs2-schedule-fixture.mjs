/**
 * Preload only in the test host. Nothing needs to dial out: Chromium and the
 * test process connect to the host, not vice versa. Persist even caught
 * attempts, without collecting request URLs, headers or capability tokens.
 */
import dns from 'node:dns'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'

const log = process.env.FY1_TEST_EGRESS_LOG
if (!log) throw Error('Missing isolated egress log')
function reject(kind) {
  appendFileSync(log, kind + '\n')
  throw Error('Unexpected outbound ' + kind + ' in offline Android smoke')
}
for (const api of [dns, dns.promises]) {
  const lookup = api.lookup.bind(api)
  api.lookup = (name, ...args) => name === '127.0.0.1' || name === '::1'
    ? lookup(name, ...args) : reject('DNS')
}
Socket.prototype.connect = () => reject('TCP')
globalThis.fetch = async () => reject('fetch')
syncBuiltinESMExports()
