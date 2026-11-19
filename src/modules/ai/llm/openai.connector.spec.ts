import { callOpenAi } from './openai.connector';
import { LlmConfig, LlmHttpError, LlmRequest } from './llm.types';

const KEY = 'sk-test-openai-secret';

const CONFIG: LlmConfig = {
  provider: 'openai',
  model: 'test-model',
  maxOutputTokens: 8000,
  toolChoice: 'forced',
  apiKey: KEY,
  baseUrl: 'https://api.openai.com/v1',
};

const TOOL = {
  name: 'create_canvas_graph',
  description: 'Return a plan',
  parameters: {
    type: 'object',
    properties: { summary: { type: 'string' } },
    required: ['summary'],
  },
};

function request(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: 'test-model',
    system: 'You are a test system prompt.',
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
      { role: 'user', content: 'Make a chart' },
    ],
    tool: TOOL,
    toolChoice: 'forced',
    maxOutputTokens: 8000,
    ...overrides,
  };
}

type FakeFetch = jest.Mock<Promise<Response>, [string, RequestInit]>;

function respondWith(body: unknown, init: ResponseInit = {}): FakeFetch {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return jest.fn<Promise<Response>, [string, RequestInit]>(() =>
    Promise.resolve(
      new Response(text, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        ...init,
      }),
    ),
  );
}

function okBody(output: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    output,
    usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
    ...extra,
  };
}

function functionCall(args: unknown, name = TOOL.name) {
  return {
    type: 'function_call',
    id: 'fc_1',
    call_id: 'call_1',
    name,
    arguments: args,
    status: 'completed',
  };
}

function message(text: string) {
  return {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
}

function sentBody(fake: FakeFetch, call = 0): Record<string, unknown> {
  return JSON.parse(fake.mock.calls[call][1].body as string) as Record<
    string,
    unknown
  >;
}

async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected a rejection');
}

describe('callOpenAi (Responses API)', () => {
  describe('request', () => {
    it('posts the exact body, URL and headers when forced', async () => {
      const fake = respondWith(okBody([functionCall('{"summary":"ok"}')]));

      await callOpenAi(CONFIG, request(), fake);

      expect(fake).toHaveBeenCalledTimes(1);
      const [url, init] = fake.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/responses');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
      });
      expect(sentBody(fake)).toEqual({
        model: 'test-model',
        instructions: 'You are a test system prompt.',
        input: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi' },
          { role: 'user', content: 'Make a chart' },
        ],
        tools: [
          {
            type: 'function',
            name: TOOL.name,
            description: TOOL.description,
            parameters: TOOL.parameters,
            strict: false,
          },
        ],
        tool_choice: { type: 'function', name: TOOL.name },
        parallel_tool_calls: false,
        max_output_tokens: 8000,
        store: false,
      });
    });

    it('sends tool_choice "auto" in auto mode', async () => {
      const fake = respondWith(okBody([message('hi')]));

      await callOpenAi(CONFIG, request({ toolChoice: 'auto' }), fake);

      expect(sentBody(fake).tool_choice).toBe('auto');
    });

    it('adds reasoning.effort only when set', async () => {
      const fake = respondWith(okBody([message('hi')]));

      await callOpenAi(
        CONFIG,
        request({ reasoningEffort: 'low', maxOutputTokens: 1234 }),
        fake,
      );

      const body = sentBody(fake);
      expect(body.reasoning).toEqual({ effort: 'low' });
      expect(body.max_output_tokens).toBe(1234);
      const without = respondWith(okBody([message('hi')]));
      await callOpenAi(CONFIG, request(), without);
      expect(sentBody(without)).not.toHaveProperty('reasoning');
    });

    it('never sends sampling parameters or stream', async () => {
      const fake = respondWith(okBody([message('hi')]));

      await callOpenAi(CONFIG, request({ reasoningEffort: 'high' }), fake);

      const body = sentBody(fake);
      for (const key of ['temperature', 'top_p', 'stream', 'seed']) {
        expect(body).not.toHaveProperty(key);
      }
    });

    it('strips trailing slashes from the base URL', async () => {
      const fake = respondWith(okBody([message('hi')]));

      await callOpenAi(
        { ...CONFIG, baseUrl: 'https://proxy.example.test/openai/v1///' },
        request(),
        fake,
      );

      expect(fake.mock.calls[0][0]).toBe(
        'https://proxy.example.test/openai/v1/responses',
      );
    });

    it('uses a 120 second timeout signal', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      const fake = respondWith(okBody([message('hi')]));
      try {
        await callOpenAi(CONFIG, request(), fake);
        expect(timeoutSpy).toHaveBeenCalledWith(120_000);
        expect(fake.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      } finally {
        timeoutSpy.mockRestore();
      }
    });
  });

  describe('response parsing', () => {
    it('a function call with JSON arguments gives the tool input, text and usage', async () => {
      const fake = respondWith(
        okBody([
          { type: 'reasoning', id: 'rs_1', summary: [] },
          message(''),
          message('Here is your plan'),
          functionCall('{"summary":"Done","nodes":[],"edges":[]}'),
        ]),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).resolves.toEqual({
        toolInput: { summary: 'Done', nodes: [], edges: [] },
        text: 'Here is your plan',
        truncated: false,
        usage: { inputTokens: 100, outputTokens: 20 },
      });
    });

    it('the first function call whose arguments parse to an object wins', async () => {
      const fake = respondWith(
        okBody([
          functionCall('not json'),
          functionCall('{"summary":"first"}'),
          functionCall('{"summary":"second"}'),
        ]),
      );

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.toolInput).toEqual({ summary: 'first' });
    });

    it.each([
      ['invalid JSON', '{"summary":'],
      ['an array', '[1,2]'],
      ['a JSON string', '"text"'],
      ['a number', '42'],
      ['null', 'null'],
      ['a non-string value', 42],
    ])('arguments that are %s give null', async (_label, args) => {
      const fake = respondWith(okBody([functionCall(args)]));

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.toolInput).toBeNull();
    });

    it('a call to a different tool is ignored', async () => {
      const fake = respondWith(
        okBody([functionCall('{"summary":"x"}', 'other_tool')]),
      );

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.toolInput).toBeNull();
    });

    it('text only', async () => {
      const fake = respondWith(okBody([message('Just text')]));

      await expect(callOpenAi(CONFIG, request(), fake)).resolves.toEqual({
        toolInput: null,
        text: 'Just text',
        truncated: false,
        usage: { inputTokens: 100, outputTokens: 20 },
      });
    });

    it('an empty output gives empty text', async () => {
      const fake = respondWith(okBody([]));

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.text).toBe('');
      expect(result.toolInput).toBeNull();
    });

    it('incomplete because of max_output_tokens is truncated', async () => {
      const fake = respondWith(
        okBody([{ type: 'reasoning', id: 'rs_1', summary: [] }], {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
        }),
      );

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.truncated).toBe(true);
      expect(result.toolInput).toBeNull();
    });

    it('incomplete for another reason is not truncated', async () => {
      const fake = respondWith(
        okBody([message('partial')], {
          status: 'incomplete',
          incomplete_details: { reason: 'content_filter' },
        }),
      );

      const result = await callOpenAi(CONFIG, request(), fake);

      expect(result.truncated).toBe(false);
    });

    it('missing or non-numeric usage counts as zero', async () => {
      const missing = respondWith(
        okBody([message('hi')], { usage: undefined }),
      );
      await expect(callOpenAi(CONFIG, request(), missing)).resolves.toEqual(
        expect.objectContaining({ usage: { inputTokens: 0, outputTokens: 0 } }),
      );

      const odd = respondWith(
        okBody([message('hi')], {
          usage: { input_tokens: 'many', output_tokens: null },
        }),
      );
      await expect(callOpenAi(CONFIG, request(), odd)).resolves.toEqual(
        expect.objectContaining({ usage: { inputTokens: 0, outputTokens: 0 } }),
      );
    });

    it.each([
      ['not JSON', 'Service Unavailable'],
      ['JSON without output', '{"id":"resp_1"}'],
      ['a JSON array', '[]'],
      ['JSON null', 'null'],
    ])('a 2xx body that is %s cannot be read', async (_label, body) => {
      const fake = respondWith(body);

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('The OpenAI API returned a response that could not be read'),
      );
    });
  });

  describe('errors', () => {
    it('a JSON error body gives LlmHttpError with error.message', async () => {
      const fake = respondWith(
        {
          error: {
            message: 'Invalid value for tool_choice',
            type: 'invalid_request_error',
          },
        },
        { status: 400, statusText: 'Bad Request' },
      );

      const promise = callOpenAi(CONFIG, request(), fake);

      await expect(promise).rejects.toBeInstanceOf(LlmHttpError);
      await expect(promise).rejects.toMatchObject({
        status: 400,
        provider: 'openai',
        message: 'OpenAI API error 400: Invalid value for tool_choice',
      });
    });

    it('a JSON error that is a string, or a top-level message', async () => {
      const asString = respondWith(
        { error: 'model not found' },
        { status: 404 },
      );
      await expect(
        messageOf(callOpenAi(CONFIG, request(), asString)),
      ).resolves.toBe('OpenAI API error 404: model not found');

      const topLevel = respondWith(
        { message: 'quota exceeded' },
        { status: 429 },
      );
      await expect(
        messageOf(callOpenAi(CONFIG, request(), topLevel)),
      ).resolves.toBe('OpenAI API error 429: quota exceeded');
    });

    it('a plain-text error body is used as the detail', async () => {
      const fake = respondWith('upstream connect error', {
        status: 502,
        statusText: 'Bad Gateway',
        headers: { 'Content-Type': 'text/plain' },
      });

      const promise = callOpenAi(CONFIG, request(), fake);

      await expect(promise).rejects.toMatchObject({
        status: 502,
        message: 'OpenAI API error 502: upstream connect error',
      });
    });

    it('an empty error body falls back to the status text', async () => {
      const fake = respondWith('', {
        status: 503,
        statusText: 'Service Unavailable',
      });

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toMatchObject({
        status: 503,
        message: 'OpenAI API error 503: Service Unavailable',
      });
    });

    it('cuts the detail to 500 characters', async () => {
      const fake = respondWith(
        { error: { message: 'x'.repeat(2000) } },
        { status: 400 },
      );

      const message = await messageOf(callOpenAi(CONFIG, request(), fake));

      expect(message).toBe(`OpenAI API error 400: ${'x'.repeat(500)}`);
    });

    it('a timeout gives a clear message', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () =>
          Promise.reject(
            new DOMException(
              'The operation was aborted due to timeout',
              'TimeoutError',
            ),
          ),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('The OpenAI API did not answer within 120 seconds'),
      );
    });

    it('a network failure uses the cause message', async () => {
      const failure = new TypeError('fetch failed', {
        cause: new Error('getaddrinfo ENOTFOUND api.openai.com'),
      });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(failure),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error(
          'Could not reach the OpenAI API: getaddrinfo ENOTFOUND api.openai.com',
        ),
      );
    });

    it('a network failure without cause uses its own message', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed')),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the OpenAI API: fetch failed'),
      );
    });

    it('a refused connection (AggregateError cause) uses its first error', async () => {
      const cause = Object.assign(
        new AggregateError(
          [
            new Error('connect ECONNREFUSED ::1:11434'),
            new Error('connect ECONNREFUSED 127.0.0.1:11434'),
          ],
          '',
        ),
        { code: 'ECONNREFUSED' },
      );
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed', { cause })),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error(
          'Could not reach the OpenAI API: connect ECONNREFUSED ::1:11434',
        ),
      );
    });

    it('an empty cause message falls back to the cause code', async () => {
      const cause = Object.assign(new Error(''), { code: 'ECONNRESET' });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed', { cause })),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the OpenAI API: ECONNRESET'),
      );
    });

    it('an empty cause with nothing usable falls back to the error message', async () => {
      const cause = Object.assign(new Error('  '), { errors: [new Error('')] });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed', { cause })),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the OpenAI API: fetch failed'),
      );
    });

    it('an empty error without cause gives "unknown error"', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new Error('')),
      );

      await expect(callOpenAi(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the OpenAI API: unknown error'),
      );
    });

    it('a network failure never echoes credentials from a URL', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () =>
          Promise.reject(
            new TypeError(
              'Request cannot be constructed from a URL that includes credentials: https://u:P4ss@api.example/v1/responses',
            ),
          ),
      );

      const message = await messageOf(callOpenAi(CONFIG, request(), fake));

      expect(message).toBe(
        'Could not reach the OpenAI API: Request cannot be constructed from a URL that includes credentials: https://api.example/v1/responses',
      );
    });

    it('redacts the key before cutting the detail, so no part of it leaks', async () => {
      const fake = respondWith(
        { error: { message: `${'a'.repeat(490)}${KEY}` } },
        { status: 401 },
      );

      const message = await messageOf(callOpenAi(CONFIG, request(), fake));

      expect(message).toContain('[redacted]');
      for (let length = 4; length <= KEY.length; length++) {
        expect(message).not.toContain(KEY.slice(0, length));
      }
    });

    it('the key never appears in any thrown message', async () => {
      const fakes: FakeFetch[] = [
        respondWith(
          { error: { message: `Incorrect API key provided: ${KEY}` } },
          { status: 401 },
        ),
        respondWith(`bad key ${KEY}`, { status: 403 }),
        jest.fn<Promise<Response>, [string, RequestInit]>(() =>
          Promise.reject(
            new TypeError('fetch failed', {
              cause: new Error(`invalid header value Bearer ${KEY}`),
            }),
          ),
        ),
        jest.fn<Promise<Response>, [string, RequestInit]>(() =>
          Promise.reject(new TypeError(`Bearer ${KEY} invalid`)),
        ),
        respondWith('not json'),
        respondWith(okBody([message('ok')]), { status: 500 }),
      ];
      for (const fake of fakes) {
        const message = await messageOf(callOpenAi(CONFIG, request(), fake));
        expect(message).not.toBe('');
        expect(message).not.toContain(KEY);
      }
    });
  });
});
