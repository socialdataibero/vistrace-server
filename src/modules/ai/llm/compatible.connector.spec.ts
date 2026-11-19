import { callCompatible } from './compatible.connector';
import { LlmConfig, LlmHttpError, LlmRequest } from './llm.types';

const KEY = 'gsk-test-compatible-secret';

const CONFIG: LlmConfig = {
  provider: 'compatible',
  model: 'llama3.2:latest',
  maxOutputTokens: 4096,
  toolChoice: 'forced',
  apiKey: KEY,
  baseUrl: 'https://api.example.test/openai/v1',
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
    model: 'llama3.2:latest',
    system: 'You are a test system prompt.',
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
      { role: 'user', content: 'Make a chart' },
    ],
    tool: TOOL,
    toolChoice: 'forced',
    maxOutputTokens: 4096,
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

interface ChoiceOptions {
  content?: unknown;
  toolCalls?: unknown[];
  finishReason?: string;
}

function okBody(
  { content = null, toolCalls, finishReason = 'stop' }: ChoiceOptions,
  extra: Record<string, unknown> = {},
) {
  const message: Record<string, unknown> = { role: 'assistant', content };
  if (toolCalls) message.tool_calls = toolCalls;
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 },
    ...extra,
  };
}

function toolCall(args: unknown, name = TOOL.name) {
  return {
    id: 'call_1',
    type: 'function',
    function: { name, arguments: args },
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

describe('callCompatible (Chat Completions)', () => {
  describe('request', () => {
    it('posts the exact body, URL and headers when forced', async () => {
      const fake = respondWith(
        okBody({ toolCalls: [toolCall('{"summary":"ok"}')] }),
      );

      await callCompatible(CONFIG, request(), fake);

      expect(fake).toHaveBeenCalledTimes(1);
      const [url, init] = fake.mock.calls[0];
      expect(url).toBe('https://api.example.test/openai/v1/chat/completions');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
      });
      expect(sentBody(fake)).toEqual({
        model: 'llama3.2:latest',
        messages: [
          { role: 'system', content: 'You are a test system prompt.' },
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi' },
          { role: 'user', content: 'Make a chart' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: TOOL.name,
              description: TOOL.description,
              parameters: TOOL.parameters,
            },
          },
        ],
        tool_choice: { type: 'function', function: { name: TOOL.name } },
        max_tokens: 4096,
      });
    });

    it('sends tool_choice "auto" in auto mode', async () => {
      const fake = respondWith(okBody({ content: 'hi' }));

      await callCompatible(CONFIG, request({ toolChoice: 'auto' }), fake);

      expect(sentBody(fake).tool_choice).toBe('auto');
    });

    it('never sends reasoning, strict, store, parallel_tool_calls, sampling or stream', async () => {
      const fake = respondWith(okBody({ content: 'hi' }));

      await callCompatible(
        CONFIG,
        request({ reasoningEffort: 'low', maxOutputTokens: 777 }),
        fake,
      );

      const body = sentBody(fake);
      expect(body.max_tokens).toBe(777);
      for (const key of [
        'reasoning',
        'reasoning_effort',
        'store',
        'parallel_tool_calls',
        'temperature',
        'top_p',
        'stream',
      ]) {
        expect(body).not.toHaveProperty(key);
      }
      const tools = body.tools as Array<{ function: Record<string, unknown> }>;
      expect(tools[0].function).not.toHaveProperty('strict');
    });

    it('sends no Authorization header without a key', async () => {
      const fake = respondWith(okBody({ content: 'hi' }));
      const { apiKey: _omit, ...withoutKey } = CONFIG;
      void _omit;

      await callCompatible(
        { ...withoutKey, baseUrl: 'http://localhost:11434/v1' },
        request(),
        fake,
      );

      const [url, init] = fake.mock.calls[0];
      expect(url).toBe('http://localhost:11434/v1/chat/completions');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    });

    it('strips trailing slashes from the base URL', async () => {
      const fake = respondWith(okBody({ content: 'hi' }));

      await callCompatible(
        { ...CONFIG, baseUrl: 'https://api.deepseek.example.test//' },
        request(),
        fake,
      );

      expect(fake.mock.calls[0][0]).toBe(
        'https://api.deepseek.example.test/chat/completions',
      );
    });

    it('uses a 120 second timeout signal', async () => {
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      const fake = respondWith(okBody({ content: 'hi' }));
      try {
        await callCompatible(CONFIG, request(), fake);
        expect(timeoutSpy).toHaveBeenCalledWith(120_000);
        expect(fake.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      } finally {
        timeoutSpy.mockRestore();
      }
    });
  });

  describe('response parsing', () => {
    it('a tool call with JSON arguments gives the tool input, text and usage', async () => {
      const fake = respondWith(
        okBody({
          content: 'Here is your plan',
          toolCalls: [toolCall('{"summary":"Done","nodes":[],"edges":[]}')],
          finishReason: 'tool_calls',
        }),
      );

      await expect(callCompatible(CONFIG, request(), fake)).resolves.toEqual({
        toolInput: { summary: 'Done', nodes: [], edges: [] },
        text: 'Here is your plan',
        truncated: false,
        usage: { inputTokens: 90, outputTokens: 30 },
      });
    });

    it('arguments that are already an object are accepted', async () => {
      const fake = respondWith(
        okBody({ toolCalls: [toolCall({ summary: 'obj', nodes: [] })] }),
      );

      const result = await callCompatible(CONFIG, request(), fake);

      expect(result.toolInput).toEqual({ summary: 'obj', nodes: [] });
    });

    it('the first call whose arguments give an object wins', async () => {
      const fake = respondWith(
        okBody({
          toolCalls: [
            toolCall('{"summary":"other"}', 'other_tool'),
            toolCall('oops'),
            toolCall('{"summary":"first"}'),
            toolCall('{"summary":"second"}'),
          ],
        }),
      );

      const result = await callCompatible(CONFIG, request(), fake);

      expect(result.toolInput).toEqual({ summary: 'first' });
    });

    it.each([
      ['invalid JSON', '{"summary":'],
      ['an array string', '[1,2]'],
      ['an array value', [1, 2]],
      ['a JSON string', '"text"'],
      ['a number', 42],
      ['null', null],
    ])('arguments that are %s give null', async (_label, args) => {
      const fake = respondWith(okBody({ toolCalls: [toolCall(args)] }));

      const result = await callCompatible(CONFIG, request(), fake);

      expect(result.toolInput).toBeNull();
    });

    it('a call to a different tool is ignored', async () => {
      const fake = respondWith(
        okBody({ toolCalls: [toolCall('{"summary":"x"}', 'other_tool')] }),
      );

      const result = await callCompatible(CONFIG, request(), fake);

      expect(result.toolInput).toBeNull();
    });

    it('text only', async () => {
      const fake = respondWith(okBody({ content: 'Just text' }));

      await expect(callCompatible(CONFIG, request(), fake)).resolves.toEqual({
        toolInput: null,
        text: 'Just text',
        truncated: false,
        usage: { inputTokens: 90, outputTokens: 30 },
      });
    });

    it.each([null, '', 42, [{ type: 'text', text: 'parts' }]])(
      'content %p gives empty text',
      async (content) => {
        const fake = respondWith(okBody({ content }));

        const result = await callCompatible(CONFIG, request(), fake);

        expect(result.text).toBe('');
      },
    );

    it("finish_reason 'length' is truncated", async () => {
      const fake = respondWith(okBody({ content: '', finishReason: 'length' }));

      const result = await callCompatible(CONFIG, request(), fake);

      expect(result.truncated).toBe(true);
      expect(result.toolInput).toBeNull();
    });

    it('missing or non-numeric usage counts as zero', async () => {
      const missing = respondWith(okBody({ content: 'hi' }, { usage: null }));
      await expect(callCompatible(CONFIG, request(), missing)).resolves.toEqual(
        expect.objectContaining({ usage: { inputTokens: 0, outputTokens: 0 } }),
      );

      const odd = respondWith(
        okBody(
          { content: 'hi' },
          { usage: { prompt_tokens: '9', completion_tokens: Infinity } },
        ),
      );
      await expect(callCompatible(CONFIG, request(), odd)).resolves.toEqual(
        expect.objectContaining({ usage: { inputTokens: 0, outputTokens: 0 } }),
      );
    });

    it.each([
      ['not JSON', '<html>gateway</html>'],
      ['JSON without choices', '{"id":"x"}'],
      ['empty choices', '{"choices":[]}'],
      ['a choice without message', '{"choices":[{"finish_reason":"stop"}]}'],
      ['JSON null', 'null'],
    ])('a 2xx body that is %s cannot be read', async (_label, body) => {
      const fake = respondWith(body);

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error(
          'The AI provider API returned a response that could not be read',
        ),
      );
    });
  });

  describe('errors', () => {
    it('a JSON error body gives LlmHttpError with error.message', async () => {
      const fake = respondWith(
        { error: { message: 'tool_choice is not supported', code: 400 } },
        { status: 400, statusText: 'Bad Request' },
      );

      const promise = callCompatible(CONFIG, request(), fake);

      await expect(promise).rejects.toBeInstanceOf(LlmHttpError);
      await expect(promise).rejects.toMatchObject({
        status: 400,
        provider: 'compatible',
        message: 'AI provider API error 400: tool_choice is not supported',
      });
    });

    it('a JSON error wrapped in an array (some servers) uses its message', async () => {
      const fake = respondWith(
        [{ error: { code: 400, message: 'Invalid JSON payload' } }],
        { status: 400 },
      );

      await expect(
        messageOf(callCompatible(CONFIG, request(), fake)),
      ).resolves.toBe('AI provider API error 400: Invalid JSON payload');
    });

    it('a JSON error that is a string, or a top-level message', async () => {
      const asString = respondWith(
        { error: 'model "x" not found, try pulling it first' },
        { status: 404 },
      );
      await expect(
        messageOf(callCompatible(CONFIG, request(), asString)),
      ).resolves.toBe(
        'AI provider API error 404: model "x" not found, try pulling it first',
      );

      const topLevel = respondWith(
        { message: 'Unauthorized' },
        { status: 401 },
      );
      await expect(
        messageOf(callCompatible(CONFIG, request(), topLevel)),
      ).resolves.toBe('AI provider API error 401: Unauthorized');
    });

    it('a plain-text error body is used as the detail', async () => {
      const fake = respondWith('rate limited, slow down', {
        status: 429,
        headers: { 'Content-Type': 'text/plain' },
      });

      await expect(
        callCompatible(CONFIG, request(), fake),
      ).rejects.toMatchObject({
        status: 429,
        message: 'AI provider API error 429: rate limited, slow down',
      });
    });

    it('an empty error body falls back to the status text', async () => {
      const fake = respondWith('', {
        status: 422,
        statusText: 'Unprocessable Entity',
      });

      await expect(
        callCompatible(CONFIG, request(), fake),
      ).rejects.toMatchObject({
        status: 422,
        message: 'AI provider API error 422: Unprocessable Entity',
      });
    });

    it('cuts the detail to 500 characters', async () => {
      const fake = respondWith('y'.repeat(1000), { status: 500 });

      const message = await messageOf(callCompatible(CONFIG, request(), fake));

      expect(message).toBe(`AI provider API error 500: ${'y'.repeat(500)}`);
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

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error('The AI provider API did not answer within 120 seconds'),
      );
    });

    it('a network failure uses the cause message', async () => {
      const failure = new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 127.0.0.1:11434'),
      });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(failure),
      );

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error(
          'Could not reach the AI provider API: connect ECONNREFUSED 127.0.0.1:11434',
        ),
      );
    });

    it('a refused connection to localhost (AggregateError cause) uses its first error', async () => {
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

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error(
          'Could not reach the AI provider API: connect ECONNREFUSED ::1:11434',
        ),
      );
    });

    it('an empty cause message falls back to the cause code', async () => {
      const cause = Object.assign(new Error(''), { code: 'ECONNREFUSED' });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed', { cause })),
      );

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the AI provider API: ECONNREFUSED'),
      );
    });

    it('an empty cause with nothing usable falls back to the error message', async () => {
      const cause = Object.assign(new Error(''), { errors: [], code: 42 });
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new TypeError('fetch failed', { cause })),
      );

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the AI provider API: fetch failed'),
      );
    });

    it('an empty error without cause gives "unknown error"', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () => Promise.reject(new Error('')),
      );

      await expect(callCompatible(CONFIG, request(), fake)).rejects.toThrow(
        new Error('Could not reach the AI provider API: unknown error'),
      );
    });

    it('a network failure never echoes credentials from a URL', async () => {
      const fake: FakeFetch = jest.fn<Promise<Response>, [string, RequestInit]>(
        () =>
          Promise.reject(
            new TypeError(
              'Request cannot be constructed from a URL that includes credentials: https://proxyuser:S3cretPass@llm.example/v1/chat/completions',
            ),
          ),
      );

      const message = await messageOf(callCompatible(CONFIG, request(), fake));

      expect(message).toBe(
        'Could not reach the AI provider API: Request cannot be constructed from a URL that includes credentials: https://llm.example/v1/chat/completions',
      );
    });

    it('redacts the key before cutting the detail, so no part of it leaks', async () => {
      const fake = respondWith(
        { error: { message: `${'a'.repeat(490)}${KEY}` } },
        { status: 401 },
      );

      const message = await messageOf(callCompatible(CONFIG, request(), fake));

      expect(message).toContain('[redacted]');
      for (let length = 4; length <= KEY.length; length++) {
        expect(message).not.toContain(KEY.slice(0, length));
      }
    });

    it('the key never appears in any thrown message', async () => {
      const fakes: FakeFetch[] = [
        respondWith(
          { error: { message: `Invalid API Key ${KEY}` } },
          { status: 401 },
        ),
        respondWith(`denied for ${KEY}`, { status: 403 }),
        jest.fn<Promise<Response>, [string, RequestInit]>(() =>
          Promise.reject(
            new TypeError('fetch failed', {
              cause: new Error(`bad header Bearer ${KEY}`),
            }),
          ),
        ),
        respondWith('not json'),
      ];
      for (const fake of fakes) {
        const message = await messageOf(
          callCompatible(CONFIG, request(), fake),
        );
        expect(message).not.toBe('');
        expect(message).not.toContain(KEY);
      }
    });
  });
});
