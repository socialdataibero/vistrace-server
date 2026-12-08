import { classifyChatError } from '../settings/ai-errors';
import { callCompatible } from './compatible.connector';
import { LlmCall, runLlmChat } from './llm-chat';
import { callOpenAi } from './openai.connector';
import { LlmConfig, LlmHttpError, LlmRequest, LlmResponse } from './llm.types';

const CONFIG: LlmConfig = {
  provider: 'openai',
  model: 'test-model',
  maxOutputTokens: 8000,
  toolChoice: 'forced',
  apiKey: 'test-key',
  baseUrl: 'https://api.openai.com/v1',
};

const INPUT = {
  system: 'System prompt',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  tool: {
    name: 'create_canvas_graph',
    description: 'Return a plan',
    parameters: { type: 'object' },
  },
};

function ok(overrides: Partial<LlmResponse> = {}): LlmResponse {
  return {
    toolInput: { summary: 'Done', nodes: [], edges: [] },
    text: 'some text',
    truncated: false,
    usage: { inputTokens: 10, outputTokens: 5 },
    ...overrides,
  };
}

function httpError(status: number, message = `error ${status}`) {
  return new LlmHttpError(message, status, 'openai');
}

function fakeCall(...results: Array<LlmResponse | Error>) {
  const call = jest.fn<Promise<LlmResponse>, [LlmConfig, LlmRequest]>();
  for (const result of results) {
    if (result instanceof Error) call.mockRejectedValueOnce(result);
    else call.mockResolvedValueOnce(result);
  }
  return call;
}

describe('runLlmChat', () => {
  it('builds the request from the configuration and the input', async () => {
    const call = fakeCall(ok());

    await runLlmChat(
      { ...CONFIG, reasoningEffort: 'low', maxOutputTokens: 321 },
      INPUT,
      call as LlmCall,
    );

    expect(call).toHaveBeenCalledTimes(1);
    const [config, request] = call.mock.calls[0];
    expect(config.provider).toBe('openai');
    expect(request).toEqual({
      model: 'test-model',
      system: 'System prompt',
      messages: [{ role: 'user', content: 'Hello' }],
      tool: INPUT.tool,
      toolChoice: 'forced',
      maxOutputTokens: 321,
      reasoningEffort: 'low',
    });
  });

  it('omits reasoningEffort when it is not configured', async () => {
    const call = fakeCall(ok());

    await runLlmChat(CONFIG, INPUT, call as LlmCall);

    expect(call.mock.calls[0][1]).not.toHaveProperty('reasoningEffort');
  });

  it('returns toolInput, text and usage on success with one call', async () => {
    const call = fakeCall(ok());

    await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).resolves.toEqual({
      toolInput: { summary: 'Done', nodes: [], edges: [] },
      text: 'some text',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('auto configuration sends auto on the first attempt', async () => {
    const call = fakeCall(ok());

    await runLlmChat({ ...CONFIG, toolChoice: 'auto' }, INPUT, call as LlmCall);

    expect(call.mock.calls[0][1].toolChoice).toBe('auto');
  });

  it.each([400, 422])(
    'forced + %i retries once in auto and returns the retry result',
    async (status) => {
      const call = fakeCall(
        httpError(status),
        ok({ usage: { inputTokens: 7, outputTokens: 3 } }),
      );

      const result = await runLlmChat(CONFIG, INPUT, call as LlmCall);

      expect(call).toHaveBeenCalledTimes(2);
      expect(call.mock.calls[0][1].toolChoice).toBe('forced');
      expect(call.mock.calls[1][1].toolChoice).toBe('auto');
      expect({ ...call.mock.calls[1][1], toolChoice: 'forced' }).toEqual(
        call.mock.calls[0][1],
      );
      expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 3 });
    },
  );

  it.each([401, 403, 404, 429, 500, 503])(
    'forced + %i does not retry',
    async (status) => {
      const error = httpError(status);
      const call = fakeCall(error, ok());

      await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).rejects.toBe(
        error,
      );
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  it('auto + 400 does not retry', async () => {
    const error = httpError(400);
    const call = fakeCall(error, ok());

    await expect(
      runLlmChat({ ...CONFIG, toolChoice: 'auto' }, INPUT, call as LlmCall),
    ).rejects.toBe(error);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('errors that are not LlmHttpError are not retried', async () => {
    const error = Object.assign(new Error('looks like http'), { status: 400 });
    const call = fakeCall(error, ok());

    await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).rejects.toBe(
      error,
    );
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('when the retry fails its error is thrown and there is no third call', async () => {
    const first = httpError(400, 'first');
    const second = httpError(400, 'second');
    const call = fakeCall(first, second, ok());

    await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).rejects.toBe(
      second,
    );
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never makes more than two calls', async () => {
    const call = jest
      .fn<Promise<LlmResponse>, [LlmConfig, LlmRequest]>()
      .mockRejectedValue(httpError(422));

    await expect(
      runLlmChat(CONFIG, INPUT, call as LlmCall),
    ).rejects.toBeInstanceOf(LlmHttpError);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('truncated without tool input throws with the configured limit', async () => {
    const call = fakeCall(ok({ toolInput: null, truncated: true, text: '' }));

    await expect(
      runLlmChat({ ...CONFIG, maxOutputTokens: 2500 }, INPUT, call as LlmCall),
    ).rejects.toThrow(
      new Error(
        'The model reached AI_MAX_OUTPUT_TOKENS (2500) before returning the plan. Raise AI_MAX_OUTPUT_TOKENS or lower the reasoning effort.',
      ),
    );
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('truncated after the auto retry also throws', async () => {
    const call = fakeCall(
      httpError(400),
      ok({ toolInput: null, truncated: true }),
    );

    await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).rejects.toThrow(
      'The model reached AI_MAX_OUTPUT_TOKENS (8000) before returning the plan.',
    );
  });

  it('anthropic: truncated WITH tool input throws with the configured limit', async () => {
    const call = fakeCall(ok({ truncated: true }));

    await expect(
      runLlmChat(
        { ...CONFIG, provider: 'anthropic', maxOutputTokens: 4096 },
        INPUT,
        call as LlmCall,
      ),
    ).rejects.toThrow(
      new Error(
        'The model reached AI_MAX_OUTPUT_TOKENS (4096) before returning the plan. Raise AI_MAX_OUTPUT_TOKENS or lower the reasoning effort.',
      ),
    );
  });

  it('anthropic: the error of a cut answer with a tool object classifies as ai_truncated', async () => {
    const call = fakeCall(ok({ truncated: true }));

    const err = await runLlmChat(
      { ...CONFIG, provider: 'anthropic' },
      INPUT,
      call as LlmCall,
    ).catch((e: unknown) => e);

    expect(classifyChatError(err)).toBe('ai_truncated');
  });

  it('anthropic: truncated WITH tool input after the auto retry also throws', async () => {
    const call = fakeCall(httpError(400), ok({ truncated: true }));

    await expect(
      runLlmChat({ ...CONFIG, provider: 'anthropic' }, INPUT, call as LlmCall),
    ).rejects.toThrow(
      'The model reached AI_MAX_OUTPUT_TOKENS (8000) before returning the plan.',
    );
    expect(call).toHaveBeenCalledTimes(2);
  });

  it.each(['openai', 'compatible'] as const)(
    '%s: a complete tool call that comes with a cut flag is returned',
    async (provider) => {
      const call = fakeCall(ok({ truncated: true }));

      const result = await runLlmChat(
        { ...CONFIG, provider },
        INPUT,
        call as LlmCall,
      );

      expect(result.toolInput).toEqual({
        summary: 'Done',
        nodes: [],
        edges: [],
      });
    },
  );

  it.each(['anthropic', 'openai', 'compatible'] as const)(
    '%s: truncated without tool input throws',
    async (provider) => {
      const call = fakeCall(ok({ toolInput: null, truncated: true }));

      await expect(
        runLlmChat({ ...CONFIG, provider }, INPUT, call as LlmCall),
      ).rejects.toThrow(
        'The model reached AI_MAX_OUTPUT_TOKENS (8000) before returning the plan.',
      );
    },
  );

  describe('through the real connectors', () => {
    const plan = {
      summary: 'Listo',
      nodes: [
        {
          id: 'g',
          type: 'chart',
          config: { variant: 'code', customCode: 'return Plot.plot({})' },
        },
      ],
      edges: [],
    };
    const answer = (body: unknown) =>
      (() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )) as unknown as typeof fetch;

    it('compatible: finish_reason length with a complete, parseable tool call returns the plan', async () => {
      const fetchImpl = answer({
        choices: [
          {
            finish_reason: 'length',
            message: {
              content: null,
              tool_calls: [
                {
                  type: 'function',
                  function: {
                    name: 'create_canvas_graph',
                    arguments: JSON.stringify(plan),
                  },
                },
              ],
            },
          },
        ],
        usage: {},
      });
      const config: LlmConfig = {
        provider: 'compatible',
        model: 'm',
        maxOutputTokens: 4096,
        toolChoice: 'forced',
        baseUrl: 'http://example.invalid',
      };

      const result = await runLlmChat(config, INPUT, (c, r) =>
        callCompatible(c, r, fetchImpl),
      );

      expect(result.toolInput).toEqual(plan);
    });

    it('openai: incomplete with a completed function_call item returns the plan', async () => {
      const fetchImpl = answer({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [
          {
            type: 'function_call',
            status: 'completed',
            name: 'create_canvas_graph',
            arguments: JSON.stringify(plan),
          },
          {
            type: 'message',
            status: 'incomplete',
            content: [{ type: 'output_text', text: 'Además…' }],
          },
        ],
        usage: {},
      });

      const result = await runLlmChat({ ...CONFIG }, INPUT, (c, r) =>
        callOpenAi(c, r, fetchImpl),
      );

      expect(result.toolInput).toEqual(plan);
    });
  });

  it('not truncated WITH tool input is returned', async () => {
    const call = fakeCall(ok({ truncated: false }));

    const result = await runLlmChat(CONFIG, INPUT, call as LlmCall);

    expect(result.toolInput).toEqual({ summary: 'Done', nodes: [], edges: [] });
  });

  it('forced rejected, then auto answers complete: returned', async () => {
    const call = fakeCall(httpError(400), ok());

    const result = await runLlmChat(CONFIG, INPUT, call as LlmCall);

    expect(result.toolInput).toEqual({ summary: 'Done', nodes: [], edges: [] });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('no tool input and not truncated is returned as text', async () => {
    const call = fakeCall(ok({ toolInput: null, text: 'only text' }));

    await expect(runLlmChat(CONFIG, INPUT, call as LlmCall)).resolves.toEqual({
      toolInput: null,
      text: 'only text',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
  });
});
