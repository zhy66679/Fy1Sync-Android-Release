// Modified for Fy1Sync Android by zhy, 2026-12-15.
// Test-only self-signed loopback certificate, renewed per test worker.
// No fixed private key is shipped in the corresponding source package.
import { execFileSync } from 'node:child_process'
import { createPrivateKey, X509Certificate } from 'node:crypto'

const pem = execFileSync('openssl', [
  'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
  '-nodes', '-days', '2', '-subj', '/CN=fixture.invalid',
  '-addext', 'subjectAltName=DNS:fixture.invalid',
  '-addext', 'basicConstraints=critical,CA:TRUE',
  '-addext', 'keyUsage=critical,digitalSignature,keyCertSign',
  '-keyout', '-', '-out', '-',
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export const TEST_TLS_KEY = createPrivateKey(pem).export({ format: 'pem', type: 'pkcs8' }).toString()
export const TEST_TLS_CERT = new X509Certificate(pem).toString()
