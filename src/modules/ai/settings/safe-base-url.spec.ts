import {
  AddressError,
  type AddressErrorCode,
  type HostLookup,
  type IpClass,
  type PrivateHostsMode,
  assertAllowedAddress,
  classifyIp,
  normalizeBaseUrl,
  privateHostsMode,
  resolveAllowedAddresses,
} from './safe-base-url';

/** Runs `fn`, expects an AddressError with `code`, returns it. */
async function expectAddressError(
  fn: () => unknown,
  code: AddressErrorCode,
): Promise<AddressError> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AddressError);
  const error = caught as AddressError;
  expect(error.name).toBe('AddressError');
  expect(error.code).toBe(code);
  return error;
}

/** A lookup that must never be called. */
function noLookup(): jest.MockedFunction<HostLookup> {
  return jest.fn<Promise<string[]>, [string]>(() => {
    throw new Error('lookup must not be called');
  });
}

function fixedLookup(addresses: string[]): jest.MockedFunction<HostLookup> {
  return jest.fn<Promise<string[]>, [string]>(() => Promise.resolve(addresses));
}

describe('classifyIp', () => {
  const cases: Array<[string, IpClass]> = [
    // IPv4 loopback
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['127.1.2.3', 'loopback'],
    // IPv4 private
    ['10.0.0.1', 'private'],
    ['10.255.255.255', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.1.20', 'private'],
    ['100.64.0.1', 'private'],
    ['100.127.255.255', 'private'],
    // IPv4 boundaries that are public
    ['172.15.255.255', 'public'],
    ['172.32.0.0', 'public'],
    ['100.63.255.255', 'public'],
    ['100.128.0.0', 'public'],
    ['11.0.0.0', 'public'],
    ['192.169.0.1', 'public'],
    ['8.8.8.8', 'public'],
    ['1.1.1.1', 'public'],
    ['223.255.255.255', 'public'],
    // IPv4 link-local (cloud metadata)
    ['169.254.169.254', 'link_local'],
    ['169.254.0.1', 'link_local'],
    ['169.253.255.255', 'public'],
    // IPv4 unspecified
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', 'unspecified'],
    // IPv4 multicast
    ['224.0.0.1', 'multicast'],
    ['239.255.255.255', 'multicast'],
    // IPv4 reserved
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'reserved'],
    // IPv6
    ['::1', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['::', 'unspecified'],
    ['0:0:0:0:0:0:0:0', 'unspecified'],
    ['fc00::1', 'private'],
    ['fd12:3456:789a::1', 'private'],
    ['FD00::1', 'private'],
    ['fe80::1', 'link_local'],
    ['fe80::1%eth0', 'link_local'],
    ['febf:ffff::1', 'link_local'],
    ['fec0::1', 'public'],
    ['ff02::1', 'multicast'],
    ['ff00::', 'multicast'],
    ['2606:4700:4700::1111', 'public'],
    ['2001:4860:4860::8888', 'public'],
    // IPv4-mapped IPv6, dotted and hex forms
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['::ffff:169.254.169.254', 'link_local'],
    ['::ffff:a9fe:a9fe', 'link_local'],
    ['::FFFF:A9FE:A9FE', 'link_local'],
    ['0:0:0:0:0:ffff:a9fe:a9fe', 'link_local'],
    ['::ffff:10.0.0.1', 'private'],
    ['::ffff:0.0.0.0', 'unspecified'],
    ['::ffff:8.8.8.8', 'public'],
    // NAT64
    ['64:ff9b::169.254.169.254', 'link_local'],
    ['64:ff9b::a9fe:a9fe', 'link_local'],
    ['64:ff9b::7f00:1', 'loopback'],
    ['64:ff9b::8.8.8.8', 'public'],
    // Cloud metadata inside private ranges (AWS, Google Cloud, Alibaba Cloud):
    // classed with link-local, so they stay refused where private ones are not.
    ['fd00:ec2::254', 'link_local'],
    ['fd00:ec2::23', 'link_local'],
    ['FD00:0EC2:0:0:0:0:0:254', 'link_local'],
    ['fd00:ec2:0:1::254', 'private'],
    ['fd20:ce::254', 'link_local'],
    ['fd20:cf::254', 'private'],
    ['100.100.100.200', 'link_local'],
    ['::ffff:100.100.100.200', 'link_local'],
    ['64:ff9b::6464:64c8', 'link_local'],
    ['100.100.100.201', 'private'],
    // Not an IP address: fail closed.
    ['', 'reserved'],
    ['localhost', 'reserved'],
    ['example.com', 'reserved'],
    ['999.1.1.1', 'reserved'],
    ['127.1', 'reserved'],
    ['0x7f.0.0.1', 'reserved'],
    ['[::1]', 'reserved'],
  ];

  it.each(cases)('%s → %s', (ip, expected) => {
    expect(classifyIp(ip)).toBe(expected);
  });

  it('never throws on a non-string value', () => {
    expect(classifyIp(undefined as unknown as string)).toBe('reserved');
    expect(classifyIp(42 as unknown as string)).toBe('reserved');
  });
});

describe('privateHostsMode', () => {
  it.each([
    // Every account that can store settings.
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'all' }, 'all'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'ALL' }, 'all'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '  All  ' }, 'all'],
    // Only ADMIN accounts.
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'true' }, 'admins'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'TRUE' }, 'admins'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '  True  ' }, 'admins'],
    // Unset or anything else: nobody (fails closed).
    [{}, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '   ' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'false' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'none' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'admins' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'yes' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '1' }, 'none'],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'all users' }, 'none'],
    // NODE_ENV plays no part.
    [{ NODE_ENV: 'development' }, 'none'],
    [{ NODE_ENV: 'test' }, 'none'],
    [{ NODE_ENV: 'production' }, 'none'],
    [
      { AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'no', NODE_ENV: 'development' },
      'none',
    ],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: '', NODE_ENV: 'test' }, 'none'],
    [
      { AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'true', NODE_ENV: 'production' },
      'admins',
    ],
    [{ AI_SETTINGS_ALLOW_PRIVATE_HOSTS: 'all', NODE_ENV: 'production' }, 'all'],
  ] as Array<[NodeJS.ProcessEnv, PrivateHostsMode]>)(
    '%j → %s',
    (env, expected) => {
      expect(privateHostsMode(env)).toBe(expected);
    },
  );

  it('reads process.env by default, whatever NODE_ENV says', () => {
    const names = ['AI_SETTINGS_ALLOW_PRIVATE_HOSTS', 'NODE_ENV'] as const;
    const saved = names.map((name) => process.env[name]);
    try {
      process.env.NODE_ENV = 'development';
      delete process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS;
      expect(privateHostsMode()).toBe('none');
      process.env.NODE_ENV = 'test';
      expect(privateHostsMode()).toBe('none');
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'true';
      expect(privateHostsMode()).toBe('admins');
      process.env.NODE_ENV = 'production';
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'all';
      expect(privateHostsMode()).toBe('all');
    } finally {
      names.forEach((name, i) => {
        const value = saved[i];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
    }
  });
});

describe('normalizeBaseUrl', () => {
  it.each([
    ['https://api.groq.com/openai/v1///', 'https://api.groq.com/openai/v1'],
    ['  https://api.groq.com/openai/v1  ', 'https://api.groq.com/openai/v1'],
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
    ['http://localhost:11434/v1/', 'http://localhost:11434/v1'],
    ['HTTP://LocalHost:1234/v1', 'http://localhost:1234/v1'],
    ['https://example.com', 'https://example.com'],
    ['https://example.com/', 'https://example.com'],
    ['https://example.com:443/v1', 'https://example.com/v1'],
    ['http://example.com:80/v1', 'http://example.com/v1'],
    ['http://[::1]:11434/v1', 'http://[::1]:11434/v1'],
    ['http://2852039166/', 'http://169.254.169.254'],
    ['http://example.com/a/../v1', 'http://example.com/v1'],
    ['http://@example.com/v1', 'http://example.com/v1'],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeBaseUrl(raw)).toBe(expected);
  });

  const hostile: Array<[string, unknown]> = [
    ['ftp', 'ftp://x'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:text/html,<script>alert(1)</script>'],
    ['file', 'file:///etc/passwd'],
    ['ws', 'ws://example.com/v1'],
    ['credentials', 'http://user:pass@host/v1'],
    ['username only', 'http://user@host/v1'],
    ['password only', 'http://:pass@host/v1'],
    ['query', 'http://host/v1?x=1'],
    ['empty query', 'http://host/v1?'],
    ['hash', 'http://host/v1#f'],
    ['empty hash', 'http://host/v1#'],
    ['empty', ''],
    ['whitespace', '   '],
    ['too long', `https://example.com/${'a'.repeat(1981)}`],
    ['relative', '/v1/models'],
    ['no scheme', 'example.com/v1'],
    ['garbage', 'not a url'],
    ['scheme only', 'http://'],
    ['port without host', 'http://:80/v1'],
    ['undefined', undefined],
    ['null', null],
    ['number', 42],
    ['object', { href: 'https://example.com' }],
  ];

  it.each(hostile)('rejects %s', async (_label, raw) => {
    await expectAddressError(
      () => normalizeBaseUrl(raw as string),
      'invalid_address',
    );
  });

  it('accepts exactly 2000 characters and rejects 2001', async () => {
    const base = 'https://example.com/';
    const ok = base + 'a'.repeat(2000 - base.length);
    expect(ok).toHaveLength(2000);
    expect(normalizeBaseUrl(ok)).toBe(ok);
    const tooLong = ok + 'a';
    expect(tooLong).toHaveLength(2001);
    await expectAddressError(
      () => normalizeBaseUrl(tooLong),
      'invalid_address',
    );
  });

  it('never echoes the raw value in the error message', async () => {
    const secretish = 'http://admin:hunter2-SECRET@host/v1?token=XYZ';
    const error = await expectAddressError(
      () => normalizeBaseUrl(secretish),
      'invalid_address',
    );
    expect(error.message).not.toContain('hunter2');
    expect(error.message).not.toContain('SECRET');
    expect(error.message).not.toContain('XYZ');
    expect(error.message).not.toContain('host');
    const injected = await expectAddressError(
      () => normalizeBaseUrl('javascript:<img src=x onerror=alert(1)>'),
      'invalid_address',
    );
    expect(injected.message).not.toContain('<');
    expect(injected.message).not.toContain('alert');
  });
});

describe('assertAllowedAddress', () => {
  type Row = {
    url: string;
    allowPrivate: boolean;
    lookup?: string[] | 'reject' | 'none';
    expected: 'ok' | AddressErrorCode;
  };

  const rows: Row[] = [
    // Cloud metadata, every spelling.
    {
      url: 'http://169.254.169.254/latest',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://169.254.169.254/latest',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://[::ffff:169.254.169.254]/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[::ffff:a9fe:a9fe]/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[64:ff9b::a9fe:a9fe]/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[fe80::1]/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://2852039166/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://0xa9fea9fe/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://0251.0376.0251.0376/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://169.254.43518/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://metadata.google.internal/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://METADATA.Google.Internal/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://metadata.google.internal./',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    // Cloud metadata inside private ranges: refused even with allowPrivate.
    {
      url: 'http://[fd00:ec2::254]/latest',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[fd20:ce::254]/computeMetadata/v1',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://100.100.100.200/latest',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[::ffff:100.100.100.200]/latest',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['fd00:ec2::254'],
      expected: 'blocked_address',
    },
    // Unspecified / multicast / reserved.
    {
      url: 'http://0.0.0.0:11434/v1',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    { url: 'http://0/', allowPrivate: true, expected: 'blocked_address' },
    { url: 'http://[::]/', allowPrivate: true, expected: 'blocked_address' },
    {
      url: 'http://224.0.0.1/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://[ff02::1]/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://255.255.255.255/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    {
      url: 'http://240.0.0.1/',
      allowPrivate: true,
      expected: 'blocked_address',
    },
    // Loopback and private: depend on allowPrivate.
    { url: 'http://localhost:11434/v1', allowPrivate: true, expected: 'ok' },
    {
      url: 'http://localhost:11434/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://LOCALHOST:11434/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://localhost.:11434/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    { url: 'http://127.0.0.1:1234/v1', allowPrivate: true, expected: 'ok' },
    {
      url: 'http://127.0.0.1:1234/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://2130706433/',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    { url: 'http://0x7f.1/', allowPrivate: false, expected: 'blocked_address' },
    { url: 'http://[::1]:11434/v1', allowPrivate: true, expected: 'ok' },
    {
      url: 'http://[::1]:11434/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://[::ffff:127.0.0.1]/',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    { url: 'http://192.168.1.20:1234/v1', allowPrivate: true, expected: 'ok' },
    {
      url: 'http://192.168.1.20:1234/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://10.0.0.5/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://[fd00::1]/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    { url: 'http://foo.localhost:8080/v1', allowPrivate: true, expected: 'ok' },
    {
      url: 'http://foo.localhost:8080/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    {
      url: 'http://a.b.LOCALHOST/v1',
      allowPrivate: false,
      expected: 'blocked_address',
    },
    // Public literal IPs.
    { url: 'https://8.8.8.8/v1', allowPrivate: false, expected: 'ok' },
    {
      url: 'https://[2606:4700:4700::1111]/v1',
      allowPrivate: false,
      expected: 'ok',
    },
    // Names resolved through the fake lookup.
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['93.184.216.34'],
      expected: 'ok',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['93.184.216.34', '2606:2800:220:1::1'],
      expected: 'ok',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['192.168.0.10'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['192.168.0.10'],
      expected: 'ok',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['127.0.0.1'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['93.184.216.34', '169.254.169.254'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['93.184.216.34', '169.254.169.254'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: false,
      lookup: ['93.184.216.34', '10.0.0.1'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['::ffff:169.254.169.254'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['0.0.0.0'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: ['not-an-ip'],
      expected: 'blocked_address',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: [],
      expected: 'unreachable',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: 'reject',
      expected: 'unreachable',
    },
    {
      url: 'https://api.example.com/v1',
      allowPrivate: true,
      lookup: 'none',
      expected: 'unreachable',
    },
    // Not a URL at all.
    { url: 'not a url', allowPrivate: true, expected: 'invalid_address' },
    { url: '', allowPrivate: true, expected: 'invalid_address' },
  ];

  it.each(rows)(
    '$url (allowPrivate=$allowPrivate, lookup=$lookup) → $expected',
    async ({ url, allowPrivate, lookup, expected }) => {
      let fake: jest.MockedFunction<HostLookup>;
      if (lookup === undefined) fake = noLookup();
      else if (lookup === 'reject') {
        fake = jest.fn<Promise<string[]>, [string]>(() =>
          Promise.reject(new Error('getaddrinfo ENOTFOUND api.example.com')),
        );
      } else if (lookup === 'none') {
        fake = jest.fn<Promise<string[]>, [string]>(() =>
          Promise.resolve(undefined as unknown as string[]),
        );
      } else fake = fixedLookup(lookup);

      const run = () =>
        assertAllowedAddress(url, { allowPrivate, lookup: fake });
      if (expected === 'ok') {
        await expect(run()).resolves.toBeUndefined();
      } else {
        await expectAddressError(run, expected);
      }
      if (lookup === undefined) expect(fake).not.toHaveBeenCalled();
    },
  );

  it('passes the bare hostname to the lookup', async () => {
    const fake = fixedLookup(['93.184.216.34']);
    await assertAllowedAddress('https://API.Example.com:8443/v1', {
      allowPrivate: false,
      lookup: fake,
    });
    expect(fake).toHaveBeenCalledTimes(1);
    expect(fake).toHaveBeenCalledWith('api.example.com');
  });

  it('does not call the lookup for localhost names or the metadata host', async () => {
    const fake = noLookup();
    await assertAllowedAddress('http://localhost/v1', {
      allowPrivate: true,
      lookup: fake,
    });
    await expectAddressError(
      () =>
        assertAllowedAddress('http://metadata.google.internal/', {
          allowPrivate: true,
          lookup: fake,
        }),
      'blocked_address',
    );
    expect(fake).not.toHaveBeenCalled();
  });

  it('error messages never echo the host, the URL or the lookup error', async () => {
    const url = 'http://secret-internal-host.corp:9999/v1';
    const blocked = await expectAddressError(
      () =>
        assertAllowedAddress(url, {
          allowPrivate: false,
          lookup: fixedLookup(['10.1.2.3']),
        }),
      'blocked_address',
    );
    const unreachable = await expectAddressError(
      () =>
        assertAllowedAddress(url, {
          allowPrivate: false,
          lookup: () => Promise.reject(new Error(`ENOTFOUND ${url} <b>x</b>`)),
        }),
      'unreachable',
    );
    for (const error of [blocked, unreachable]) {
      expect(error.message).not.toContain('secret-internal-host');
      expect(error.message).not.toContain('9999');
      expect(error.message).not.toContain('10.1.2.3');
      expect(error.message).not.toContain('<b>');
      expect(error.message).not.toContain('ENOTFOUND');
    }
  });

  it('uses node:dns by default for literal IPs without resolving', async () => {
    // A literal IP never needs DNS, so the default lookup is not exercised.
    await expect(
      assertAllowedAddress('https://8.8.8.8/v1', { allowPrivate: false }),
    ).resolves.toBeUndefined();
    await expectAddressError(
      () =>
        assertAllowedAddress('http://169.254.169.254/', { allowPrivate: true }),
      'blocked_address',
    );
  });
});

describe('AddressError', () => {
  it.each<AddressErrorCode>([
    'invalid_address',
    'blocked_address',
    'unreachable',
  ])('%s has a fixed English message and the right name', (code) => {
    const error = new AddressError(code);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AddressError');
    expect(error.code).toBe(code);
    expect(error.message.length).toBeGreaterThan(0);
  });
});

describe('resolveAllowedAddresses', () => {
  it('returns every resolved address of an allowed name, resolving once', async () => {
    const lookup = fixedLookup(['93.184.216.34', '2606:2800:220:1::1']);
    await expect(
      resolveAllowedAddresses('https://api.example.com/v1', {
        allowPrivate: false,
        lookup,
      }),
    ).resolves.toEqual(['93.184.216.34', '2606:2800:220:1::1']);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('api.example.com');
  });

  it('returns a literal IP as itself, without brackets and without DNS', async () => {
    const lookup = noLookup();
    await expect(
      resolveAllowedAddresses('http://[::1]:11434/v1', {
        allowPrivate: true,
        lookup,
      }),
    ).resolves.toEqual(['::1']);
    await expect(
      resolveAllowedAddresses('http://192.168.1.20:1234/v1', {
        allowPrivate: true,
        lookup,
      }),
    ).resolves.toEqual(['192.168.1.20']);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('localhost names answer the loopback addresses without DNS', async () => {
    const lookup = noLookup();
    await expect(
      resolveAllowedAddresses('http://foo.localhost:8080/v1', {
        allowPrivate: true,
        lookup,
      }),
    ).resolves.toEqual(['127.0.0.1', '::1']);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('applies the same rules as assertAllowedAddress', async () => {
    await expectAddressError(
      () =>
        resolveAllowedAddresses('http://x.example.com/', {
          allowPrivate: true,
          lookup: fixedLookup(['93.184.216.34', '169.254.169.254']),
        }),
      'blocked_address',
    );
    await expectAddressError(
      () =>
        resolveAllowedAddresses('http://localhost/', { allowPrivate: false }),
      'blocked_address',
    );
    await expectAddressError(
      () =>
        resolveAllowedAddresses('http://x.example.com/', {
          allowPrivate: false,
          lookup: fixedLookup([]),
        }),
      'unreachable',
    );
    await expectAddressError(
      () => resolveAllowedAddresses('not a url', { allowPrivate: true }),
      'invalid_address',
    );
  });
});
