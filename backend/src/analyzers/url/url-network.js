import { Resolver, lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { isPublicAddress, assertPublicHostname, UrlAnalysisError } from './url-normalization.js';

const UNAVAILABLE = Object.freeze({ addresses: [], unavailable: true });

function withTimeout(promise, ms, onTimeout = () => {}) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new Error('timeout'));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Direct DNS queries (c-ares). Some hosts, such as a Windows machine whose configured server is an
// unreachable 127.0.0.1, cannot answer these at all; that is reported as unavailable, not as "not found".
async function directLookup(hostname, resolver) {
  try {
    const results = await withTimeout(
      Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]),
      2500,
      () => resolver.cancel(),
    );
    const incomplete = results.some(
      (r) => r.status === 'rejected' && !['ENODATA', 'ENOTFOUND'].includes(r.reason?.code),
    );
    // Partial answers are kept so a private address in them is still blocked outright.
    return { addresses: results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])), unavailable: incomplete };
  } catch {
    return UNAVAILABLE;
  }
}

// Fallback: the operating system's own resolver (getaddrinfo), the same one browsers use. Every
// address it returns passes the same public-address check below, so this does not weaken SSRF protection.
async function systemLookup(hostname, lookupAll) {
  try {
    const entries = await withTimeout(lookupAll(hostname, { all: true, verbatim: true }), 3000);
    return { addresses: entries.map((entry) => entry.address) };
  } catch (error) {
    return ['ENOTFOUND', 'ENODATA'].includes(error?.code) ? { addresses: [] } : UNAVAILABLE;
  }
}

// A caller-supplied resolver (tests) gets no system fallback unless one is passed explicitly.
export async function resolvePublicTarget(hostname, resolver, lookupAll = resolver ? null : lookup) {
  assertPublicHostname(hostname);
  if (isIP(hostname))
    return { addresses: [hostname], evidence: { status: 'IP_LITERAL', publicAddressesOnly: true, resolvedIpCount: 1 } };
  let result = await directLookup(hostname, resolver ?? new Resolver({ timeout: 1500, tries: 1 }));
  if (result.addresses.some((address) => !isPublicAddress(address))) throw new UrlAnalysisError('URL_TARGET_BLOCKED');
  if (result.unavailable && lookupAll) result = await systemLookup(hostname, lookupAll);
  const addresses = [...new Set(result.addresses)];
  if (addresses.some((address) => !isPublicAddress(address))) throw new UrlAnalysisError('URL_TARGET_BLOCKED');
  if (result.unavailable || !addresses.length || addresses.length > 32)
    return { addresses: [], evidence: { status: 'UNAVAILABLE', publicAddressesOnly: null, resolvedIpCount: 0 } };
  return {
    addresses,
    evidence: { status: 'RESOLVED', publicAddressesOnly: true, resolvedIpCount: addresses.length },
  };
}

export function certificateEvidence(cert, hostname, authorized, now = Date.now()) {
  const from = Date.parse(cert.valid_from);
  const to = Date.parse(cert.valid_to);
  if (!Number.isFinite(from) || !Number.isFinite(to))
    return { status: 'UNAVAILABLE', certificatePresent: Boolean(cert.raw) };
  return {
    status: 'AVAILABLE',
    certificatePresent: true,
    validFrom: new Date(from).toISOString(),
    validTo: new Date(to).toISOString(),
    expired: to < now,
    notYetValid: from > now,
    hostnameMatch: !tls.checkServerIdentity(hostname, cert),
    chainAuthorized: Boolean(authorized),
  };
}

export async function inspectTls(normalized, addresses, connect = tls.connect) {
  if (normalized.protocol !== 'https') return { status: 'NOT_APPLICABLE' };
  if (normalized.port !== '443') return { status: 'SKIPPED_PORT' };
  if (!addresses.length) return { status: 'UNAVAILABLE' };
  if (addresses.some((address) => !isPublicAddress(address))) throw new UrlAnalysisError('URL_TARGET_BLOCKED');
  return new Promise((resolve) => {
    let socket;
    let timer;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve(value);
    };
    try {
      // Pin the public numeric IP: no second DNS lookup and no redirects. This
      // metadata-only handshake writes no application data. Invalid certificates
      // are observed as evidence, never accepted for HTTP or provider requests.
      socket = connect({
        host: addresses[0],
        port: 443,
        servername: normalized.isIpHost ? undefined : normalized.hostname,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
      });
      timer = setTimeout(() => finish({ status: 'TIMEOUT' }), 3000);
      socket.once('secureConnect', () => {
        try {
          finish(certificateEvidence(socket.getPeerCertificate(), normalized.hostname, socket.authorized));
        } catch {
          finish({ status: 'UNAVAILABLE' });
        }
      });
      socket.once('error', () => finish({ status: 'UNAVAILABLE' }));
      socket.once('close', () => finish({ status: 'UNAVAILABLE' }));
    } catch {
      finish({ status: 'UNAVAILABLE' });
    }
  });
}
