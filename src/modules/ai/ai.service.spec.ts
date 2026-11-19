// Service-level tests for the multi-provider path, through the Nest testing
// module and the controller (no HTTP server, no network: fetch is faked).
import { InternalServerErrorException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Anthropic from '@anthropic-ai/sdk';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiChatDto } from './dto/ai-chat.dto';
import { JwtAuthGuard } from '../../shared/auth/jwt-auth.guard';

const mockCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

const MockAnthropic = Anthropic as unknown as jest.Mock;

const VARIABLES = [
  'AI_MODEL',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'AI_BASE_URL',
  'AI_API_KEY',
  'AI_MAX_OUTPUT_TOKENS',
  'AI_TOOL_CHOICE',
  'AI_REASONING_EFFORT',
];

const OPENAI_KEY = 'sk-service-test-openai';

const DTO: AiChatDto = {
  messages: [{ role: 'user', content: 'Total sales by region, as bars' }],
  context: {
    tables: [
      {
        name: 'sales',
        columns: [
          { name: 'region', type: 'VARCHAR' },
          { name: 'amount', type: 'DOUBLE' },
        ],
      },
    ],
    nodeCount: 0,
  },
};

const PLAN = {
  summary: '  Creé un gráfico de barras.  ',
  nodes: [
    { id: 'source', type: 'from', config: { tableName: 'sales' } },
    { id: 'chart_final', type: 'chart', config: { chartType: 'bar' } },
  ],
  edges: [{ from: 'source', to: 'chart_final' }],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function openAiBody(output: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id: 'resp_1',
    status: 'completed',
    output,
    usage: { input_tokens: 321, output_tokens: 54 },
    ...extra,
  };
}

function chatCompletionBody(message: Record<string, unknown>) {
  return {
    id: 'chatcmpl-1',
    choices: [{ index: 0, message, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 210, completion_tokens: 40 },
  };
}

describe('AiService with a configurable provider (via AiController)', () => {
  const saved: Record<string, string | undefined> = {};
  let controller: AiController;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(async () => {
    for (const key of VARIABLES) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    mockCreate.mockReset();
    MockAnthropic.mockClear();
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected fetch'));

    const moduleRef = await Test.createTestingModule({
      controllers: [AiController],
      providers: [AiService],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = moduleRef.get(AiController);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    for (const key of VARIABLES) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function sentBody(call = 0): Record<string, unknown> {
    const init = fetchSpy.mock.calls[call][1] as RequestInit;
    return JSON.parse(init.body as string) as Record<string, unknown>;
  }

  describe('openai', () => {
    beforeEach(() => {
      process.env.AI_MODEL = 'openai:test-model';
      process.env.OPENAI_API_KEY = OPENAI_KEY;
    });

    it('returns the same { reply, plan, usage } contract', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          openAiBody([
            {
              type: 'function_call',
              call_id: 'call_1',
              name: 'create_canvas_graph',
              arguments: JSON.stringify(PLAN),
            },
          ]),
        ),
      );

      const result = await controller.chat(DTO);

      expect(result).toEqual({
        reply: 'Creé un gráfico de barras.',
        plan: PLAN,
        usage: { input_tokens: 321, output_tokens: 54 },
      });
      expect(mockCreate).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toBe(
        'https://api.openai.com/v1/responses',
      );
      const body = sentBody();
      expect(body.model).toBe('test-model');
      expect(body.max_output_tokens).toBe(8000);
      expect(body.instructions).toContain('**sales** (2 columns)');
      expect(body.instructions).toContain(
        'Always use the tool "create_canvas_graph".',
      );
      expect(body.input).toEqual([
        { role: 'user', content: 'Total sales by region, as bars' },
      ]);
      const tools = body.tools as Array<Record<string, unknown>>;
      expect(tools[0].name).toBe('create_canvas_graph');
      expect(tools[0].parameters).toEqual(
        expect.objectContaining({
          type: 'object',
          required: ['summary', 'nodes', 'edges'],
        }),
      );
      expect(body.store).toBe(false);
    });

    it('retries once in auto when forced tool choice is rejected with 400', async () => {
      fetchSpy
        .mockResolvedValueOnce(
          jsonResponse(
            { error: { message: 'tool_choice is not supported' } },
            400,
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse(
            openAiBody([
              {
                type: 'message',
                content: [{ type: 'output_text', text: 'Solo texto' }],
              },
            ]),
          ),
        );

      const result = await controller.chat(DTO);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sentBody(0).tool_choice).toEqual({
        type: 'function',
        name: 'create_canvas_graph',
      });
      expect(sentBody(1).tool_choice).toBe('auto');
      expect(result).toEqual({
        reply: 'Solo texto',
        plan: null,
        usage: { input_tokens: 321, output_tokens: 54 },
      });
    });

    it('an HTTP error surfaces as InternalServerErrorException without the key', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          { error: { message: `Incorrect API key provided: ${OPENAI_KEY}` } },
          401,
        ),
      );

      const err = await controller.chat(DTO).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(InternalServerErrorException);
      const message = (err as Error).message;
      expect(message).toMatch(/^OpenAI API error 401: /);
      expect(message).not.toContain(OPENAI_KEY);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('a truncated answer without plan surfaces the AI_MAX_OUTPUT_TOKENS message', async () => {
      process.env.AI_MAX_OUTPUT_TOKENS = '3000';
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          openAiBody([{ type: 'reasoning', summary: [] }], {
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
          }),
        ),
      );

      await expect(controller.chat(DTO)).rejects.toThrow(
        new InternalServerErrorException(
          'The model reached AI_MAX_OUTPUT_TOKENS (3000) before returning the plan. Raise AI_MAX_OUTPUT_TOKENS or lower the reasoning effort.',
        ),
      );
    });
  });

  describe('compatible', () => {
    beforeEach(() => {
      process.env.AI_MODEL = 'compatible:llama3.2:latest';
      process.env.AI_BASE_URL = 'http://localhost:11434/v1/';
    });

    it('returns the same { reply, plan, usage } contract', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          chatCompletionBody({
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'create_canvas_graph',
                  arguments: JSON.stringify(PLAN),
                },
              },
            ],
          }),
        ),
      );

      const result = await controller.chat(DTO);

      expect(result).toEqual({
        reply: 'Creé un gráfico de barras.',
        plan: PLAN,
        usage: { input_tokens: 210, output_tokens: 40 },
      });
      expect(mockCreate).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls[0][0]).toBe(
        'http://localhost:11434/v1/chat/completions',
      );
      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      const body = sentBody();
      expect(body.model).toBe('llama3.2:latest');
      expect(body.max_tokens).toBe(4096);
      const messages = body.messages as Array<Record<string, string>>;
      expect(messages[0].role).toBe('system');
      expect(messages[0].content).toContain('**sales** (2 columns)');
    });

    it('AI_TOOL_CHOICE=auto sends auto on the first and only call', async () => {
      process.env.AI_TOOL_CHOICE = 'auto';
      process.env.AI_API_KEY = 'compat-key';
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          chatCompletionBody({ role: 'assistant', content: 'Texto libre' }),
        ),
      );

      const result = await controller.chat(DTO);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(sentBody().tool_choice).toBe('auto');
      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization: 'Bearer compat-key',
      });
      expect(result.reply).toBe('Texto libre');
      expect(result.plan).toBeNull();
    });
  });

  describe('configuration errors', () => {
    it.each([
      [
        { AI_MODEL: 'gemini' },
        'AI_MODEL must look like "<provider>:<model>" with provider anthropic, openai or compatible',
      ],
      [
        { AI_MODEL: 'openai:test-model' },
        'OPENAI_API_KEY environment variable is not set',
      ],
      [
        { AI_MODEL: 'compatible:m' },
        'AI_BASE_URL environment variable is not set',
      ],
      [
        { AI_MODEL: 'compatible:m', AI_BASE_URL: 'ftp://example.test' },
        'AI_BASE_URL must be an http or https URL',
      ],
      [
        { ANTHROPIC_API_KEY: 'test-key', AI_MAX_OUTPUT_TOKENS: 'lots' },
        'AI_MAX_OUTPUT_TOKENS must be a positive integer',
      ],
      [
        { ANTHROPIC_API_KEY: 'test-key', AI_TOOL_CHOICE: 'required' },
        'AI_TOOL_CHOICE must be "forced" or "auto"',
      ],
      [
        {
          AI_MODEL: 'openai:m',
          OPENAI_API_KEY: 'k',
          AI_REASONING_EFFORT: 'Low!',
        },
        'AI_REASONING_EFFORT must be a lowercase word',
      ],
    ])('%p -> InternalServerErrorException(%p)', async (env, message) => {
      Object.assign(process.env, env);

      const err = await controller.chat(DTO).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect((err as Error).message).toBe(message);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('anthropic', () => {
    it('forced rejected with 400 retries once in auto through the SDK', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      process.env.AI_MODEL = 'anthropic:some-claude';
      mockCreate
        .mockRejectedValueOnce(
          Object.assign(new Error('400 tool_choice not supported'), {
            status: 400,
          }),
        )
        .mockResolvedValueOnce({
          content: [
            { type: 'tool_use', name: 'create_canvas_graph', input: PLAN },
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 9, output_tokens: 8 },
        });

      const result = await controller.chat(DTO);

      expect(mockCreate).toHaveBeenCalledTimes(2);
      const second = mockCreate.mock.calls[1][0] as Record<string, unknown>;
      expect(second.model).toBe('some-claude');
      expect(second.tool_choice).toEqual({
        type: 'auto',
        disable_parallel_tool_use: true,
      });
      expect(result).toEqual({
        reply: 'Creé un gráfico de barras.',
        plan: PLAN,
        usage: { input_tokens: 9, output_tokens: 8 },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
