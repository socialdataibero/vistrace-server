// Who owns a set of assistant settings. Every signed-in account stores its own
// provider, model and key (and pays for its own use); nothing is shared
// between accounts.
import { isPublicVisitor } from '../../../shared/auth/public-visitor';

/** The fields of `req.user` read here (local and Ibero sessions). */
export interface AiRequestUser {
  username?: unknown;
  source?: unknown;
  role?: unknown;
}

/**
 * Lower-cased user name, or null when there is none (or it is blank). Not
 * trimmed: accounts are told apart by their lower-cased name only, so "ana"
 * and "ana " are two accounts and must never share a document.
 */
function accountName(user: AiRequestUser | undefined | null): string | null {
  if (typeof user !== 'object' || user === null) return null;
  const { username } = user;
  if (typeof username !== 'string' || !username.trim()) return null;
  return username.toLowerCase();
}

/**
 * Storage key of an account's settings, or null when the request has no
 * usable account. The origin is part of the key, so a local account and an
 * Ibero account with the same user name never share a document. The role
 * plays no part: an administrator only reaches its own settings too.
 */
export function settingsOwnerKey(
  user: AiRequestUser | undefined | null,
): string | null {
  const name = accountName(user);
  if (name === null) return null;
  const origin = user?.source === 'ibero' ? 'ibero' : 'local';
  return `user:${origin}:${name}`;
}

/**
 * Public visitors (usernames ending in @public.ibero-data, see
 * ../../../shared/auth/public-visitor) cannot store settings.
 */
export function canStoreSettings(
  user: AiRequestUser | undefined | null,
): boolean {
  const name = accountName(user);
  // Trimmed here only: surrounding spaces never hide a visitor.
  return name !== null && !isPublicVisitor(name.trim());
}

/**
 * Whether accounts without their own settings may use the server's
 * environment model: only with `AI_USE_SERVER_KEY=true` (trimmed,
 * case-insensitive). Off by default, so the server's key is never used
 * unless the server opts in.
 */
export function serverKeyAllowed(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.AI_USE_SERVER_KEY?.trim().toLowerCase() === 'true';
}
