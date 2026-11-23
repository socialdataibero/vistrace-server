import { promises as dnsPromises } from 'node:dns';
import { isIP } from 'node:net';

// Validation of the server addresses each account types in its own assistant
// settings (SSRF defence). Error messages are fixed sentences: they never echo
// the address, the host name, a resolved IP or a resolver error.

export type AddressErrorCode =
  | 'invalid_address'
  | 'blocked_address'
  | 'unreachable';

const ADDRESS_MESSAGES: Record<AddressErrorCode, string> = {
  invalid_address:
    'The server address must be an http or https URL without credentials, query or fragment',
  blocked_address: 'The server address points to a network that is not allowed',
  unreachable: 'The server address could not be resolved',
};

export class AddressError extends Error {
  readonly code: AddressErrorCode;

  constructor(code: AddressErrorCode) {
    super(ADDRESS_MESSAGES[code]);
    this.name = 'AddressError';
    this.code = code;
  }
}

export type IpClass =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link_local'
  | 'unspecified'
  | 'multicast'
  | 'reserved';

const MAX_URL_LENGTH = 2000;
const METADATA_HOST = 'metadata.google.internal';

/** Who may use loopback and private addresses. */
export type PrivateHostsMode = 'none' | 'admins' | 'all';

/**
 * Who may use loopback and private addresses, as the operator sets
 * `AI_SETTINGS_ALLOW_PRIVATE_HOSTS` (trimmed, case-insensitive):
 * - `all`: every account that can store settings (single-user or local
 *   setups);
 * - `true`: only ADMIN accounts;
 * - unset or anything else: nobody.
 * NODE_ENV plays no part: a misconfigured server never opens its network.
 * Link-local, metadata and reserved addresses stay refused in every mode.
 */
export function privateHostsMode(
  env: NodeJS.ProcessEnv = process.env,
): PrivateHostsMode {
  const flag = env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS?.trim().toLowerCase();
  if (flag === 'all') return 'all';
  if (flag === 'true') return 'admins';
  return 'none';
}

/** `origin + pathname` without trailing slashes, or AddressError. */
export function normalizeBaseUrl(raw: string): string {
  if (typeof raw !== 'string') throw new AddressError('invalid_address');
  const value = raw.trim();
  if (value.length < 1 || value.length > MAX_URL_LENGTH) {
    throw new AddressError('invalid_address');
  }
  // `new URL` silently drops an empty `?` or `#`; refuse them explicitly.
  if (value.includes('?') || value.includes('#')) {
    throw new AddressError('invalid_address');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AddressError('invalid_address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AddressError('invalid_address');
  }
  if (url.username || url.password) throw new AddressError('invalid_address');
  if (url.search || url.hash) throw new AddressError('invalid_address');
  if (!url.hostname) throw new AddressError('invalid_address');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// --- IP classification -----------------------------------------------------

function classifyIpv4(ip: string): IpClass {
  const [a, b, c, d] = ip.split('.').map(Number);
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  // Alibaba Cloud's metadata service sits inside 100.64/10: classed with
  // link-local so it stays refused where private addresses are allowed.
  if (a === 100 && b === 100 && c === 100 && d === 200) return 'link_local';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  if (a === 169 && b === 254) return 'link_local';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return 'public';
}

/** Expands a valid IPv6 address (no zone id) into 8 16-bit groups. */
function ipv6Groups(ip: string): number[] | undefined {
  let text = ip.toLowerCase();
  // Rewrite a trailing dotted quad (::ffff:1.2.3.4) as two hex groups.
  const lastColon = text.lastIndexOf(':');
  const maybeV4 = text.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    if (isIP(maybeV4) !== 4) return undefined;
    const [a, b, c, d] = maybeV4.split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const parse = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((g) => parseInt(g, 16));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;
  const groups = [...head, ...new Array<number>(missing).fill(0), ...rest];
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) {
    return undefined;
  }
  return groups;
}

function embeddedIpv4(hi: number, lo: number): string {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
}

function classifyIpv6(ip: string): IpClass {
  const groups = ipv6Groups(ip);
  if (!groups) return 'reserved';
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const firstFiveZero =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  if (firstFiveZero && g5 === 0 && g6 === 0) {
    if (g7 === 0) return 'unspecified';
    if (g7 === 1) return 'loopback';
  }
  // IPv4-mapped ::ffff:a.b.c.d
  if (firstFiveZero && g5 === 0xffff) {
    return classifyIpv4(embeddedIpv4(g6, g7));
  }
  // NAT64 64:ff9b::/96
  if (
    g0 === 0x64 &&
    g1 === 0xff9b &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0
  ) {
    return classifyIpv4(embeddedIpv4(g6, g7));
  }
  // Deprecated IPv4-compatible ::a.b.c.d (::/96): never a legitimate
  // destination, and some stacks route it to the embedded IPv4.
  if (firstFiveZero && g5 === 0) return 'reserved';
  // Cloud metadata services inside fc00::/7, classed with link-local so they
  // stay refused where private addresses are allowed: AWS fd00:ec2::/64
  // (instance metadata fd00:ec2::254, EKS Pod Identity fd00:ec2::23) and
  // Google Cloud fd20:ce::/64 (fd20:ce::254).
  if (
    g2 === 0 &&
    g3 === 0 &&
    ((g0 === 0xfd00 && g1 === 0x0ec2) || (g0 === 0xfd20 && g1 === 0x00ce))
  ) {
    return 'link_local';
  }
  if ((g0 & 0xfe00) === 0xfc00) return 'private';
  if ((g0 & 0xffc0) === 0xfe80) return 'link_local';
  if ((g0 & 0xff00) === 0xff00) return 'multicast';
  return 'public';
}

/**
 * Classifies a literal IPv4 or IPv6 address. Anything that is not a valid IP
 * literal is `reserved` (fail closed), so it is always refused.
 */
export function classifyIp(ip: string): IpClass {
  if (typeof ip !== 'string') return 'reserved';
  // Drop an IPv6 zone id (fe80::1%eth0); it does not change the class.
  const bare = ip.includes(':') ? ip.split('%')[0] : ip;
  const version = isIP(bare);
  if (version === 4) return classifyIpv4(bare);
  if (version === 6) return classifyIpv6(bare);
  return 'reserved';
}

// --- Address check ---------------------------------------------------------

export type HostLookup = (hostname: string) => Promise<string[]>;

const defaultLookup: HostLookup = async (hostname) => {
  const results = await dnsPromises.lookup(hostname, {
    all: true,
    verbatim: true,
  });
  return results.map((entry) => entry.address);
};

const ALWAYS_BLOCKED: ReadonlySet<IpClass> = new Set<IpClass>([
  'link_local',
  'unspecified',
  'multicast',
  'reserved',
]);
const PRIVATE_ONLY: ReadonlySet<IpClass> = new Set<IpClass>([
  'loopback',
  'private',
]);

function decide(classes: IpClass[], allowPrivate: boolean): void {
  if (classes.some((c) => ALWAYS_BLOCKED.has(c))) {
    throw new AddressError('blocked_address');
  }
  if (!allowPrivate && classes.some((c) => PRIVATE_ONLY.has(c))) {
    throw new AddressError('blocked_address');
  }
}

/** Addresses used for `localhost` names, which never go to DNS. */
const LOCALHOST_ADDRESSES = ['127.0.0.1', '::1'];

/**
 * Resolves the host of a normalized base URL and returns its addresses, or
 * throws AddressError (same rules as assertAllowedAddress). A literal IP
 * comes back as itself (without brackets); `localhost` and `*.localhost`
 * come back as the loopback addresses without asking DNS.
 */
export async function resolveAllowedAddresses(
  baseUrl: string,
  options: { allowPrivate: boolean; lookup?: HostLookup },
): Promise<string[]> {
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    throw new AddressError('invalid_address');
  }
  let host = hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  // A single trailing dot (fully qualified name) is the same host.
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  if (!name) throw new AddressError('invalid_address');

  if (name === METADATA_HOST) throw new AddressError('blocked_address');
  if (name === 'localhost' || name.endsWith('.localhost')) {
    decide(['loopback'], options.allowPrivate);
    return [...LOCALHOST_ADDRESSES];
  }
  if (isIP(name)) {
    decide([classifyIp(name)], options.allowPrivate);
    return [name];
  }

  const lookup = options.lookup ?? defaultLookup;
  let addresses: unknown;
  try {
    addresses = await lookup(name);
  } catch {
    // The resolver error may contain the host name: never surface it.
    throw new AddressError('unreachable');
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new AddressError('unreachable');
  }
  const list = addresses as unknown[];
  decide(
    list.map((address) => classifyIp(address as string)),
    options.allowPrivate,
  );
  return list as string[];
}

/**
 * Throws AddressError unless every address the URL's host resolves to is
 * allowed. Link-local (cloud metadata), unspecified, multicast and reserved
 * addresses are always refused; loopback and private ones only when
 * `allowPrivate` is true.
 */
export async function assertAllowedAddress(
  baseUrl: string,
  options: { allowPrivate: boolean; lookup?: HostLookup },
): Promise<void> {
  await resolveAllowedAddresses(baseUrl, options);
}
