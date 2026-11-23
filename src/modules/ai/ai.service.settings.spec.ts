// AiService when AiSettingsService is present: the chat uses the settings of
// the signed-in account, typed addresses go through the pinned fetch the
// settings hand over, and errors carry a stable code (every fetch is faked).
import { InternalServerErrorException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Model } from 'mongoose';
import type { ConfigService } from '../../shared/config/config.service';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiChatDto } from './dto/ai-chat.dto';
import type { LlmConfig } from './llm/llm.types';
import { JwtAuthGuard } from '../../shared/auth/jwt-auth.guard';
import type { AiRequestUser } from './settings/ai-owner';
import type { AiSettings } from './settings/ai-settings.schema';
import {
  ActiveLlmSettings,
  AiSettingsService,
} from './settings/ai-settings.service';
import { AddressError } from './settings/safe-base-url';
import { SecretUnreadableError } from './settings/secret-box';

const KEY = 'sk-saved-compatible-key-123';
const NOT_CONFIGURED = 'No assistant model is configured for this account';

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
    resolveActive: jest.fn<
      Promise<ActiveLlmSettings>,
      [AiRequestUser | undefined]
    >(),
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

  it('the account given to chat() reaches resolveActive', async () => {
    settings.resolveActive.mockResolvedValue({
      config: SAVED,
      fetchImpl: pinned as unknown as typeof fetch,
    });
    pinned.mockImplementation(() => Promise.resolve(compatibleAnswer()));
    const user: AiRequestUser = {
      username: 'ana',
      source: 'ibero',
      role: 'USER',
    };

    await expect(controller.chat(DTO, { user })).resolves.toEqual(
      EXPECTED_RESULT,
    );
    expect(settings.resolveActive).toHaveBeenCalledTimes(1);
    expect(settings.resolveActive.mock.calls[0][0]).toBe(user);

    const service = new AiService(settings as unknown as AiSettingsService);
    await expect(service.chat(DTO, user)).resolves.toEqual(EXPECTED_RESULT);
    expect(settings.resolveActive.mock.calls[1][0]).toBe(user);

    // Without a session user (the guard always sets one in the app).
    await controller.chat(DTO);
    expect(settings.resolveActive.mock.calls[2]).toEqual([undefined]);
  });

  it('an account without its own model gets ai_not_configured and nothing is sent', async () => {
    settings.resolveActive.mockRejectedValue(new Error(NOT_CONFIGURED));

    const err = await chatError();
    expect(err.getResponse()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: NOT_CONFIGURED,
      code: 'ai_not_configured',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pinned).not.toHaveBeenCalled();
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

describe('AiService with per-account settings (real AiSettingsService)', () => {
  const NAMES = [
    'AI_USE_SERVER_KEY',
    'AI_SETTINGS_ALLOW_PRIVATE_HOSTS',
    'AI_SETTINGS_SECRET',
    'AI_MODEL',
    'AI_BASE_URL',
    'AI_API_KEY',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'AI_MAX_OUTPUT_TOKENS',
    'AI_TOOL_CHOICE',
    'AI_REASONING_EFFORT',
  ];
  const ENV_KEY = 'sk-server-env-key-456';
  const ANA: AiRequestUser = { username: 'ana', role: 'USER' };
  const ANA_IBERO: AiRequestUser = {
    username: 'ana',
    source: 'ibero',
    role: 'USER',
  };
  const BETO: AiRequestUser = { username: 'beto', role: 'ADMIN' };
  const VISITOR: AiRequestUser = {
    username: 'v-7@public.ibero-data',
    source: 'ibero',
    role: 'USER',
  };
  const saved: Record<string, string | undefined> = {};
  /** Stands in for the pinned fetch the real settings create. */
  const pinned = jest.fn<
    Promise<Response>,
    [RequestInfo | URL, RequestInit?]
  >();
  let controller: AiController;
  let settingsService: AiSettingsService;
  /** The stored documents, by scope. */
  let store: Map<string, Record<string, unknown>>;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  function setVariable(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  /** The three Model calls the service makes, over documents keyed by scope. */
  function memoryModel(store: Map<string, Record<string, unknown>>) {
    const scopeOf = (filter: { scope?: unknown }): string => {
      if (typeof filter.scope !== 'string') throw new Error('unscoped query');
      return filter.scope;
    };
    return {
      findOne: (filter: { scope?: unknown }) => ({
        lean: () => ({
          exec: () => Promise.resolve(store.get(scopeOf(filter)) ?? null),
        }),
      }),
      findOneAndUpdate: (
        filter: { scope?: unknown },
        update: { $set: Record<string, unknown> },
      ) => ({
        lean: () => ({
          exec: () => {
            const scope = scopeOf(filter);
            const doc = { ...store.get(scope), ...update.$set };
            store.set(scope, doc);
            return Promise.resolve(doc);
          },
        }),
      }),
      deleteMany: (filter: { scope?: unknown }) => ({
        exec: () =>
          Promise.resolve({
            deletedCount: store.delete(scopeOf(filter)) ? 1 : 0,
          }),
      }),
    };
  }

  class SettingsWithFakePinnedFetch extends AiSettingsService {
    protected createPinnedFetch(): typeof fetch {
      return pinned as unknown as typeof fetch;
    }
  }

  beforeEach(async () => {
    for (const name of NAMES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'true';
    // The server's own model: configured, but lent only with AI_USE_SERVER_KEY.
    process.env.AI_MODEL = 'compatible:llama-env';
    process.env.AI_BASE_URL = 'http://127.0.0.1:9999/v1';
    process.env.AI_API_KEY = ENV_KEY;
    pinned.mockReset();
    pinned.mockRejectedValue(new Error('unexpected pinned fetch'));
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected fetch'));
    store = new Map();
    settingsService = new SettingsWithFakePinnedFetch(
      memoryModel(store) as unknown as Model<AiSettings>,
      {
        getJwtConfig: () => ({ secret: 'test-secret' }),
      } as unknown as ConfigService,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        AiService,
        { provide: AiSettingsService, useValue: settingsService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = moduleRef.get(AiController);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    for (const name of NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  async function chatErrorFor(
    user: AiRequestUser,
  ): Promise<Record<string, unknown>> {
    const err = await controller.chat(DTO, { user }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalServerErrorException);
    const exception = err as InternalServerErrorException;
    expect(exception.getStatus()).toBe(500);
    return exception.getResponse() as Record<string, unknown>;
  }

  it('without own settings and without AI_USE_SERVER_KEY: 500 ai_not_configured, no request at all', async () => {
    const body = await chatErrorFor(ANA);
    expect(body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: NOT_CONFIGURED,
      code: 'ai_not_configured',
    });
    expect(JSON.stringify(body)).not.toContain(ENV_KEY);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pinned).not.toHaveBeenCalled();
  });

  it('with AI_USE_SERVER_KEY=true an account without settings uses the server model', async () => {
    process.env.AI_USE_SERVER_KEY = 'true';
    fetchSpy.mockResolvedValueOnce(compatibleAnswer());

    await expect(controller.chat(DTO, { user: ANA })).resolves.toEqual(
      EXPECTED_RESULT,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'http://127.0.0.1:9999/v1/chat/completions',
    );
    const headers = (fetchSpy.mock.calls[0][1] as RequestInit)
      .headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${ENV_KEY}`);
    expect(pinned).not.toHaveBeenCalled();
  });

  it("each account's chat uses its own key and no other account gets it", async () => {
    // A public address: with AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true (set before
    // each test), loopback and private ones are for administrators.
    await settingsService.save(
      {
        provider: 'compatible',
        model: 'llama3.2:latest',
        baseUrl: 'http://203.0.113.9:11434/v1',
        apiKey: KEY,
      },
      ANA,
    );
    pinned.mockResolvedValueOnce(compatibleAnswer());

    await expect(controller.chat(DTO, { user: ANA })).resolves.toEqual(
      EXPECTED_RESULT,
    );
    expect(pinned).toHaveBeenCalledTimes(1);
    expect(pinned.mock.calls[0][0]).toBe(
      'http://203.0.113.9:11434/v1/chat/completions',
    );
    const headers = (pinned.mock.calls[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);

    for (const other of [BETO, ANA_IBERO]) {
      const body = await chatErrorFor(other);
      expect(body).toMatchObject({ code: 'ai_not_configured' });
      expect(JSON.stringify(body)).not.toContain(KEY);
    }
    expect(pinned).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('with AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true, an account that is not an administrator never chats through a loopback address', async () => {
    // Saved while the account was an administrator.
    await settingsService.save(
      {
        provider: 'ollama',
        model: 'llama3.2:latest',
        baseUrl: 'http://127.0.0.1:11434/v1',
      },
      { ...ANA, role: 'ADMIN' },
    );

    const body = await chatErrorFor(ANA);
    expect(body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'The server address points to a network that is not allowed',
      code: 'ai_blocked_address',
    });
    expect(pinned).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a saved loopback address answers the chat only for the accounts AI_SETTINGS_ALLOW_PRIVATE_HOSTS allows, whatever NODE_ENV says', async () => {
    const BASE_URL = 'http://127.0.0.1:11434/v1';
    const accounts: Array<[string, AiRequestUser, string]> = [
      ['USER', ANA, 'user:local:ana'],
      ['ADMIN', BETO, 'user:local:beto'],
      ['visitor', VISITOR, 'user:ibero:v-7@public.ibero-data'],
      ['Ibero', ANA_IBERO, 'user:ibero:ana'],
    ];
    // all: every account that can store settings; true: ADMIN only;
    // unset or anything else: nobody.
    const modes: Array<[string | undefined, string[]]> = [
      ['all', ['USER', 'ADMIN', 'Ibero']],
      ['true', ['ADMIN']],
      [undefined, []],
      ['false', []],
    ];
    const nodeEnv = process.env.NODE_ENV;
    try {
      for (const [mode, allowedKinds] of modes) {
        for (const env of ['development', 'test', 'production', undefined]) {
          for (const [kind, user, scope] of accounts) {
            setVariable('AI_SETTINGS_ALLOW_PRIVATE_HOSTS', mode);
            setVariable('NODE_ENV', env);
            // Saved earlier, under another value or role (a visitor cannot save).
            store.clear();
            store.set(scope, {
              scope,
              provider: 'ollama',
              model: 'llama3.2:latest',
              baseUrl: BASE_URL,
              apiKeySealed: null,
            });
            pinned.mockReset();
            pinned.mockImplementation(() =>
              Promise.resolve(compatibleAnswer()),
            );

            const outcome = await controller.chat(DTO, { user }).then(
              (result) => {
                expect(result).toEqual(EXPECTED_RESULT);
                return 'answered';
              },
              (err: unknown) => {
                expect(err).toBeInstanceOf(InternalServerErrorException);
                const exception = err as InternalServerErrorException;
                const body = exception.getResponse() as { code?: unknown };
                return `${exception.getStatus()} ${String(body.code)}`;
              },
            );
            const allowed = allowedKinds.includes(kind);
            const label = { mode, nodeEnv: env, account: kind };
            expect({ ...label, outcome }).toEqual({
              ...label,
              outcome: allowed ? 'answered' : '500 ai_blocked_address',
            });
            expect(pinned.mock.calls.map((call) => call[0])).toEqual(
              allowed ? [`${BASE_URL}/chat/completions`] : [],
            );
          }
        }
      }
    } finally {
      setVariable('NODE_ENV', nodeEnv);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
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
