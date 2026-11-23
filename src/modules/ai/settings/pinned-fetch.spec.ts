// createPinnedFetch with an injected `requestImpl` and `lookup`: no sockets,
// no DNS. The fake request answers through the same callback node:http uses.
import type { RequestOptions } from 'node:https';
import {
  createPinnedFetch,
  PinnedClientRequest,
  PinnedIncomingMessage,
  PinnedRequestImpl,
} from './pinned-fetch';
import { getJson } from './provider-http';
import { AddressError, HostLookup } from './safe-base-url';

type Listener = (...args: unknown[]) => void;

class Emitter {
  private listeners = new Map<string, Listener[]>();
  destroyed = false;

  // Generic so the fakes accept the typed listeners of the interfaces they
  // implement ((chunk) => …, () => …, (err) => …).
  on<A extends unknown[]>(event: string, listener: (...args: A) => void): this {
    const stored = listener as Listener;
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), stored]);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class FakeResponse extends Emitter implements PinnedIncomingMessage {
  constructor(
    public statusCode: number,
    public headers: Record<string, string | string[] | undefined> = {},
    public statusMessage = '',
  ) {
    super();
  }
}

interface Answer {
  status: number;
  headers?: Record<string, string | string[] | undefined>;
  chunks?: string[];
  statusMessage?: string;
}

interface Sent {
  options: RequestOptions;
  body: string;
  /** What the pinned `lookup` option answers for the original host name. */
  lookedUp: { single: unknown; all: unknown };
  req: FakeRequest;
}

class FakeRequest extends Emitter implements PinnedClientRequest {
  written: Buffer[] = [];
  ended = false;

  write(chunk: Buffer): boolean {
    this.written.push(chunk);
    return true;
  }

  end(): this {
    this.ended = true;
    return this;
  }
}

/**
 * A requestImpl that records each call and answers with `answer` (or, when
 * `answer` is a function, lets the test drive the request by hand).
 */
function fakeRequest(answer?: Answer | ((sent: Sent) => void)) {
  const sent: Sent[] = [];
  const impl = jest.fn(
    (
      options: RequestOptions,
      callback: (res: PinnedIncomingMessage) => void,
    ) => {
      const req = new FakeRequest();
      const lookup = options.lookup as unknown as (
        host: string,
        opts: unknown,
        cb: (...args: unknown[]) => void,
      ) => void;
      const lookedUp: Sent['lookedUp'] = { single: undefined, all: undefined };
      lookup(String(options.hostname), {}, (_e, address) => {
        lookedUp.single = address;
      });
      lookup(String(options.hostname), { all: true }, (_e, list) => {
        lookedUp.all = list;
      });
      const record: Sent = { options, body: '', lookedUp, req };
      sent.push(record);
      const originalEnd = req.end.bind(req);
      req.end = () => {
        originalEnd();
        record.body = Buffer.concat(req.written).toString('utf8');
        if (typeof answer === 'function') {
          answer(record);
        } else if (answer) {
          const res = new FakeResponse(
            answer.status,
            answer.headers,
            answer.statusMessage,
          );
          callback(res);
          for (const chunk of answer.chunks ?? []) {
            res.emit('data', Buffer.from(chunk));
          }
          res.emit('end');
        }
        return req;
      };
      return req;
    },
  );
  return { impl: impl as unknown as PinnedRequestImpl, mock: impl, sent };
}

function lookupAnswering(...answers: string[][]) {
  let call = 0;
  return jest.fn<Promise<string[]>, [string]>((hostname: string) => {
    void hostname;
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return Promise.resolve(answer);
  });
}

describe('createPinnedFetch', () => {
  it('connects to the validated address and keeps the original Host', async () => {
    const lookup = lookupAnswering(['93.184.216.34']);
    const { impl, sent } = fakeRequest({
      status: 200,
      headers: { 'content-type': 'application/json' },
      chunks: ['{"data":', '[]}'],
    });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    const response = await pinned('https://llm.example.com:8443/v1/models');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('llm.example.com');
    expect(sent).toHaveLength(1);
    const { options, lookedUp } = sent[0];
    expect(options).toMatchObject({
      protocol: 'https:',
      hostname: 'llm.example.com',
      port: 8443,
      path: '/v1/models',
      method: 'GET',
      servername: 'llm.example.com',
      agent: false,
    });
    expect((options.headers as Record<string, string>).host).toBe(
      'llm.example.com:8443',
    );
    expect(lookedUp.single).toBe('93.184.216.34');
    expect(lookedUp.all).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('a host whose lookup answers a blocked address never reaches requestImpl', async () => {
    const { impl, mock } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({
      allowPrivate: true,
      lookup: lookupAnswering(['169.254.169.254']),
      requestImpl: impl,
    });

    const err = await pinned('http://evil.example.com/v1/models').catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(AddressError);
    expect((err as AddressError).code).toBe('blocked_address');
    expect(mock).not.toHaveBeenCalled();
  });

  it('rebinding: the name is resolved once and the first, validated address is used', async () => {
    const lookup = lookupAnswering(['93.184.216.34'], ['169.254.169.254']);
    const { impl, sent } = fakeRequest({ status: 200, chunks: ['ok'] });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    const response = await pinned('http://rebind.example.com/v1/models');

    expect(await response.text()).toBe('ok');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(sent[0].lookedUp.single).toBe('93.184.216.34');
    expect(sent[0].lookedUp.all).toEqual([
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  it('answers every validated address for {all:true}, so another family can be tried', async () => {
    const lookup = lookupAnswering(['2606:2800:220:1::1', '93.184.216.34']);
    const { impl, sent } = fakeRequest({ status: 200, chunks: ['ok'] });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    const response = await pinned('https://dual.example.com/v1/models');

    expect(await response.text()).toBe('ok');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(sent[0].options).toMatchObject({ autoSelectFamily: true });
    expect(sent[0].lookedUp.single).toBe('2606:2800:220:1::1');
    expect(sent[0].lookedUp.all).toEqual([
      { address: '2606:2800:220:1::1', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  it('getJson keeps the AddressError the pinned fetch throws (code blocked_address)', async () => {
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookupAnswering(['169.254.169.254']) as HostLookup,
      requestImpl: fakeRequest({ status: 200 }).impl,
    });

    const err = await getJson({
      fetchImpl: pinned,
      url: 'http://rebind.example.com/v1/models',
      headers: {},
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AddressError);
    expect((err as AddressError).code).toBe('blocked_address');
  });

  it.each([
    'http://127.0.0.1:11434/v1/models',
    'http://localhost:1234/v1/models',
    'http://192.168.1.20:1234/v1/models',
    'http://[::1]:11434/v1/models',
  ])('allowPrivate false blocks %s', async (url) => {
    const { impl, mock } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookupAnswering(['93.184.216.34']),
      requestImpl: impl,
    });

    const err = await pinned(url).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AddressError);
    expect((err as AddressError).code).toBe('blocked_address');
    expect(mock).not.toHaveBeenCalled();
  });

  it('allowPrivate true lets localhost through, pinned to the loopback address', async () => {
    const lookup = lookupAnswering(['10.0.0.1']);
    const { impl, sent } = fakeRequest({ status: 200, chunks: ['[]'] });
    const pinned = createPinnedFetch({
      allowPrivate: true,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    await pinned('http://localhost:11434/v1/models');

    expect(lookup).not.toHaveBeenCalled();
    expect(sent[0].options).toMatchObject({
      protocol: 'http:',
      hostname: 'localhost',
      port: 11434,
    });
    expect(sent[0].options.servername).toBeUndefined();
    expect(sent[0].lookedUp.single).toBe('127.0.0.1');
  });

  it('an IPv6 literal is sent without brackets and keeps the bracketed Host', async () => {
    const { impl, sent } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    await pinned('http://[::1]:11434/v1/models');

    expect(sent[0].options.hostname).toBe('::1');
    expect((sent[0].options.headers as Record<string, string>).host).toBe(
      '[::1]:11434',
    );
    expect(sent[0].lookedUp.all).toEqual([{ address: '::1', family: 6 }]);
  });

  it('a 302 is returned as the response and nothing else is requested', async () => {
    const lookup = lookupAnswering(['93.184.216.34']);
    const { impl, mock } = fakeRequest({
      status: 302,
      statusMessage: 'Found',
      headers: { location: 'http://169.254.169.254/' },
      chunks: ['moved'],
    });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    const response = await pinned('http://llm.example.com/v1/chat', {
      redirect: 'follow',
    });

    expect(response.status).toBe(302);
    expect(response.statusText).toBe('Found');
    expect(response.headers.get('location')).toBe('http://169.254.169.254/');
    expect(mock).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('forwards method, headers and body', async () => {
    const { impl, sent } = fakeRequest({ status: 201, chunks: ['{}'] });
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });
    const body = JSON.stringify({ model: 'llama', text: 'ñandú' });

    const response = await pinned('http://127.0.0.1:1234/v1/chat?x=1', {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sk-secret',
      },
      body,
    });

    expect(response.status).toBe(201);
    const { options } = sent[0];
    expect(options.method).toBe('POST');
    expect(options.path).toBe('/v1/chat?x=1');
    expect(options.headers).toEqual({
      'content-type': 'application/json',
      authorization: 'Bearer sk-secret',
      host: '127.0.0.1:1234',
      'accept-encoding': 'identity',
      'content-length': String(Buffer.byteLength(body)),
    });
    expect(sent[0].body).toBe(body);
    expect(sent[0].req.ended).toBe(true);
  });

  it('a body over the cap destroys the request and rejects', async () => {
    const { impl, sent } = fakeRequest({
      status: 200,
      chunks: ['12345', '67890', 'abc'],
    });
    const pinned = createPinnedFetch({
      allowPrivate: true,
      requestImpl: impl,
      maxBodyBytes: 8,
    });

    const err = await pinned('http://127.0.0.1/v1/models').catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(TypeError);
    expect((err as TypeError).message).toBe('fetch failed');
    expect(sent[0].req.destroyed).toBe(true);
  });

  it.each([204, 205, 304])('%i has a null body', async (status) => {
    const { impl } = fakeRequest({ status });
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    const response = await pinned('http://127.0.0.1/v1/x');

    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
  });

  it('a status outside 200-599 rejects', async () => {
    const { impl } = fakeRequest({ status: 600 });
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    await expect(pinned('http://127.0.0.1/v1/x')).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('an abort rejects with the signal reason (AbortError) and destroys the request', async () => {
    const controller = new AbortController();
    const { impl, sent } = fakeRequest(() => controller.abort());
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    const err = await pinned('http://127.0.0.1/v1/x', {
      signal: controller.signal,
    }).catch((e: unknown) => e);

    expect((err as Error).name).toBe('AbortError');
    expect(sent[0].req.destroyed).toBe(true);
  });

  it('a timeout rejects with a TimeoutError', async () => {
    const { impl } = fakeRequest(() => undefined); // never answers
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    const err = await pinned('http://127.0.0.1/v1/x', {
      signal: AbortSignal.timeout(20),
    }).catch((e: unknown) => e);

    expect((err as Error).name).toBe('TimeoutError');
  });

  it('an already aborted signal rejects before resolving the name', async () => {
    const lookup = lookupAnswering(['93.184.216.34']);
    const { impl, mock } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: lookup as HostLookup,
      requestImpl: impl,
    });

    const err = await pinned('http://llm.example.com/v1/x', {
      signal: AbortSignal.abort(),
    }).catch((e: unknown) => e);

    expect((err as Error).name).toBe('AbortError');
    expect(lookup).not.toHaveBeenCalled();
    expect(mock).not.toHaveBeenCalled();
  });

  it('a network error rejects with TypeError("fetch failed") whose cause is the original', async () => {
    const original = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    });
    const { impl } = fakeRequest((sent) => sent.req.emit('error', original));
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    const err = await pinned('http://127.0.0.1:11434/v1/x', {
      headers: { Authorization: 'Bearer sk-hidden' },
      body: 'secret-body',
      method: 'POST',
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(TypeError);
    expect((err as TypeError).message).toBe('fetch failed');
    expect((err as TypeError).cause).toBe(original);
    expect(String((err as Error).message)).not.toContain('sk-hidden');
  });

  it('a lookup failure rejects with AddressError unreachable', async () => {
    const { impl, mock } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({
      allowPrivate: false,
      lookup: () => Promise.reject(new Error('ENOTFOUND nowhere.example')),
      requestImpl: impl,
    });

    const err = await pinned('http://nowhere.example/v1/x').catch(
      (e: unknown) => e,
    );

    expect((err as AddressError).code).toBe('unreachable');
    expect((err as Error).message).not.toContain('nowhere');
    expect(mock).not.toHaveBeenCalled();
  });

  it('refuses non-http protocols and URLs with credentials', async () => {
    const { impl, mock } = fakeRequest({ status: 200 });
    const pinned = createPinnedFetch({ allowPrivate: true, requestImpl: impl });

    for (const url of ['ftp://127.0.0.1/x', 'http://u:p@127.0.0.1/x']) {
      const err = await pinned(url).catch((e: unknown) => e);
      expect((err as AddressError).code).toBe('invalid_address');
    }
    expect(mock).not.toHaveBeenCalled();
  });
});
