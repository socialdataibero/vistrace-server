import Anthropic from '@anthropic-ai/sdk';
import { callAnthropic } from './anthropic.connector';
import { LlmConfig, LlmHttpError, LlmRequest } from './llm.types';

const mockCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

const MockAnthropic = Anthropic as unknown as jest.Mock;

const CONFIG: LlmConfig = {
  provider: 'anthropic',
  model: 'claude-sonnet-4-6',
  maxOutputTokens: 1400,
  toolChoice: 'forced',
  apiKey: 'test-key',
};

const TOOL = {
  name: 'create_canvas_graph',
  description: 'Return a plan',
  parameters: { type: 'object', properties: {} },
};

function request(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: 'claude-sonnet-4-6',
    system: 'System prompt',
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
    ],
    tool: TOOL,
    toolChoice: 'forced',
    maxOutputTokens: 1400,
    ...overrides,
  };
}

function response(
  content: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    stop_reason: 'tool_use',
    content,
    usage: { input_tokens: 50, output_tokens: 10 },
    ...extra,
  };
}

function toolUse(input: unknown, name = TOOL.name) {
  return { type: 'tool_use', id: 'toolu_1', name, input };
}

describe('callAnthropic (installed SDK)', () => {
  beforeEach(() => {
    mockCreate.mockReset();
    MockAnthropic.mockClear();
  });

  describe('request', () => {
    it('forced: same call as today, nothing else', async () => {
      mockCreate.mockResolvedValue(response([toolUse({ summary: 'x' })]));

      await callAnthropic(CONFIG, request());

      expect(MockAnthropic).toHaveBeenCalledWith({ apiKey: 'test-key' });
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockCreate.mock.calls[0]).toHaveLength(1);
      expect(mockCreate.mock.calls[0][0]).toEqual({
        model: 'claude-sonnet-4-6',
        max_tokens: 1400,
        system: 'System prompt',
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi' },
        ],
        tools: [
          {
            name: TOOL.name,
            description: TOOL.description,
            input_schema: TOOL.parameters,
          },
        ],
        tool_choice: {
          type: 'tool',
          name: TOOL.name,
          disable_parallel_tool_use: true,
        },
      });
    });

    it('auto: tool_choice auto without parallel tool use; model and limit from the request', async () => {
      mockCreate.mockResolvedValue(response([{ type: 'text', text: 'hi' }]));

      await callAnthropic(
        CONFIG,
        request({
          toolChoice: 'auto',
          model: 'other-model',
          maxOutputTokens: 999,
          reasoningEffort: 'low',
        }),
      );

      const arg = mockCreate.mock.calls[0][0] as Record<string, unknown>;
      expect(arg.tool_choice).toEqual({
        type: 'auto',
        disable_parallel_tool_use: true,
      });
      expect(arg.model).toBe('other-model');
      expect(arg.max_tokens).toBe(999);
      expect(Object.keys(arg).sort()).toEqual(
        [
          'max_tokens',
          'messages',
          'model',
          'system',
          'tool_choice',
          'tools',
        ].sort(),
      );
    });
  });

  describe('response parsing', () => {
    it('the last tool_use with the tool name wins; first non-empty text', async () => {
      mockCreate.mockResolvedValue(
        response([
          { type: 'text', text: '' },
          { type: 'text', text: 'first text' },
          toolUse({ summary: 'first' }),
          toolUse({ summary: 'other' }, 'other_tool'),
          { type: 'text', text: 'second text' },
          toolUse({ summary: 'last' }),
        ]),
      );

      await expect(callAnthropic(CONFIG, request())).resolves.toEqual({
        toolInput: { summary: 'last' },
        text: 'first text',
        truncated: false,
        usage: { inputTokens: 50, outputTokens: 10 },
      });
    });

    it('a different tool name alone gives null', async () => {
      mockCreate.mockResolvedValue(response([toolUse({ a: 1 }, 'other_tool')]));

      const result = await callAnthropic(CONFIG, request());

      expect(result.toolInput).toBeNull();
      expect(result.text).toBe('');
    });

    it.each([null, [1, 2], 'text', 3])(
      'a tool input that is not a plain object (%p) is ignored',
      async (input) => {
        mockCreate.mockResolvedValue(response([toolUse(input)]));

        const result = await callAnthropic(CONFIG, request());

        expect(result.toolInput).toBeNull();
      },
    );

    it("stop_reason 'max_tokens' is truncated", async () => {
      mockCreate.mockResolvedValue(
        response([{ type: 'text', text: 'partial' }], {
          stop_reason: 'max_tokens',
        }),
      );

      const result = await callAnthropic(CONFIG, request());

      expect(result.truncated).toBe(true);
    });

    it('missing usage counts as zero', async () => {
      mockCreate.mockResolvedValue(
        response([{ type: 'text', text: 'x' }], { usage: undefined }),
      );

      const result = await callAnthropic(CONFIG, request());

      expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    });
  });

  describe('errors', () => {
    it('an error with a numeric status becomes LlmHttpError with the same message', async () => {
      const sdkError = Object.assign(
        new Error('400 {"type":"error","error":{"message":"bad"}}'),
        { status: 400 },
      );
      mockCreate.mockRejectedValue(sdkError);

      const promise = callAnthropic(CONFIG, request());

      await expect(promise).rejects.toBeInstanceOf(LlmHttpError);
      await expect(promise).rejects.toMatchObject({
        message: '400 {"type":"error","error":{"message":"bad"}}',
        status: 400,
        provider: 'anthropic',
      });
    });

    it('other errors pass through untouched', async () => {
      const plain = new Error('boom');
      const noStatus = Object.assign(new Error('Connection error.'), {
        status: undefined,
      });
      const textStatus = Object.assign(new Error('odd'), { status: '500' });
      const notAnError = { status: 400, message: 'plain object' };
      for (const err of [plain, noStatus, textStatus, notAnError, 'a string']) {
        mockCreate.mockRejectedValueOnce(err);
        await expect(callAnthropic(CONFIG, request())).rejects.toBe(err);
      }
    });
  });
});
