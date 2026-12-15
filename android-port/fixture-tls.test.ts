import { expect, it } from 'vitest'
import { tlsCategory } from './fixture-tls'

it('distinguishes certificate verification from TLS handshake timeouts, disconnect and EOF', () => {
  expect(tlsCategory('[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed')).toBe('certificate')
  expect(tlsCategory('_ssl.c:989: The handshake operation timed out')).toBe('timeout')
  expect(tlsCategory('[SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred')).toBe('tls-eof')
  expect(tlsCategory('TLS socket: ECONNRESET')).toBe('reset')
  expect(tlsCategory('SSLV3_ALERT_HANDSHAKE_FAILURE')).toBe('tls-other')
  expect(tlsCategory('ERROR: This content is not available')).toBeUndefined()
})
