import { BlockList, isIP } from 'node:net';

/**
 * Who may say, in X-Forwarded-For, where a request came from: this machine and
 * the private ranges a Docker Compose network uses, where Caddy reaches the app.
 */
export const DEFAULT_TRUSTED_PROXIES = '127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16';

/**
 * The header the server sets on every request to the client address it worked
 * out, replacing any a client sent, for Better Auth to read (see auth.ts).
 */
export const CLIENT_ADDRESS_HEADER = 'x-openscrum-client-address';

/** An IPv4 address written as IPv6 (::ffff:192.0.2.1), as a dual-stack socket reports it. */
const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * Reads TRUSTED_PROXIES: addresses and CIDR ranges, separated by commas.
 * `invalid` lists the entries that are neither. `trusts` says whether an
 * address is one of them.
 *
 * `trusts` is Fastify's `trustProxy` (see app.ts). Fastify walks
 * X-Forwarded-For from the right, starting at the address that connected, and
 * stops at the first address not trusted: that is the client (`request.ip`).
 * So a forwarded address only counts when a trusted proxy added it, and a
 * client that connects directly cannot pass itself off as another address.
 */
export function parseTrustedProxies(list: string) {
  const proxies = new BlockList();
  const invalid: string[] = [];
  const entries = list.split(',').map((part) => part.trim());
  for (const entry of entries.filter(Boolean)) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIP(address);
    const type = family === 4 ? 'ipv4' : 'ipv6';
    const bits = family === 4 ? 32 : 128;
    if (
      !family ||
      rest.length > 0 ||
      (prefix !== undefined && !/^\d{1,3}$/.test(prefix)) ||
      Number(prefix) > bits
    ) {
      invalid.push(entry);
    } else if (prefix === undefined) {
      proxies.addAddress(address, type);
    } else {
      proxies.addSubnet(address, Number(prefix), type);
    }
  }
  const trusts = (address: string | undefined) => {
    if (!address) return false;
    const plain = MAPPED_IPV4.exec(address)?.[1] ?? address;
    const family = isIP(plain);
    return family !== 0 && proxies.check(plain, family === 4 ? 'ipv4' : 'ipv6');
  };
  return { invalid, trusts };
}
