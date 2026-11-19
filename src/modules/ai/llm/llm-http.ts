// Shared helpers for the connectors that talk HTTP through fetch.
import { LlmHttpError, LlmProviderName } from './llm.types';

export const LLM_TIMEOUT_MS = 120_000;
const MAX_ERROR_DETAIL = 500;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Tool arguments as a plain object: a JSON string or an object; else null. */
export function toToolInput(value: unknown): Record<string, unknown> | null {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return isRecord(parsed) ? parsed : null;
}

/** Missing or non-finite token counts count as 0. */
export function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function withoutTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

export function unreadableResponse(label: string): Error {
  return new Error(
    `The ${label} API returned a response that could not be read`,
  );
}

function redact(text: string, apiKey: string | undefined): string {
  return apiKey ? text.split(apiKey).join('[redacted]') : text;
}

function isTimeout(err: unknown): boolean {
  return (
    isRecord(err) && (err.name === 'TimeoutError' || err.name === 'AbortError')
  );
}

/** Removes "user:password@" from any URL in the text. */
function withoutUrlCredentials(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, '$1');
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The first non-empty of: the cause's message, the message of the first of its
 * errors (a refused localhost connection gives an AggregateError with an empty
 * message), its code, the error's own message; else "unknown error".
 */
function networkReason(err: unknown): string {
  if (isRecord(err) || err instanceof Error) {
    const { cause, message } = err as { cause?: unknown; message?: unknown };
    const candidates: unknown[] = [];
    if (isRecord(cause)) {
      candidates.push(cause.message);
      if (Array.isArray(cause.errors)) {
        const first: unknown = cause.errors.find(
          (inner: unknown) => isRecord(inner) && nonEmpty(inner.message),
        );
        if (isRecord(first)) candidates.push(first.message);
      }
      candidates.push(cause.code);
    }
    candidates.push(message);
    const reason = candidates.find(nonEmpty);
    return withoutUrlCredentials(reason ?? 'unknown error');
  }
  return withoutUrlCredentials(String(err));
}

function errorDetail(raw: string, statusText: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (isRecord(parsed)) {
    const { error, message } = parsed;
    if (isRecord(error) && typeof error.message === 'string' && error.message) {
      return error.message;
    }
    if (typeof error === 'string' && error) return error;
    if (typeof message === 'string' && message) return message;
  }
  return raw.trim() || statusText || 'no details';
}

export interface PostJsonOptions {
  fetchImpl: typeof fetch;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  provider: LlmProviderName;
  /** How the provider is named in messages: "OpenAI" or "AI provider". */
  label: string;
  /** Removed from every message, in case a server or the runtime echoes it. */
  apiKey?: string;
}

/** POSTs JSON and returns the parsed 2xx body. Never retries. */
export async function postJson(options: PostJsonOptions): Promise<unknown> {
  const { fetchImpl, url, headers, body, provider, label, apiKey } = options;

  let response: Response;
  let raw: string;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
    raw = await response.text();
  } catch (err) {
    if (isTimeout(err)) {
      throw new Error(`The ${label} API did not answer within 120 seconds`);
    }
    throw new Error(
      redact(`Could not reach the ${label} API: ${networkReason(err)}`, apiKey),
    );
  }

  if (!response.ok) {
    const detail = redact(errorDetail(raw, response.statusText), apiKey).slice(
      0,
      MAX_ERROR_DETAIL,
    );
    throw new LlmHttpError(
      `${label} API error ${response.status}: ${detail}`,
      response.status,
      provider,
    );
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw unreadableResponse(label);
  }
}
