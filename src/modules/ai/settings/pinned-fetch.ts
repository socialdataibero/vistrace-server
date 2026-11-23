// A small `fetch` for requests to the addresses each account types in its own
// assistant settings (Ollama, LM Studio, other compatible servers). The host
// name is resolved and checked exactly once per call, and the connection can
// only go to an address that passed the rules: a DNS answer that changes
// between the check and the connection (rebinding) cannot move it elsewhere.
// Redirects are never followed. Messages built here never contain header
// values or the body.
import * as http from 'node:http';
import * as https from 'node:https';
import {
  AddressError,
  HostLookup,
  resolveAllowedAddresses,
} from './safe-base-url';

/** The part of an outgoing request this module uses. */
export interface PinnedClientRequest {
  on(event: 'error', listener: (err: Error) => void): unknown;
  write(chunk: Buffer): unknown;
  end(): unknown;
  destroy(err?: Error): unknown;
}

/** The part of an incoming response this module uses. */
export interface PinnedIncomingMessage {
  statusCode?: number;
  statusMessage?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  destroy(err?: Error): unknown;
}

/** Same shape as `http.request(options, callback)` / `https.request`. */
export type PinnedRequestImpl = (
  options: https.RequestOptions,
  callback: (res: PinnedIncomingMessage) => void,
) => PinnedClientRequest;

export interface PinnedFetchOptions {
  allowPrivate: boolean;
  /** Tests: replaces the DNS lookup. */
  lookup?: HostLookup;
  /** Tests: replaces node:http / node:https `request`. */
  requestImpl?: PinnedRequestImpl;
  /** Largest response body accepted; default 5 MiB. */
  maxBodyBytes?: number;
}

export const PINNED_MAX_BODY_BYTES = 5 * 1024 * 1024;

const NULL_BODY_STATUSES = new Set([204, 205, 304]);
// Characters a reason phrase may contain (Response rejects anything else).
const REASON_PHRASE = /^[\t\u0020-\u007e\u0080-\u00ff]*$/;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/** Network failures look like fetch's: TypeError('fetch failed', { cause }). */
function fetchFailed(cause: unknown): TypeError {
  return new TypeError('fetch failed', { cause });
}

function familyOf(address: string): number {
  return address.includes(':') ? 6 : 4;
}

/**
 * A `lookup` for http.request that only ever answers validated addresses: the
 * first one, or all of them for {all:true} so that autoSelectFamily can fall
 * back to the other family (e.g. IPv4 when there is no IPv6 route).
 */
function pinnedLookup(addresses: string[]) {
  const address = addresses[0];
  const family = familyOf(address);
  const list = addresses.map((item) => ({
    address: item,
    family: familyOf(item),
  }));
  return (
    _hostname: string,
    optionsOrCallback: unknown,
    maybeCallback?: LookupCallback,
  ): void => {
    const callback = (
      typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : maybeCallback
    ) as LookupCallback;
    const all =
      typeof optionsOrCallback === 'object' &&
      optionsOrCallback !== null &&
      (optionsOrCallback as { all?: unknown }).all === true;
    if (all) callback(null, list);
    else callback(null, address, family);
  };
}

function requestUrl(input: unknown): URL {
  let href: string;
  if (typeof input === 'string') href = input;
  else if (input instanceof URL) href = input.href;
  else throw new TypeError('Only string or URL inputs are supported');
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new AddressError('invalid_address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AddressError('invalid_address');
  }
  if (url.username || url.password) throw new AddressError('invalid_address');
  return url;
}

function requestBody(body: unknown): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  throw new TypeError('Only string or byte bodies are supported');
}

function responseHeaders(raw: PinnedIncomingMessage['headers']): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (typeof item !== 'string') continue;
      try {
        headers.append(name, item);
      } catch {
        // A header the Fetch API cannot represent is dropped.
      }
    }
  }
  return headers;
}

/** Waits for `promise`, rejecting early with `signal.reason` on abort. */
function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err as Error);
      },
    );
  });
}

export function createPinnedFetch(options: PinnedFetchOptions): typeof fetch {
  const maxBodyBytes = options.maxBodyBytes ?? PINNED_MAX_BODY_BYTES;

  const pinnedFetch = async (
    input: unknown,
    init: RequestInit = {},
  ): Promise<Response> => {
    const signal = init.signal ?? undefined;
    if (signal?.aborted) throw signal.reason;

    const url = requestUrl(input);
    const body = requestBody(init.body);
    const method = (init.method ?? 'GET').toUpperCase();

    // Resolved and checked once; the connection uses these addresses only.
    const addresses = await untilAborted(
      resolveAllowedAddresses(url.href, {
        allowPrivate: options.allowPrivate,
        lookup: options.lookup,
      }),
      signal,
    );
    if (signal?.aborted) throw signal.reason;

    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    // The name the account typed, so virtual hosts and TLS still work.
    headers.host = url.host;
    if (!headers['accept-encoding']) headers['accept-encoding'] = 'identity';
    if (body) headers['content-length'] = String(body.length);

    const secure = url.protocol === 'https:';
    const hostname =
      url.hostname.startsWith('[') && url.hostname.endsWith(']')
        ? url.hostname.slice(1, -1)
        : url.hostname;
    // autoSelectFamily is passed on to net.connect (missing from these types).
    const requestOptions: https.RequestOptions & { autoSelectFamily: boolean } =
      {
        protocol: url.protocol,
        hostname,
        port: url.port ? Number(url.port) : secure ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: false,
        autoSelectFamily: true,
        lookup: pinnedLookup(
          addresses,
        ) as unknown as https.RequestOptions['lookup'],
      };
    const ipLiteral = hostname.includes(':') || /^[\d.]+$/.test(hostname);
    if (secure && !ipLiteral) {
      // Certificates are verified against the name, not the address.
      requestOptions.servername = hostname;
    }

    const requestImpl: PinnedRequestImpl =
      options.requestImpl ??
      ((secure ? https.request : http.request) as unknown as PinnedRequestImpl);

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let req: PinnedClientRequest | undefined;
      let res: PinnedIncomingMessage | undefined;

      const onAbort = () => fail(signal?.reason, true);
      const finish = () => {
        settled = true;
        signal?.removeEventListener('abort', onAbort);
      };
      function fail(err: unknown, raw = false): void {
        if (settled) return;
        finish();
        res?.destroy();
        req?.destroy();
        reject(raw ? (err as Error) : fetchFailed(err));
      }

      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        req = requestImpl(requestOptions, (incoming) => {
          res = incoming;
          const status = incoming.statusCode ?? 0;
          if (status < 200 || status > 599) {
            fail(new Error('The server answered with an invalid status'));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          incoming.on('data', (chunk) => {
            if (settled) return;
            const buffer =
              typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            size += buffer.length;
            if (size > maxBodyBytes) {
              fail(new Error('The response body is larger than allowed'));
              return;
            }
            chunks.push(buffer);
          });
          incoming.on('error', (err) => fail(err));
          incoming.on('end', () => {
            if (settled) return;
            const statusText = incoming.statusMessage ?? '';
            let response: Response;
            try {
              response = new Response(
                NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks),
                {
                  status,
                  statusText: REASON_PHRASE.test(statusText) ? statusText : '',
                  headers: responseHeaders(incoming.headers),
                },
              );
            } catch (err) {
              fail(err);
              return;
            }
            finish();
            resolve(response);
          });
        });
      } catch (err) {
        fail(err);
        return;
      }

      req.on('error', (err) => fail(err));
      if (body) req.write(body);
      req.end();
    });
  };

  return pinnedFetch as typeof fetch;
}
