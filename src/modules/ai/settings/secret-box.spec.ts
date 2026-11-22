import * as crypto from 'node:crypto';
import {
  SecretUnreadableError,
  deriveSettingsKey,
  openSecret,
  sealSecret,
} from './secret-box';

const KEY = deriveSettingsKey('test-secret');
const PLAIN = 'sk-ant-api03-very-secret-value-1234';

/** Decodes one part, applies `mutate`, re-encodes it in place. */
function tamperPart(
  sealed: string,
  index: number,
  mutate: (bytes: Buffer) => Buffer,
): string {
  const parts = sealed.split('.');
  parts[index] = mutate(Buffer.from(parts[index], 'base64url')).toString(
    'base64url',
  );
  return parts.join('.');
}

function flipFirstByte(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  copy[0] = copy[0] ^ 0x01;
  return copy;
}

function expectUnreadable(sealed: string, key: Buffer = KEY): Error {
  let caught: unknown;
  try {
    openSecret(sealed, key);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(SecretUnreadableError);
  const error = caught as Error;
  expect(error.name).toBe('SecretUnreadableError');
  // Nothing sensitive may leak through the message.
  expect(error.message).not.toContain(PLAIN);
  expect(error.message).not.toContain(KEY.toString('hex'));
  expect(error.message).not.toContain(KEY.toString('base64'));
  expect(error.message).not.toContain(KEY.toString('base64url'));
  if (typeof sealed === 'string' && sealed.length > 0)
    expect(error.message).not.toContain(sealed);
  return error;
}

describe('deriveSettingsKey', () => {
  it('returns a 32-byte Buffer', () => {
    const key = deriveSettingsKey('test-secret');
    expect(Buffer.isBuffer(key)).toBe(true);
    expect(key).toHaveLength(32);
  });

  it('is deterministic for the same secret', () => {
    expect(deriveSettingsKey('abc').equals(deriveSettingsKey('abc'))).toBe(
      true,
    );
  });

  it('gives different keys for different secrets', () => {
    expect(deriveSettingsKey('abc').equals(deriveSettingsKey('abd'))).toBe(
      false,
    );
  });

  it('does not return the secret itself', () => {
    const secret = 'x'.repeat(32);
    expect(deriveSettingsKey(secret).toString('utf8')).not.toBe(secret);
  });

  it.each([[''], ['   '], ['\n\t']])('throws for an empty secret %j', (s) => {
    expect(() => deriveSettingsKey(s)).toThrow(Error);
  });

  it('throws for a non-string secret', () => {
    expect(() => deriveSettingsKey(undefined as unknown as string)).toThrow(
      Error,
    );
  });
});

describe('sealSecret / openSecret', () => {
  it.each([
    ['ASCII', PLAIN],
    ['unicode', 'clé-秘密-🔑-ñandú'],
    ['500-char key', 'k'.repeat(250) + 'Z'.repeat(250)],
    ['single character', 'a'],
    ['dots and base64 characters', 'a.b.c.d+/=_-'],
  ])('round-trips %s', (_label, plain) => {
    expect(openSecret(sealSecret(plain, KEY), KEY)).toBe(plain);
  });

  it('uses the v1.<iv>.<tag>.<ciphertext> base64url format', () => {
    const sealed = sealSecret(PLAIN, KEY);
    const parts = sealed.split('.');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    for (const part of parts.slice(1)) {
      expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    expect(Buffer.from(parts[1], 'base64url')).toHaveLength(12);
    expect(Buffer.from(parts[2], 'base64url')).toHaveLength(16);
  });

  it('never contains the plaintext', () => {
    const sealed = sealSecret(PLAIN, KEY);
    expect(sealed).not.toContain(PLAIN);
    expect(sealed).not.toContain(Buffer.from(PLAIN).toString('base64url'));
  });

  it('produces a different value on every call (fresh IV)', () => {
    const a = sealSecret(PLAIN, KEY);
    const b = sealSecret(PLAIN, KEY);
    expect(a).not.toBe(b);
    expect(a.split('.')[1]).not.toBe(b.split('.')[1]);
  });

  it('sealSecret rejects a key that is not 32 bytes', () => {
    expect(() => sealSecret(PLAIN, Buffer.alloc(16))).toThrow(Error);
  });
});

describe('openSecret failures', () => {
  const sealed = sealSecret(PLAIN, KEY);

  it('wrong key', () => {
    expectUnreadable(sealed, deriveSettingsKey('another-secret'));
  });

  it('key of the wrong length', () => {
    expectUnreadable(sealed, Buffer.alloc(16));
  });

  it('flipped byte in the IV', () => {
    expectUnreadable(tamperPart(sealed, 1, flipFirstByte));
  });

  it('flipped byte in the tag', () => {
    expectUnreadable(tamperPart(sealed, 2, flipFirstByte));
  });

  it('flipped byte in the ciphertext', () => {
    expectUnreadable(tamperPart(sealed, 3, flipFirstByte));
  });

  it('wrong version', () => {
    expectUnreadable(sealed.replace(/^v1\./, 'v2.'));
    expectUnreadable(sealed.replace(/^v1\./, 'V1.'));
  });

  it('IV of the wrong length', () => {
    expectUnreadable(tamperPart(sealed, 1, (b) => b.subarray(0, 11)));
    expectUnreadable(
      tamperPart(sealed, 1, (b) => Buffer.concat([b, Buffer.from([0])])),
    );
  });

  it('tag of the wrong length (truncated tag must not be accepted)', () => {
    expectUnreadable(tamperPart(sealed, 2, (b) => b.subarray(0, 12)));
    expectUnreadable(tamperPart(sealed, 2, (b) => b.subarray(0, 4)));
  });

  it('truncated value', () => {
    expectUnreadable(sealed.slice(0, sealed.length - 2));
    expectUnreadable(sealed.slice(0, sealed.lastIndexOf('.')));
    expectUnreadable(sealed.slice(0, 10));
  });

  it('truncated ciphertext (decodes cleanly but is shorter)', () => {
    expectUnreadable(tamperPart(sealed, 3, (b) => b.subarray(0, b.length - 1)));
  });

  it('extra part', () => {
    expectUnreadable(`${sealed}.AAAA`);
  });

  it('parts swapped', () => {
    const [v, iv, tag, ct] = sealed.split('.');
    expectUnreadable([v, tag, iv, ct].join('.'));
  });

  it.each([
    ['empty string', ''],
    ['only dots', '...'],
    ['plain text', PLAIN],
    ['version only', 'v1'],
    [
      'standard base64 characters',
      'v1.++++++++++++++++.////////////////////////.AAAA',
    ],
    ['padding', `${sealed}==`],
    ['whitespace', ` ${sealed}`],
    ['newline inside', sealed.replace('.', '.\n')],
  ])('malformed: %s', (_label, value) => {
    expectUnreadable(value);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['number', 42],
    ['object', { toString: () => 'v1.a.b.c' }],
  ])('non-string sealed value: %s', (_label, value) => {
    expectUnreadable(value as unknown as string);
  });

  it('non-canonical base64url is rejected', () => {
    // A 16-byte tag uses 22 characters, the last one carrying 4 unused bits.
    // Setting one of those bits decodes to the same bytes; only the canonical
    // encoding is accepted.
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const parts = sealed.split('.');
    const tag = parts[2];
    const last = alphabet.indexOf(tag[tag.length - 1]);
    parts[2] = tag.slice(0, -1) + alphabet[last | 1];
    expect(
      Buffer.from(parts[2], 'base64url').equals(Buffer.from(tag, 'base64url')),
    ).toBe(true);
    expectUnreadable(parts.join('.'));
  });

  it('a value sealed under another AAD does not open', () => {
    // Re-seal with the same layout but no AAD: must be rejected.
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
    const ct = Buffer.concat([cipher.update(PLAIN, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const forged = [
      'v1',
      iv.toString('base64url'),
      tag.toString('base64url'),
      ct.toString('base64url'),
    ].join('.');
    expectUnreadable(forged);
  });

  it('every failure has the same generic message', () => {
    const a = expectUnreadable('');
    const b = expectUnreadable(sealed, deriveSettingsKey('other'));
    expect(a.message).toBe(b.message);
  });
});
