import dns from 'node:dns/promises';
import net from 'node:net';

export class EgressBlockedError extends Error {
  readonly code = 'EGRESS_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'EgressBlockedError';
  }
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(clean.slice(7));
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:')) return true; // link-local
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
]);

export async function validateOutboundUrl(
  rawUrl: string,
  options?: { allowHttpLocalTest?: boolean; skipDnsInUnitTest?: boolean }
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new EgressBlockedError('Invalid URL format.');
  }

  if (parsed.username || parsed.password) {
    throw new EgressBlockedError('Embedded credentials in URLs are not permitted.');
  }

  const allowedProtocols = options?.allowHttpLocalTest ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new EgressBlockedError('Only HTTPS outbound URLs are permitted.');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!options?.allowHttpLocalTest) {
    if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.internal') || hostname.endsWith('.local')) {
      throw new EgressBlockedError('Access to internal or metadata hostnames is blocked.');
    }

    if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) {
      throw new EgressBlockedError('Access to private, loopback, or metadata IP addresses is blocked.');
    }

    if (!options?.skipDnsInUnitTest) {
      let records: Array<{ address: string }>;
      try {
        records = await dns.lookup(hostname, { all: true });
      } catch {
        throw new EgressBlockedError(`Unable to resolve host '${hostname}'.`);
      }
      if (!records || records.length === 0) {
        throw new EgressBlockedError(`No DNS records found for '${hostname}'.`);
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          throw new EgressBlockedError('Resolved destination IP falls within a blocked private range.');
        }
      }
    }
  }

  return parsed;
}
