// AiService when AiSettingsService is present: the chat uses the saved
// configuration, typed addresses go through the pinned fetch the settings
// hand over, and errors carry a stable code (every fetch is faked).
import { InternalServerErrorException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiChatDto } from './dto/ai-chat.dto';
import type { LlmConfig } from './llm/llm.types';
import { JwtAuthGuard } from '../../shared/auth/jwt-auth.guard';
import {
  ActiveLlmSettings,
  AiSettingsService,
} from './settings/ai-settings.service';
import { AddressError } from './settings/safe-base-url';
import { SecretUnreadableError } from './settings/secret-box';

const KEY = 'sk-saved-compatible-key-123';

const SAVED: LlmConfig = {
  provider: 'compatible',
  model: 'llama3.2:latest',
  maxOutputTokens: 4096,
  toolChoice: 'forced',
  apiKey: KEY,
  baseUrl: 'http://127.0.0.1:11434/v1',
};

const DTO: AiChatDto = {
  messages: [{ role: 'user', content: 'Hola' }],
};

const PLAN = { summary: 'Listo', nodes: [], edges: [] };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function compatibleAnswer(): Response {
  return jsonResponse({
    id: 'chatcmpl-1',
    choices: [
      {
        index: 0,
        message: {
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
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
}

const EXPECTED_RESULT = {
  reply: 'Listo',
  plan: PLAN,
  usage: { input_tokens: 10, output_tokens: 5 },
};

describe('AiService with saved settings', () => {
  let controller: AiController;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;
  const settings = {
    resolveActive: jest.fn<Promise<ActiveLlmSettings>, []>(),
  };
  /** Stands in for the pinned fetch the settings return for typed addresses. */
  const pinned = jest.fn<
    Promise<Response>,
    [RequestInfo | URL, RequestInit?]
  >();

  beforeEach(async () => {
    settings.resolveActive.mockReset();
    pinned.mockReset();
    pinned.mockRejectedValue(new Error('unexpected pinned fetch'));
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected fetch'));

    const moduleRef = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        AiService,
        { provide: AiSettingsService, useValue: settings },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = moduleRef.get(AiController);
  });

  afterEach(() => fetchSpy.mockRestore());

  async function chatError(): Promise<InternalServerErrorException> {
    const err = await controller.chat(DTO).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalServerErrorException);
    const exception = err as InternalServerErrorException;
    expect(exception.getStatus()).toBe(500);
    return exception;
  }

  it('a saved typed address goes through the pinned fetch, not the global one', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockResolvedValueOnce(compatibleAnswer());

    const result = await controller.chat(DTO);

    expect(result).toEqual(EXPECTED_RESULT);
    expect(settings.resolveActive).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pinned).toHaveBeenCalledTimes(1);
    expect(pinned.mock.calls[0][0]).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    );
    const headers = (pinned.mock.calls[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it('a 302 from the pinned fetch becomes an error and is not followed', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockResolvedValue(
      new Response('moved', {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest' },
      }),
    );

    const err = await chatError();
    expect(err.message).toMatch(/302/);
    // A forced tool choice is not retried for 302: one request, no redirect.
    expect(pinned).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a fixed provider still uses the global fetch', async () => {
    settings.resolveActive.mockResolvedValue({
      config: {
        provider: 'openai',
        model: 'gpt-x',
        maxOutputTokens: 8000,
        toolChoice: 'forced',
        apiKey: KEY,
        baseUrl: 'https://api.openai.com/v1',
      },
    });
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: 'completed',
        output: [
          {
            type: 'function_call',
            name: 'create_canvas_graph',
            arguments: JSON.stringify(PLAN),
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );

    const result = await controller.chat(DTO);

    expect(result).toEqual(EXPECTED_RESULT);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://api.openai.com/v1/responses',
    );
    expect(pinned).not.toHaveBeenCalled();
  });

  it('an HTTP 401 carries code ai_invalid_key and no key', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockResolvedValueOnce(
      jsonResponse({ error: { message: `Invalid API key: ${KEY}` } }, 401),
    );

    const err = await chatError();
    const body = err.getResponse() as Record<string, unknown>;
    expect(body).toMatchObject({
      statusCode: 500,
      error: 'Internal Server Error',
      code: 'ai_invalid_key',
    });
    expect(body.message).toMatch(/401/);
    expect(err.message).toBe(body.message);
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it('a typed address never reflects its answer body to the browser', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockResolvedValueOnce(
      jsonResponse({ error: { message: 'internal-secret-page /admin' } }, 404),
    );

    const err = await chatError();
    expect(err.getResponse()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'AI provider API error 404',
      code: 'ai_model_not_found',
    });
  });

  it('a typed address never reflects the network reason (address and port)', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockRejectedValueOnce(
      new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 10.8.0.5:8080'),
      }),
    );

    const err = await chatError();
    expect(err.getResponse()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Could not reach the AI provider API',
      code: 'ai_unreachable',
    });
  });

  it('an address the pinned fetch refuses carries code ai_blocked_address', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockRejectedValueOnce(new AddressError('blocked_address'));

    const err = await chatError();
    expect(err.getResponse()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'The server address points to a network that is not allowed',
      code: 'ai_blocked_address',
    });
  });

  it('an unreadable saved key carries code ai_key_unreadable', async () => {
    settings.resolveActive.mockRejectedValue(new SecretUnreadableError());

    const err = await chatError();
    expect(err.getResponse()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'The saved API key could not be decrypted',
      code: 'ai_key_unreadable',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('an unknown error keeps the plain response without a code', async () => {
    settings.resolveActive.mockRejectedValue(new Error('Something odd'));

    const err = await chatError();
    expect(err.message).toBe('Something odd');
    const body = err.getResponse() as Record<string, unknown>;
    expect(body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Something odd',
    });
    expect('code' in body).toBe(false);
  });

  it('saved settings that cannot be read fail the chat without a code', async () => {
    settings.resolveActive.mockRejectedValue(
      new Error('The assistant settings could not be read'),
    );

    const err = await chatError();
    const body = err.getResponse() as Record<string, unknown>;
    expect(body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'The assistant settings could not be read',
    });
    expect('code' in body).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pinned).not.toHaveBeenCalled();
  });
});

describe('AiService without AiSettingsService (environment path)', () => {
  const NAMES = ['AI_MODEL', 'AI_BASE_URL', 'AI_API_KEY'];
  const saved: Record<string, string | undefined> = {};
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    for (const name of NAMES) saved[name] = process.env[name];
    process.env.AI_MODEL = 'compatible:llama-env';
    process.env.AI_BASE_URL = 'http://127.0.0.1:9999/v1';
    process.env.AI_API_KEY = KEY;
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    for (const name of NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('uses the global fetch exactly as before', async () => {
    fetchSpy.mockResolvedValueOnce(compatibleAnswer());

    const result = await new AiService().chat(DTO);

    expect(result).toEqual(EXPECTED_RESULT);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'http://127.0.0.1:9999/v1/chat/completions',
    );
  });
});
