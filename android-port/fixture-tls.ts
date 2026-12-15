/** Only wired to an explicitly enabled, signed fixture build. No URLs, IPs or raw errors are returned. */
export const TLS_SAMPLE_HOSTS = {
  youtube: 'www.youtube.com',
  youtubeApi: 'youtubei.googleapis.com',
  control: 'www.gstatic.com',
} as const

export function tlsCategory(text: string): string | undefined {
  if (/CERTIFICATE_VERIFY_FAILED|certificate verify failed|ERR_TLS_CERT|UNABLE_TO_VERIFY_LEAF|UNABLE_TO_GET_ISSUER_CERT|self[- ]signed/i.test(text)) return 'certificate'
  if (/UNEXPECTED_EOF_WHILE_READING|SSLZeroReturn|SSL EOF|EOF occurred|socket disconnected before secure TLS/i.test(text)) return 'tls-eof'
  if (/ECONNRESET|connection reset|winerror 10054/i.test(text)) return 'reset'
  if (/ETIMEDOUT|timed?\s*out|timeout/i.test(text)) return 'timeout'
  if (/ENOTFOUND|EAI_AGAIN|name resolution|name or service not known/i.test(text)) return 'dns'
  if (/WRONG_VERSION_NUMBER|TLSV1_ALERT|SSLV3_ALERT|handshake|TLS|SSL/i.test(text)) return 'tls-other'
  return undefined
}

export const PYTHON_TLS_PROBE = String.raw`
import concurrent.futures, json, socket, ssl, time
hosts = json.loads(__import__('sys').argv[1])
ctx = ssl.create_default_context()
assert ctx.check_hostname and ctx.verify_mode == ssl.CERT_REQUIRED
ctx.set_alpn_protocols(['http/1.1'])
def probe(task):
    name, host, mode = task
    started = time.monotonic()
    result = {'name': name, 'stack': 'python', 'mode': mode}
    try:
        with socket.create_connection((host,443),timeout=4) as plain:
            use = ctx
            if mode == 'tls12':
                use = ssl.create_default_context()
                use.set_alpn_protocols(['http/1.1'])
                use.minimum_version = use.maximum_version = ssl.TLSVersion.TLSv1_2
            with use.wrap_socket(plain,server_hostname=host) as sock:
                result.update(outcome='ok',negotiated=sock.version(),family='ipv6' if sock.family==socket.AF_INET6 else 'ipv4')
    except ssl.SSLCertVerificationError:
        result['outcome']='certificate'
    except ssl.SSLEOFError:
        result['outcome']='tls-eof'
    except ConnectionResetError:
        result['outcome']='reset'
    except TimeoutError:
        result['outcome']='timeout'
    except socket.gaierror:
        result['outcome']='dns'
    except ssl.SSLError:
        result['outcome']='tls-other'
    except OSError:
        result['outcome']='socket-other'
    result['ms']=round((time.monotonic()-started)*1000)
    return result
tasks = [(name,host,mode) for name,host in hosts.items() for mode in ('default','tls12')]
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    print(json.dumps({'roots':ctx.cert_store_stats()['x509_ca'],'checks':list(pool.map(probe,tasks))}))
`
