import { listProviderModels, ProviderTestError } from './list-models';
import { getJson, ProviderNetworkError, redactSecret } from './provider-http';

const KEY = 'sk-test-list-models-secret-1234';

type FetchMock = jest.Mock<Promise<Response>, [string, RequestInit]>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A fetch that answers each call with the next of the given responses. */
function fakeFetch(...responses: Array<() => Response>): FetchMock {
  const mock: FetchMock = jest.fn();
  for (const make of responses) {
    mock.mockImplementationOnce(() => Promise.resolve(make()));
  }
  return mock;
}

function asFetch(mock: FetchMock): typeof fetch {
  return mock as unknown as typeof fetch;
}

function headersOf(mock: FetchMock, call = 0): Record<string, string> {
  return mock.mock.calls[call][1].headers as Record<string, string>;
}

async function failure(promise: Promise<unknown>): Promise<ProviderTestError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ProviderTestError);
    return err as ProviderTestError;
  }
  throw new Error('Expected a ProviderTestError');
}

describe('redactSecret', () => {
  it('replaces every exact occurrence of the secret', () => {
    expect(redactSecret(`a ${KEY} b ${KEY}`, KEY)).toBe(
      'a [redacted] b [redacted]',
    );
  });

  it('strips credentials from URLs and leaves text without a secret alone', () => {
    expect(redactSecret('see http://user:pass@host/v1 now', undefined)).toBe(
      'see http://host/v1 now',
    );
    expect(redactSecret('plain text', '')).toBe('plain text');
  });
});

describe('getJson', () => {
  it('sends a GET without following redirects and with a timeout', async () => {
    const mock = fakeFetch(() => json({ a: 1 }));
    const result = await getJson({
      fetchImpl: asFetch(mock),
      url: 'https://host.test/v1/models',
      headers: { Authorization: 'Bearer x' },
    });
    expect(result).toEqual({
      status: 200,
      ok: true,
      body: { a: 1 },
      rawText: '{"a":1}',
    });
    const init = mock.mock.calls[0][1];
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('leaves body undefined when the text is not JSON', async () => {
    const mock = fakeFetch(() => new Response('<html>', { status: 502 }));
    const result = await getJson({
      fetchImpl: asFetch(mock),
      url: 'https://host.test/v1/models',
      headers: {},
    });
    expect(result.body).toBeUndefined();
    expect(result.ok).toBe(false);
    expect(result.rawText).toBe('<html>');
  });

  it('turns a fetch failure into ProviderNetworkError without the URL', async () => {
    const mock = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.reject(new TypeError('fetch failed for http://u:p@host.test')),
    );
    const promise = getJson({
      fetchImpl: asFetch(mock),
      url: 'http://u:p@host.test/v1/models',
      headers: { Authorization: `Bearer ${KEY}` },
    });
    await expect(promise).rejects.toBeInstanceOf(ProviderNetworkError);
    await expect(promise).rejects.toMatchObject({ kind: 'unreachable' });
    const err = (await promise.catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain('host.test');
    expect(err.message).not.toContain(KEY);
  });
});

describe('listProviderModels', () => {
  describe('anthropic', () => {
    it('sends the key only in x-api-key and maps display names', async () => {
      const mock = fakeFetch(() =>
        json({
          data: [
            { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
            { id: 'claude-haiku-5-5', display_name: '' },
          ],
          has_more: false,
          last_id: 'claude-haiku-5-5',
        }),
      );
      const models = await listProviderModels(
        {
          provider: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(models).toEqual([
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
        { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
      ]);
      expect(mock.mock.calls[0][0]).toBe(
        'https://api.anthropic.com/v1/models?limit=1000',
      );
      expect(headersOf(mock)).toEqual({
        'x-api-key': KEY,
        'anthropic-version': '2023-06-01',
      });
    });

    it('follows has_more/last_id and stops after five pages', async () => {
      const page = (n: number) => () =>
        json({
          data: [{ id: `model-${n}`, display_name: `Model ${n}` }],
          has_more: true,
          last_id: `model/${n}`,
        });
      const mock = fakeFetch(
        page(1),
        page(2),
        page(3),
        page(4),
        page(5),
        page(6),
      );
      const models = await listProviderModels(
        {
          provider: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(mock).toHaveBeenCalledTimes(5);
      expect(models.map((m) => m.id)).toEqual([
        'model-1',
        'model-2',
        'model-3',
        'model-4',
        'model-5',
      ]);
      expect(mock.mock.calls[1][0]).toBe(
        'https://api.anthropic.com/v1/models?limit=1000&after_id=model%2F1',
      );
    });

    it('stops when has_more is true but last_id is missing', async () => {
      const mock = fakeFetch(() =>
        json({ data: [{ id: 'a' }], has_more: true, last_id: null }),
      );
      await listProviderModels(
        { provider: 'anthropic', baseUrl: 'https://x/v1', apiKey: KEY },
        asFetch(mock),
      );
      expect(mock).toHaveBeenCalledTimes(1);
    });
  });

  describe('openai', () => {
    it('sends a Bearer key, filters non-chat models and sorts by created', async () => {
      const mock = fakeFetch(() =>
        json({
          object: 'list',
          data: [
            { id: 'gpt-old', created: 100 },
            { id: 'text-embedding-3-small', created: 900 },
            { id: 'gpt-image-2.6-sunburst', created: 900 },
            { id: 'gpt-realtime-2.1', created: 900 },
            { id: 'gpt-live-1.1', created: 900 },
            { id: 'gpt-transcribe', created: 900 },
            { id: 'whisper-1', created: 900 },
            { id: 'tts-1', created: 900 },
            { id: 'gpt-audio', created: 900 },
            { id: 'omni-moderation-latest', created: 900 },
            { id: 'dall-e-3', created: 900 },
            { id: 'sora-2', created: 900 },
            { id: 'gpt-new', created: 300 },
          ],
        }),
      );
      const models = await listProviderModels(
        {
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(models).toEqual([
        { id: 'gpt-new', label: 'gpt-new' },
        { id: 'gpt-old', label: 'gpt-old' },
      ]);
      expect(mock.mock.calls[0][0]).toBe('https://api.openai.com/v1/models');
      expect(headersOf(mock)).toEqual({ Authorization: `Bearer ${KEY}` });
    });

    it('keeps the received order when some item has no created date', async () => {
      const mock = fakeFetch(() =>
        json({
          data: [{ id: 'b', created: 1 }, { id: 'a' }, { id: 'c', created: 9 }],
        }),
      );
      const models = await listProviderModels(
        {
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(models.map((m) => m.id)).toEqual(['b', 'a', 'c']);
    });
  });

  describe('gemini', () => {
    it('filters non-chat models and strips models/ from the label only', async () => {
      const mock = fakeFetch(() =>
        json({
          data: [
            { id: 'models/gemini-4-hydrogen' },
            { id: 'gemini-flash' },
            { id: 'models/gemini-embedding-001' },
            { id: 'models/imagen-4' },
            { id: 'models/veo-3' },
            { id: 'models/gemini-tts' },
            { id: 'models/aqa' },
            { id: 'models/gemini-live-2' },
          ],
        }),
      );
      const models = await listProviderModels(
        {
          provider: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(models).toEqual([
        { id: 'models/gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
        { id: 'gemini-flash', label: 'gemini-flash' },
      ]);
      expect(mock.mock.calls[0][0]).toBe(
        'https://generativelanguage.googleapis.com/v1beta/openai/models',
      );
      expect(headersOf(mock)).toEqual({ Authorization: `Bearer ${KEY}` });
    });
  });

  describe('local and compatible servers', () => {
    it('sends no Authorization header without a key', async () => {
      const mock = fakeFetch(() => json({ data: [{ id: 'llama3.2:latest' }] }));
      const models = await listProviderModels(
        { provider: 'ollama', baseUrl: 'http://localhost:11434/v1' },
        asFetch(mock),
      );
      expect(models).toEqual([
        { id: 'llama3.2:latest', label: 'llama3.2:latest' },
      ]);
      expect(mock.mock.calls[0][0]).toBe('http://localhost:11434/v1/models');
      expect(headersOf(mock)).toEqual({});
    });

    it('sends a Bearer key when one is given', async () => {
      const mock = fakeFetch(() => json({ data: [] }));
      await listProviderModels(
        {
          provider: 'compatible',
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(headersOf(mock)).toEqual({ Authorization: `Bearer ${KEY}` });
    });

    it('accepts the three body shapes and keeps ids opaque', async () => {
      const shapes: unknown[] = [
        { data: [{ id: 'meta-llama/llama-3.3:free' }] },
        [{ id: 'meta-llama/llama-3.3:free' }],
        { models: [{ name: 'meta-llama/llama-3.3:free' }] },
      ];
      for (const body of shapes) {
        const mock = fakeFetch(() => json(body));
        const models = await listProviderModels(
          { provider: 'lmstudio', baseUrl: 'http://localhost:1234/v1' },
          asFetch(mock),
        );
        expect(models).toEqual([
          {
            id: 'meta-llama/llama-3.3:free',
            label: 'meta-llama/llama-3.3:free',
          },
        ]);
      }
    });

    it('prefers id over name, skips items without id and dedupes', async () => {
      const mock = fakeFetch(() =>
        json({
          data: [
            { id: '~deepseek/latest', name: 'ignored' },
            { name: 'by-name' },
            { id: '' },
            {},
            'not-an-object',
            { id: '~deepseek/latest' },
          ],
        }),
      );
      const models = await listProviderModels(
        { provider: 'compatible', baseUrl: 'https://x.test/v1' },
        asFetch(mock),
      );
      expect(models.map((m) => m.id)).toEqual(['~deepseek/latest', 'by-name']);
    });

    it('keeps at most 500 models', async () => {
      const data = Array.from({ length: 600 }, (_, i) => ({ id: `m-${i}` }));
      const mock = fakeFetch(() => json({ data }));
      const models = await listProviderModels(
        { provider: 'compatible', baseUrl: 'https://x.test/v1' },
        asFetch(mock),
      );
      expect(models).toHaveLength(500);
      expect(models[499].id).toBe('m-499');
    });
  });

  describe('errors', () => {
    const openai = {
      provider: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: KEY,
    };

    it.each([
      [401, 'nope', 'invalid_key'],
      [403, 'region', 'forbidden'],
      [402, 'pay', 'quota'],
      [429, 'You exceeded your current quota', 'quota'],
      [429, 'Credit exhausted', 'quota'],
      [429, 'billing hard limit', 'quota'],
      [429, 'spend limit reached', 'quota'],
      [429, 'Rate limit reached, slow down', 'rate_limited'],
      [404, 'missing', 'not_found'],
      [400, 'API key not valid. Please pass a valid API key.', 'invalid_key'],
      [400, 'invalid api_key', 'invalid_key'],
      [400, 'bad parameter', 'provider_error'],
      [500, 'boom', 'provider_error'],
      [503, 'overloaded', 'provider_error'],
    ])('maps HTTP %i (%s) to %s', async (status, message, code) => {
      const mock = fakeFetch(() => json({ error: { message } }, status));
      const err = await failure(listProviderModels(openai, asFetch(mock)));
      expect(err.code).toBe(code);
      expect(err.status).toBe(status);
    });

    it('maps an unparseable 2xx to bad_response', async () => {
      const mock = fakeFetch(
        () => new Response('<html>ok</html>', { status: 200 }),
      );
      const err = await failure(listProviderModels(openai, asFetch(mock)));
      expect(err.code).toBe('bad_response');
      expect(err.status).toBe(200);
    });

    it('maps a 2xx JSON of another shape to bad_response', async () => {
      const mock = fakeFetch(() => json({ data: 'nope' }));
      const err = await failure(listProviderModels(openai, asFetch(mock)));
      expect(err.code).toBe('bad_response');
    });

    it('maps a TimeoutError to timeout', async () => {
      const timeout = new Error('The operation was aborted due to timeout');
      timeout.name = 'TimeoutError';
      const mock = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
        Promise.reject(timeout),
      );
      const err = await failure(listProviderModels(openai, asFetch(mock)));
      expect(err.code).toBe('timeout');
      expect(err.status).toBeUndefined();
    });

    it('maps a network failure to unreachable', async () => {
      const mock = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
        Promise.reject(new TypeError('fetch failed')),
      );
      const err = await failure(
        listProviderModels(
          { provider: 'ollama', baseUrl: 'http://localhost:11434/v1' },
          asFetch(mock),
        ),
      );
      expect(err.code).toBe('unreachable');
      expect(err.status).toBeUndefined();
    });

    it.each([
      [{ error: { message: 'Incorrect API key' } }, 'Incorrect API key'],
      [{ error: 'plain error' }, 'plain error'],
      [{ message: 'top message' }, 'top message'],
      [[{ error: { message: 'in array' } }], 'in array'],
    ])('gives the provider message as detail for %j', async (body, detail) => {
      const mock = fakeFetch(() => json(body, 401));
      const err = await failure(listProviderModels(openai, asFetch(mock)));
      expect(err.detail).toBe(detail);
    });

    it('gives detail for anthropic and gemini too, capped at 200 chars', async () => {
      for (const [provider, baseUrl] of [
        ['anthropic', 'https://api.anthropic.com/v1'],
        ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
      ] as const) {
        const mock = fakeFetch(() =>
          json({ error: { message: 'x'.repeat(300) } }, 403),
        );
        const err = await failure(
          listProviderModels({ provider, baseUrl, apiKey: KEY }, asFetch(mock)),
        );
        expect(err.detail).toBe('x'.repeat(200));
      }
    });

    it.each(['ollama', 'lmstudio', 'compatible'] as const)(
      'never gives detail for %s',
      async (provider) => {
        const mock = fakeFetch(() =>
          json({ error: { message: 'server says something' } }, 401),
        );
        const err = await failure(
          listProviderModels(
            { provider, baseUrl: 'http://localhost:1234/v1', apiKey: KEY },
            asFetch(mock),
          ),
        );
        expect(err.code).toBe('invalid_key');
        expect(err.detail).toBeUndefined();
      },
    );

    it('never leaks the key when the server echoes it', async () => {
      const echo = `Incorrect API key provided: ${KEY}. See http://u:${KEY}@h/`;
      for (const [provider, baseUrl] of [
        ['openai', 'https://api.openai.com/v1'],
        ['anthropic', 'https://api.anthropic.com/v1'],
        ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
        ['compatible', 'https://x.test/v1'],
      ] as const) {
        const mock = fakeFetch(() => json({ error: { message: echo } }, 401));
        const err = await failure(
          listProviderModels({ provider, baseUrl, apiKey: KEY }, asFetch(mock)),
        );
        expect(err.message).not.toContain(KEY);
        expect(err.detail ?? '').not.toContain(KEY);
        expect(JSON.stringify(err)).not.toContain(KEY);
      }
    });

    it('never leaks the key through model ids or labels', async () => {
      const mock = fakeFetch(() =>
        json({
          data: [
            { id: `echo-${KEY}`, display_name: 'x' },
            { id: 'ok', display_name: `Label ${KEY}` },
          ],
          has_more: false,
        }),
      );
      const models = await listProviderModels(
        {
          provider: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKey: KEY,
        },
        asFetch(mock),
      );
      expect(models).toEqual([{ id: 'ok', label: 'Label [redacted]' }]);
    });

    it('does not retry after an error', async () => {
      const mock = fakeFetch(() => json({ error: { message: 'x' } }, 500));
      await failure(listProviderModels(openai, asFetch(mock)));
      expect(mock).toHaveBeenCalledTimes(1);
    });
  });
});
