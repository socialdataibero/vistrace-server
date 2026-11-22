import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

// Reversible encryption at rest for the assistant's API key (AES-256-GCM).
// Sealed format: `v1.<iv>.<tag>.<ciphertext>`, every part base64url.

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const AAD = Buffer.from('vistrace.ai.settings.v1');
const HKDF_SALT = 'vistrace.ai.settings';
const HKDF_INFO = 'api-key.v1';
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** The sealed value cannot be opened (wrong secret, tampered or malformed). */
export class SecretUnreadableError extends Error {
  // Any message passed in is ignored on purpose: the text is fixed so it can
  // never carry the plaintext, the key or the sealed value.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  constructor(_ignoredMessage?: string) {
    super('The saved API key could not be decrypted');
    this.name = 'SecretUnreadableError';
  }
}

/** Derives the 32-byte encryption key from the installation secret. */
export function deriveSettingsKey(secret: string): Buffer {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('The settings secret must not be empty');
  }
  return Buffer.from(
    hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, KEY_LENGTH),
  );
}

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
    throw new Error('The settings key must be 32 bytes');
  }
}

export function sealSecret(plain: string, key: Buffer): string {
  assertKey(key);
  if (typeof plain !== 'string') {
    throw new Error('Only text can be sealed');
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_LENGTH,
  });
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/** Strict base64url decoding: only the canonical encoding is accepted. */
function decodePart(part: string): Buffer | undefined {
  if (!BASE64URL.test(part)) return undefined;
  const bytes = Buffer.from(part, 'base64url');
  return bytes.toString('base64url') === part ? bytes : undefined;
}

function openStrict(sealed: string, key: Buffer): string | undefined {
  if (typeof sealed !== 'string') return undefined;
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) return undefined;
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return undefined;
  const iv = decodePart(parts[1]);
  const tag = decodePart(parts[2]);
  const ciphertext = decodePart(parts[3]);
  if (!iv || iv.length !== IV_LENGTH) return undefined;
  if (!tag || tag.length !== TAG_LENGTH) return undefined;
  if (!ciphertext) return undefined;

  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_LENGTH,
  });
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

/** Opens a sealed value. Throws SecretUnreadableError on ANY failure. */
export function openSecret(sealed: string, key: Buffer): string {
  let plain: string | undefined;
  try {
    plain = openStrict(sealed, key);
  } catch {
    // The underlying error (e.g. "Unsupported state or unable to
    // authenticate data") is discarded on purpose.
    plain = undefined;
  }
  if (plain === undefined) throw new SecretUnreadableError();
  return plain;
}
