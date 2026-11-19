// Characterization tests: they pin the behaviour of AiService.chat as it was
// before the multi-provider refactor (default path, only ANTHROPIC_API_KEY set).
// This file must keep passing, unmodified, against the original service.
import { InternalServerErrorException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Anthropic from '@anthropic-ai/sdk';
import { AiService } from './ai.service';
import { AiChatDto } from './dto/ai-chat.dto';

const mockCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

const MockAnthropic = Anthropic as unknown as jest.Mock;

const TOOL_NAME = 'create_canvas_graph';
const FALLBACK_REPLY =
  'Preparé una respuesta, pero no pude resumirla correctamente.';

const NEW_VARIABLES = [
  'AI_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'AI_BASE_URL',
  'AI_API_KEY',
  'AI_MAX_OUTPUT_TOKENS',
  'AI_TOOL_CHOICE',
  'AI_REASONING_EFFORT',
];
const TOUCHED_VARIABLES = ['ANTHROPIC_API_KEY', ...NEW_VARIABLES];

const FULL_DTO: AiChatDto = {
  messages: [
    { role: 'user', content: 'Show sales by region as a bar chart' },
    { role: 'assistant', content: 'Which year?' },
    { role: 'user', content: '2024 please' },
  ],
  context: {
    tables: [
      {
        name: 'sales',
        columns: [
          { name: 'region', type: 'VARCHAR' },
          { name: 'amount', type: 'DOUBLE' },
          { name: 'year', type: 'INTEGER' },
        ],
      },
      {
        name: 'regions',
        columns: [{ name: 'code', type: 'VARCHAR' }],
      },
    ],
    nodeCount: 2,
    existingNodes: [
      {
        ref: 'node_a',
        type: 'from',
        status: 'success',
        summary: 'From sales',
        columns: ['region', 'amount', 'year'],
      },
      {
        ref: 'node_b',
        type: 'chart',
        status: 'idle',
        summary: 'Empty chart',
      },
    ],
  },
};

const SIMPLE_DTO: AiChatDto = {
  messages: [{ role: 'user', content: 'Hello' }],
};

function anthropicResponse(
  content: unknown[],
  usage = { input_tokens: 11, output_tokens: 7 },
) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-6',
    stop_reason: 'tool_use',
    stop_sequence: null,
    content,
    usage,
  };
}

function toolUse(input: unknown, name = TOOL_NAME) {
  return { type: 'tool_use', id: `toolu_${name}`, name, input };
}

function text(value: string) {
  return { type: 'text', text: value };
}

describe('AiService characterization (default Anthropic path)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let service: AiService;

  beforeEach(async () => {
    for (const key of TOUCHED_VARIABLES) savedEnv[key] = process.env[key];
    for (const key of NEW_VARIABLES) delete process.env[key];
    process.env.ANTHROPIC_API_KEY = 'test-key';

    mockCreate.mockReset();
    MockAnthropic.mockClear();

    const moduleRef = await Test.createTestingModule({
      providers: [AiService],
    }).compile();
    service = moduleRef.get(AiService);
  });

  afterEach(() => {
    for (const key of TOUCHED_VARIABLES) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('request', () => {
    it('builds the client with the key and makes exactly one messages.create call', async () => {
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse({ summary: 'ok', nodes: [], edges: [] })]),
      );

      await service.chat(SIMPLE_DTO);

      expect(MockAnthropic).toHaveBeenCalledTimes(1);
      expect(MockAnthropic).toHaveBeenCalledWith({ apiKey: 'test-key' });
      expect(MockAnthropic.mock.calls[0]).toHaveLength(1);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockCreate.mock.calls[0]).toHaveLength(1);
    });

    it('sends exactly the same keys and values as today', async () => {
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse({ summary: 'ok', nodes: [], edges: [] })]),
      );

      await service.chat(FULL_DTO);

      const arg = mockCreate.mock.calls[0][0] as Record<string, unknown>;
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
      expect(arg.model).toBe('claude-sonnet-4-6');
      expect(arg.max_tokens).toBe(1400);
      expect(arg.messages).toEqual([
        { role: 'user', content: 'Show sales by region as a bar chart' },
        { role: 'assistant', content: 'Which year?' },
        { role: 'user', content: '2024 please' },
      ]);
      expect(arg.tool_choice).toEqual({
        type: 'tool',
        name: TOOL_NAME,
        disable_parallel_tool_use: true,
      });
      const tools = arg.tools as Array<Record<string, unknown>>;
      expect(tools).toHaveLength(1);
      expect(Object.keys(tools[0]).sort()).toEqual(
        ['description', 'input_schema', 'name'].sort(),
      );
      expect(tools[0].name).toBe(TOOL_NAME);
      expect(typeof arg.system).toBe('string');
    });

    it('pins the full messages.create argument (system prompt and tool schema)', async () => {
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse({ summary: 'ok', nodes: [], edges: [] })]),
      );

      await service.chat(FULL_DTO);

      expect(mockCreate.mock.calls[0][0]).toMatchSnapshot();
    });

    it('forwards only role and content of each message', async () => {
      mockCreate.mockResolvedValue(anthropicResponse([text('hi')]));
      const dto = {
        messages: [{ role: 'user', content: 'Hello', extra: 'dropped', id: 3 }],
      } as unknown as AiChatDto;

      await service.chat(dto);

      const arg = mockCreate.mock.calls[0][0] as Record<string, unknown>;
      expect(arg.messages).toEqual([{ role: 'user', content: 'Hello' }]);
      expect(
        Object.keys((arg.messages as Array<Record<string, unknown>>)[0]),
      ).toEqual(['role', 'content']);
    });

    it('without context the system prompt has no context sections', async () => {
      mockCreate.mockResolvedValue(anthropicResponse([text('hi')]));

      await service.chat(SIMPLE_DTO);

      const system = (mockCreate.mock.calls[0][0] as { system: string }).system;
      expect(system).toContain(`Always use the tool "${TOOL_NAME}".`);
      expect(system).not.toContain('## Available Tables');
      expect(system).not.toContain('## Canvas State');
      expect(system).not.toContain('## Existing Nodes On Current Page');
      expect(
        system.endsWith('- Never say nodes were created if nodes is empty.'),
      ).toBe(true);
    });
  });

  describe('response mapping', () => {
    it('returns the plan, the trimmed summary as reply and the usage', async () => {
      const plan = {
        summary: '  Created a bar chart.  ',
        nodes: [{ id: 'chart_final', type: 'chart', config: {} }],
        edges: [{ from: 'node_a', to: 'chart_final' }],
      };
      mockCreate.mockResolvedValue(
        anthropicResponse([text('Thinking out loud'), toolUse(plan)], {
          input_tokens: 123,
          output_tokens: 45,
        }),
      );

      const result = await service.chat(FULL_DTO);

      expect(result).toEqual({
        reply: 'Created a bar chart.',
        plan,
        usage: { input_tokens: 123, output_tokens: 45 },
      });
      expect(Object.keys(result).sort()).toEqual(['plan', 'reply', 'usage']);
      expect(Object.keys(result.usage).sort()).toEqual([
        'input_tokens',
        'output_tokens',
      ]);
    });

    it('uses the input of the LAST tool_use block with the tool name', async () => {
      const first = { summary: 'first', nodes: [], edges: [] };
      const last = { summary: 'last', nodes: [], edges: [] };
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse(first), text('between'), toolUse(last)]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual(last);
      expect(result.reply).toBe('last');
    });

    it('ignores tool_use blocks with a different name', async () => {
      mockCreate.mockResolvedValue(
        anthropicResponse([
          toolUse({ summary: 'mine', nodes: [], edges: [] }),
          toolUse({ summary: 'other' }, 'other_tool'),
        ]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual({ summary: 'mine', nodes: [], edges: [] });
      expect(result.reply).toBe('mine');
    });

    it('a different tool alone gives a null plan', async () => {
      mockCreate.mockResolvedValue(
        anthropicResponse([
          text('Only text'),
          toolUse({ summary: 'other' }, 'other_tool'),
        ]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toBeNull();
      expect(result.reply).toBe('Only text');
    });

    it('falls back to the first non-empty text block when the summary is blank', async () => {
      const plan = { summary: '   ', nodes: [], edges: [] };
      mockCreate.mockResolvedValue(
        anthropicResponse([
          text(''),
          text('First real text'),
          text('Second text'),
          toolUse(plan),
        ]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual(plan);
      expect(result.reply).toBe('First real text');
    });

    it('falls back to the text when the summary is not a string', async () => {
      const plan = { summary: 42, nodes: [], edges: [] };
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse(plan), text('Text reply')]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual(plan);
      expect(result.reply).toBe('Text reply');
    });

    it('falls back to the text when the plan has no summary', async () => {
      const plan = { nodes: [], edges: [] };
      mockCreate.mockResolvedValue(
        anthropicResponse([toolUse(plan), text('Text reply')]),
      );

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual(plan);
      expect(result.reply).toBe('Text reply');
    });

    it('text only gives a null plan and the text as reply', async () => {
      mockCreate.mockResolvedValue(anthropicResponse([text('Just text')]));

      const result = await service.chat(SIMPLE_DTO);

      expect(result).toEqual({
        reply: 'Just text',
        plan: null,
        usage: { input_tokens: 11, output_tokens: 7 },
      });
    });

    it('no tool and no text gives the fallback reply', async () => {
      mockCreate.mockResolvedValue(anthropicResponse([text('')]));

      const result = await service.chat(SIMPLE_DTO);

      expect(result).toEqual({
        reply: FALLBACK_REPLY,
        plan: null,
        usage: { input_tokens: 11, output_tokens: 7 },
      });
    });

    it('a blank summary and no text gives the fallback reply', async () => {
      const plan = { summary: '', nodes: [], edges: [] };
      mockCreate.mockResolvedValue(anthropicResponse([toolUse(plan)]));

      const result = await service.chat(SIMPLE_DTO);

      expect(result.plan).toEqual(plan);
      expect(result.reply).toBe(FALLBACK_REPLY);
    });
  });

  describe('errors', () => {
    it('missing ANTHROPIC_API_KEY throws InternalServerErrorException without calling the API', async () => {
      delete process.env.ANTHROPIC_API_KEY;

      const promise = service.chat(SIMPLE_DTO);

      await expect(promise).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await expect(promise).rejects.toThrow(
        'ANTHROPIC_API_KEY environment variable is not set',
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('an empty ANTHROPIC_API_KEY counts as missing', async () => {
      process.env.ANTHROPIC_API_KEY = '';

      await expect(service.chat(SIMPLE_DTO)).rejects.toThrow(
        new InternalServerErrorException(
          'ANTHROPIC_API_KEY environment variable is not set',
        ),
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('an Error rejection becomes InternalServerErrorException with its message', async () => {
      mockCreate.mockRejectedValue(new Error('boom'));

      const promise = service.chat(SIMPLE_DTO);

      await expect(promise).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await expect(promise).rejects.toThrow('boom');
      await promise.catch((err: InternalServerErrorException) => {
        expect(err.message).toBe('boom');
        expect(err.getStatus()).toBe(500);
      });
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('a non-Error rejection becomes InternalServerErrorException("Unknown error")', async () => {
      mockCreate.mockRejectedValue('a plain string');

      const promise = service.chat(SIMPLE_DTO);

      await expect(promise).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await promise.catch((err: InternalServerErrorException) => {
        expect(err.message).toBe('Unknown error');
        expect(err.getStatus()).toBe(500);
      });
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });
  });
});
