// Read-only HTTP helper used to test a provider (list its models).
import { isRecord } from '../llm/llm-http';
import { AddressError } from './safe-base-url';

export const AI_TEST_TIMEOUT_MS = 15_000;

const REDACTED = '[redacted]';

/** Removes every exact occurrence of the secret and "user:pass@" from URLs. */
export function redactSecret(text: string, secret: string | undefined): string {
  const withoutSecret = secret ? text.split(secret).join(REDACTED) : text;
  return withoutSecret.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, '$1');
}

export type ProviderNetworkErrorKind = 'timeout' | 'unreachable';

/** The request never got an HTTP answer (timeout, refused, DNS, redirect). */
export class ProviderNetworkError extends Error {
  readonly kind: ProviderNetworkErrorKind;

  constructor(kind: ProviderNetworkErrorKind, message: string) {
    super(message);
    this.name = 'ProviderNetworkError';
    this.kind = kind;
  }
}

export interface GetJsonResult {
  status: number;
  ok: boolean;
  body: unknown;
  rawText: string;
}

export interface GetJsonOptions {
  fetchImpl: typeof fetch;
  url: string;
  headers: Record<string, string>;
  timeoutMs?: number;
}

function isTimeout(err: unknown): boolean {
  return (
    (isRecord(err) || err instanceof Error) &&
    (err.name === 'TimeoutError' || err.name === 'AbortError')
  );
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * GETs a URL and returns its status, raw text and parsed JSON (undefined when
 * the text is not JSON). Never follows redirects: a redirect could leave the
 * host that was checked. Messages never include the URL or any header value.
 */
export async function getJson(options: GetJsonOptions): Promise<GetJsonResult> {
  const { fetchImpl, url, headers } = options;
  const timeoutMs = options.timeoutMs ?? AI_TEST_TIMEOUT_MS;

  let response: Response;
  let rawText: string;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    rawText = await response.text();
  } catch (err) {
    // The pinned fetch refused the address: keep its own code.
    if (err instanceof AddressError) throw err;
    if (isTimeout(err)) {
      throw new ProviderNetworkError(
        'timeout',
        `The provider did not answer within ${Math.round(timeoutMs / 1000)} seconds`,
      );
    }
    throw new ProviderNetworkError(
      'unreachable',
      'Could not reach the provider',
    );
  }

  return {
    status: response.status,
    ok: response.ok,
    body: parseJson(rawText),
    rawText,
  };
}
