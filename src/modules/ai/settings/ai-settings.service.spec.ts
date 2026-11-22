// AiSettingsService with an in-memory Model and a faked fetch (no Mongo, no
// network: every address is a literal IP or a *.localhost name).
import { BadRequestException, Logger } from '@nestjs/common';
import type { Model } from 'mongoose';
import type { ConfigService } from '../../../shared/config/config.service';
import { resolveLlmConfig } from '../llm/llm-config';
import { AiSettings, AI_SETTINGS_SCOPE } from './ai-settings.schema';
import { AiSettingsService, AiSettingsView } from './ai-settings.service';
import * as listModelsModule from './list-models';
import { createPinnedFetch, PinnedRequestImpl } from './pinned-fetch';
import { AddressError } from './safe-base-url';
import { SecretUnreadableError } from './secret-box';

type Doc = Record<string, unknown>;

/** Implements exactly the Model calls the service may use. */
class FakeModel {
  doc: Doc | null = null;

  private matches(filter: Doc): boolean {
    return (
      this.doc !== null &&
      Object.entries(filter).every(([k, v]) => this.doc?.[k] === v)
    );
  }

  findOne(filter: Doc) {
    return {
      lean: () => ({
        exec: () =>
          Promise.resolve(this.matches(filter) ? { ...this.doc } : null),
      }),
    };
  }

  findOneAndUpdate(
    filter: Doc,
    update: { $set: Doc },
    options: { upsert: boolean; returnDocument: string },
  ) {
    expect(Object.keys(update)).toEqual(['$set']);
    expect(options).toEqual({ upsert: true, returnDocument: 'after' });
    return {
      lean: () => ({
        exec: () => {
          const now = new Date('2026-11-22T10:00:00.000Z');
          if (this.matches(filter)) {
            this.doc = { ...this.doc, ...update.$set, updatedAt: now };
          } else {
            this.doc = {
              ...filter,
              ...update.$set,
              createdAt: now,
              updatedAt: now,
            };
          }
          return Promise.resolve({ ...this.doc });
        },
      }),
    };
  }

  deleteMany(filter: Doc) {
    return {
      exec: () => {
        const deletedCount = this.matches(filter) ? 1 : 0;
        if (deletedCount) this.doc = null;
        return Promise.resolve({ deletedCount });
      },
    };
  }
}

const VARIABLES = [
  'AI_SETTINGS_SECRET',
  'AI_SETTINGS_ALLOW_PRIVATE_HOSTS',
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

const KEY = 'sk-settings-test-0123456789';
const OTHER_KEY = 'sk-other-test-abcdefghijk';
const ENV_KEY = 'sk-env-anthropic-key-999';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function badRequestCode(err: unknown): string | undefined {
  expect(err).toBeInstanceOf(BadRequestException);
  const body = (err as BadRequestException).getResponse() as Record<
    string,
    unknown
  >;
  expect(body.statusCode).toBe(400);
  expect(body.error).toBe('Bad Request');
  expect(typeof body.message).toBe('string');
  return body.code as string | undefined;
}

function expectNoSecrets(value: unknown, fake: FakeModel, ...keys: string[]) {
  const text = JSON.stringify(value);
  for (const key of keys) expect(text).not.toContain(key);
  expect(text).not.toContain('apiKeySealed');
  const sealed = fake.doc?.apiKeySealed;
  if (typeof sealed === 'string') expect(text).not.toContain(sealed);
}

/**
 * The pinned fetch is replaced through its factory: by default it records the
 * call and delegates to the (faked) global fetch, so the assertions on
 * `fetchSpy` stay valid; `pinnedFactory` lets a test install another one.
 */
class TestableService extends AiSettingsService {
  pinnedFactory = jest.fn((allowPrivate: boolean): typeof fetch =>
    jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void allowPrivate;
      return globalThis.fetch(input, init);
    }),
  );

  protected createPinnedFetch(allowPrivate: boolean): typeof fetch {
    return this.pinnedFactory(allowPrivate);
  }
}

describe('AiSettingsService', () => {
  const saved: Record<string, string | undefined> = {};
  let fake: FakeModel;
  let service: TestableService;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    for (const key of VARIABLES) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'true';
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected fetch'));
    fake = new FakeModel();
    const config = { getJwtConfig: () => ({ secret: 'test-secret' }) };
    service = new TestableService(
      fake as unknown as Model<AiSettings>,
      config as unknown as ConfigService,
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    jest.restoreAllMocks();
    for (const key of VARIABLES) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  describe('getView', () => {
    it('source none when nothing is saved and the environment is not configured', async () => {
      const view = await service.getView(true);
      expect(view).toEqual({
        canEdit: true,
        source: 'none',
        active: null,
        privateHostsAllowed: true,
        saved: null,
      });
    });

    it('source env when the environment variables configure the assistant', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'false';
      const view = await service.getView(true);
      expect(view).toEqual({
        canEdit: true,
        source: 'env',
        active: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        privateHostsAllowed: false,
        saved: null,
      });
      expect(JSON.stringify(view)).not.toContain(ENV_KEY);
    });

    it('source saved, with details only for an administrator', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(
        {
          provider: 'compatible',
          model: 'llama3.2:latest',
          baseUrl: 'http://127.0.0.1:1234/v1/',
          apiKey: KEY,
          maxOutputTokens: 3000,
        },
        'admin1',
      );

      const admin = await service.getView(true);
      expect(admin).toEqual({
        canEdit: true,
        source: 'saved',
        active: { provider: 'compatible', model: 'llama3.2:latest' },
        privateHostsAllowed: true,
        saved: {
          provider: 'compatible',
          model: 'llama3.2:latest',
          baseUrl: 'http://127.0.0.1:1234/v1',
          hasKey: true,
          keyHint: KEY.slice(-4),
          keyReadable: true,
          maxOutputTokens: 3000,
          reasoningEffort: null,
          updatedAt: '2026-11-22T10:00:00.000Z',
          updatedBy: 'admin1',
        },
      });

      const user = await service.getView(false);
      expect(user).toEqual({
        canEdit: false,
        source: 'saved',
        active: { provider: 'compatible', model: 'llama3.2:latest' },
        privateHostsAllowed: true,
        saved: null,
      });

      for (const view of [admin, user])
        expectNoSecrets(view, fake, KEY, ENV_KEY);
    });

    it('keyReadable is false after AI_SETTINGS_SECRET changes', async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        'a',
      );
      process.env.AI_SETTINGS_SECRET = 'a-new-secret';
      const view = await service.getView(true);
      expect(view.saved?.hasKey).toBe(true);
      expect(view.saved?.keyReadable).toBe(false);
    });

    it('keyReadable is true when there is no key', async () => {
      await service.save(
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: 'http://localhost:11434/v1',
        },
        'a',
      );
      const view = await service.getView(true);
      expect(view.saved?.hasKey).toBe(false);
      expect(view.saved?.keyReadable).toBe(true);
    });
  });

  describe('save', () => {
    it('anthropic: fixed address, sealed key, hint, no reasoning effort', async () => {
      const view = await service.save(
        {
          provider: 'anthropic',
          model: '  claude-sonnet-4-6  ',
          apiKey: `  ${KEY}  `,
          baseUrl: 'http://203.0.113.9/v1',
          reasoningEffort: 'high',
        },
        'admin1',
      );
      expect(fake.doc).toMatchObject({
        scope: AI_SETTINGS_SCOPE,
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        baseUrl: null,
        apiKeyHint: KEY.slice(-4),
        maxOutputTokens: null,
        reasoningEffort: null,
        updatedBy: 'admin1',
      });
      expect(fake.doc?.apiKeySealed).toMatch(/^v1\./);
      expect(JSON.stringify(fake.doc)).not.toContain(KEY);
      expectNoSecrets(view, fake, KEY);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('openai stores the reasoning effort', async () => {
      await service.save(
        {
          provider: 'openai',
          model: 'gpt-x',
          apiKey: KEY,
          reasoningEffort: 'low',
        },
        'a',
      );
      expect(fake.doc).toMatchObject({ reasoningEffort: 'low', baseUrl: null });
    });

    it('gemini ignores a baseUrl sent by the client', async () => {
      await service.save(
        {
          provider: 'gemini',
          model: 'models/gemini-x',
          apiKey: KEY,
          baseUrl: 'http://203.0.113.9',
        },
        'a',
      );
      expect(fake.doc).toMatchObject({ provider: 'gemini', baseUrl: null });
    });

    it('ollama: normalized address, no key, no hint', async () => {
      await service.save(
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: ' http://localhost:11434/v1/// ',
        },
        'a',
      );
      expect(fake.doc).toMatchObject({
        provider: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        apiKeySealed: null,
        apiKeyHint: null,
      });
    });

    it('a key shorter than 12 characters is sealed but has no hint', async () => {
      await service.save(
        {
          provider: 'compatible',
          model: 'm',
          baseUrl: 'https://203.0.113.9/v1',
          apiKey: 'short-key',
        },
        'a',
      );
      expect(fake.doc?.apiKeySealed).toMatch(/^v1\./);
      expect(fake.doc?.apiKeyHint).toBeNull();
      expect(JSON.stringify(fake.doc)).not.toContain('short-key');
    });

    it('a duplicate key on a concurrent first save runs the update once more', async () => {
      const original = fake.findOneAndUpdate.bind(fake);
      const spy = jest
        .spyOn(fake, 'findOneAndUpdate')
        .mockImplementationOnce((filter, update, options) => {
          // The other request's insert won the race.
          original(filter, update, options);
          return {
            lean: () => ({
              exec: () =>
                Promise.reject(
                  Object.assign(new Error('E11000 duplicate key'), {
                    code: 11000,
                  }),
                ),
            }),
          };
        });

      const view = await service.save(
        { provider: 'gemini', model: 'gemini-x', apiKey: KEY },
        'admin1',
      );

      expect(spy).toHaveBeenCalledTimes(2);
      expect(fake.doc).toMatchObject({ provider: 'gemini', model: 'gemini-x' });
      expectNoSecrets(view, fake, KEY);
    });

    it('any other save error is not retried', async () => {
      const spy = jest
        .spyOn(fake, 'findOneAndUpdate')
        .mockImplementation(() => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('write failed')),
          }),
        }));

      await expect(
        service.save(
          { provider: 'gemini', model: 'gemini-x', apiKey: KEY },
          'a',
        ),
      ).rejects.toThrow('write failed');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('a second save overwrites every field (no stale key)', async () => {
      await service.save(
        {
          provider: 'openai',
          model: 'gpt-x',
          apiKey: KEY,
          reasoningEffort: 'low',
        },
        'a',
      );
      await service.save(
        {
          provider: 'lmstudio',
          model: 'qwen',
          baseUrl: 'http://127.0.0.1:1234/v1',
        },
        'b',
      );
      expect(fake.doc).toMatchObject({
        provider: 'lmstudio',
        apiKeySealed: null,
        apiKeyHint: null,
        reasoningEffort: null,
        updatedBy: 'b',
      });
    });

    it.each([[''], ['   '], ['bad\nmodel'], ['tab\tmodel'], ['del\u007f']])(
      'model %p -> model_required',
      async (model) => {
        const err = await service
          .save({ provider: 'openai', model, apiKey: KEY }, 'a')
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('model_required');
        expect(fake.doc).toBeNull();
      },
    );

    it.each(['anthropic', 'openai', 'gemini'] as const)(
      '%s without a key -> key_required',
      async (provider) => {
        const err = await service
          .save({ provider, model: 'm' }, 'a')
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('key_required');
      },
    );

    it.each([
      [undefined, 'invalid_address'],
      ['   ', 'invalid_address'],
      ['ftp://x', 'invalid_address'],
      ['http://user:pass@203.0.113.9/v1', 'invalid_address'],
      ['http://169.254.169.254/latest', 'blocked_address'],
      ['http://0.0.0.0:11434/v1', 'blocked_address'],
      ['http://metadata.google.internal/', 'blocked_address'],
    ])('baseUrl %p -> %s', async (baseUrl, code) => {
      const err = await service
        .save({ provider: 'compatible', model: 'm', baseUrl }, 'a')
        .catch((e: unknown) => e);
      expect(badRequestCode(err)).toBe(code);
      expect(
        JSON.stringify((err as BadRequestException).getResponse()),
      ).not.toContain('user:pass');
    });

    it('private addresses are refused when AI_SETTINGS_ALLOW_PRIVATE_HOSTS=false', async () => {
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'false';
      const err = await service
        .save(
          {
            provider: 'ollama',
            model: 'm',
            baseUrl: 'http://localhost:11434/v1',
          },
          'a',
        )
        .catch((e: unknown) => e);
      expect(badRequestCode(err)).toBe('blocked_address');
    });

    describe('useSavedKey', () => {
      it('re-seals the saved key for the same fixed provider', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          'a',
        );
        const firstSeal = fake.doc?.apiKeySealed;
        await service.save(
          { provider: 'openai', model: 'gpt-y', useSavedKey: true },
          'b',
        );
        expect(fake.doc?.apiKeySealed).toMatch(/^v1\./);
        expect(fake.doc?.apiKeySealed).not.toBe(firstSeal);
        expect(fake.doc?.apiKeyHint).toBe(KEY.slice(-4));
        const config = await service.resolveActiveLlmConfig();
        expect(config.apiKey).toBe(KEY);
        expect(config.model).toBe('gpt-y');
      });

      it('is allowed for the same editable address (after normalization)', async () => {
        await service.save(
          {
            provider: 'compatible',
            model: 'm',
            baseUrl: 'https://203.0.113.9/v1',
            apiKey: KEY,
          },
          'a',
        );
        await service.save(
          {
            provider: 'compatible',
            model: 'n',
            baseUrl: 'https://203.0.113.9/v1/',
            useSavedKey: true,
          },
          'a',
        );
        expect((await service.resolveActiveLlmConfig()).apiKey).toBe(KEY);
      });

      it.each([
        ['another provider', { provider: 'anthropic' as const }],
        [
          'another fixed provider with the same connector family',
          { provider: 'gemini' as const },
        ],
      ])('is refused for %s', async (_label, change) => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          'a',
        );
        const err = await service
          .save({ ...change, model: 'm', useSavedKey: true }, 'a')
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
        expect(fake.doc?.provider).toBe('openai');
      });

      it('is refused for another address of the same provider', async () => {
        await service.save(
          {
            provider: 'compatible',
            model: 'm',
            baseUrl: 'https://203.0.113.9/v1',
            apiKey: KEY,
          },
          'a',
        );
        const err = await service
          .save(
            {
              provider: 'compatible',
              model: 'm',
              baseUrl: 'https://203.0.113.10/v1',
              useSavedKey: true,
            },
            'a',
          )
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
        expect(fake.doc?.baseUrl).toBe('https://203.0.113.9/v1');
      });

      it('is refused when nothing is saved or the saved settings have no key', async () => {
        let err = await service
          .save({ provider: 'openai', model: 'm', useSavedKey: true }, 'a')
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');

        await service.save(
          {
            provider: 'ollama',
            model: 'm',
            baseUrl: 'http://localhost:11434/v1',
          },
          'a',
        );
        err = await service
          .save(
            {
              provider: 'ollama',
              model: 'm',
              baseUrl: 'http://localhost:11434/v1',
              useSavedKey: true,
            },
            'a',
          )
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
      });

      it('key_unreadable when the secret changed', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          'a',
        );
        process.env.AI_SETTINGS_SECRET = 'rotated';
        const err = await service
          .save({ provider: 'openai', model: 'gpt-x', useSavedKey: true }, 'a')
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('key_unreadable');
      });

      it('a typed key wins over useSavedKey', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          'a',
        );
        await service.save(
          {
            provider: 'openai',
            model: 'gpt-x',
            apiKey: OTHER_KEY,
            useSavedKey: true,
          },
          'a',
        );
        expect((await service.resolveActiveLlmConfig()).apiKey).toBe(OTHER_KEY);
      });
    });
  });

  describe('remove', () => {
    it('deletes the saved settings and falls back to the environment', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        'a',
      );
      const view = await service.remove();
      expect(fake.doc).toBeNull();
      expect(view.source).toBe('env');
      expect(view.saved).toBeNull();
      expect(view.active).toEqual({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      });
    });
  });

  describe('test', () => {
    it('openai: lists the models with the typed key at the fixed address', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({
          data: [
            { id: 'gpt-x', created: 2 },
            { id: 'gpt-y', created: 1 },
          ],
        }),
      );
      const result = await service.test({
        provider: 'openai',
        apiKey: KEY,
        baseUrl: 'http://203.0.113.9/v1',
      });
      expect(result).toEqual({
        ok: true,
        models: [
          { id: 'gpt-x', label: 'gpt-x' },
          { id: 'gpt-y', label: 'gpt-y' },
        ],
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toBe(
        'https://api.openai.com/v1/models',
      );
      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    });

    it('ollama without a key sends no Authorization header', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ data: [{ id: 'llama3' }] }),
      );
      const result = await service.test({
        provider: 'ollama',
        baseUrl: 'http://localhost:11434/v1/',
      });
      expect(result).toEqual({
        ok: true,
        models: [{ id: 'llama3', label: 'llama3' }],
      });
      expect(fetchSpy.mock.calls[0][0]).toBe(
        'http://localhost:11434/v1/models',
      );
      expect((fetchSpy.mock.calls[0][1] as RequestInit).headers).toEqual({});
    });

    it('useSavedKey sends the saved key only to the address it was saved for', async () => {
      await service.save(
        {
          provider: 'compatible',
          model: 'm',
          baseUrl: 'https://203.0.113.9/v1',
          apiKey: KEY,
        },
        'a',
      );
      fetchSpy.mockResolvedValueOnce(jsonResponse([{ id: 'm' }]));
      const ok = await service.test({
        provider: 'compatible',
        baseUrl: 'https://203.0.113.9/v1',
        useSavedKey: true,
      });
      expect(ok).toEqual({ ok: true, models: [{ id: 'm', label: 'm' }] });
      expect((fetchSpy.mock.calls[0][1] as RequestInit).headers).toEqual({
        Authorization: `Bearer ${KEY}`,
      });

      fetchSpy.mockClear();
      const other = await service.test({
        provider: 'compatible',
        baseUrl: 'https://203.0.113.66/v1',
        useSavedKey: true,
      });
      expect(other).toEqual({ ok: false, code: 'saved_key_mismatch' });
      const otherProvider = await service.test({
        provider: 'ollama',
        baseUrl: 'https://203.0.113.9/v1',
        useSavedKey: true,
      });
      expect(otherProvider).toEqual({ ok: false, code: 'saved_key_mismatch' });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('a provider error returns code, status and a redacted detail', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse(
          { error: { message: `Incorrect API key provided: ${KEY}` } },
          401,
        ),
      );
      const result = await service.test({ provider: 'openai', apiKey: KEY });
      expect(result).toMatchObject({
        ok: false,
        code: 'invalid_key',
        status: 401,
      });
      expect(JSON.stringify(result)).not.toContain(KEY);
    });

    it('an editable address never reflects the server body', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ error: 'secret page' }, 500),
      );
      const result = await service.test({
        provider: 'compatible',
        baseUrl: 'http://127.0.0.1:8080/v1',
      });
      expect(result).toEqual({
        ok: false,
        code: 'provider_error',
        status: 500,
      });
    });

    it('a network failure returns unreachable', async () => {
      fetchSpy.mockRejectedValueOnce(new TypeError(`fetch failed ${KEY}`));
      const result = await service.test({ provider: 'anthropic', apiKey: KEY });
      expect(result).toEqual({ ok: false, code: 'unreachable' });
    });

    it.each([
      [{ provider: 'compatible' as const }, 'invalid_address'],
      [
        { provider: 'compatible' as const, baseUrl: 'javascript:alert(1)' },
        'invalid_address',
      ],
      [
        {
          provider: 'compatible' as const,
          baseUrl: 'http://[::ffff:169.254.169.254]/',
        },
        'blocked_address',
      ],
      [{ provider: 'gemini' as const }, 'key_required'],
      [
        { provider: 'anthropic' as const, useSavedKey: true },
        'saved_key_mismatch',
      ],
    ])('%p -> %s without calling the provider', async (dto, code) => {
      const result = await service.test(dto);
      expect(result).toEqual({ ok: false, code });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('an unexpected error returns provider_error and logs without the key', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      jest
        .spyOn(listModelsModule, 'listProviderModels')
        .mockRejectedValueOnce(new Error(`socket closed for ${KEY}`));
      const result = await service.test({
        provider: 'openai',
        apiKey: ` ${KEY} `,
      });
      expect(result).toEqual({ ok: false, code: 'provider_error' });
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0][0]);
      expect(logged).toContain('socket closed for [redacted]');
      expect(logged).not.toContain(KEY);
    });
  });

  describe('resolveActiveLlmConfig', () => {
    it('without saved settings returns resolveLlmConfig() unchanged', async () => {
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      await expect(service.resolveActiveLlmConfig()).resolves.toEqual(
        resolveLlmConfig(),
      );
    });

    it('without saved settings and without environment throws as today', async () => {
      await expect(service.resolveActiveLlmConfig()).rejects.toThrow(
        'ANTHROPIC_API_KEY environment variable is not set',
      );
    });

    const cases: Array<
      [string, Record<string, unknown>, Record<string, unknown>]
    > = [
      [
        'anthropic',
        {
          provider: 'anthropic',
          model: 'claude-x',
          apiKey: KEY,
          reasoningEffort: 'high',
        },
        {
          provider: 'anthropic',
          model: 'claude-x',
          maxOutputTokens: 1400,
          toolChoice: 'forced',
          apiKey: KEY,
        },
      ],
      [
        'openai',
        {
          provider: 'openai',
          model: 'gpt-x',
          apiKey: KEY,
          reasoningEffort: 'medium',
        },
        {
          provider: 'openai',
          model: 'gpt-x',
          maxOutputTokens: 8000,
          toolChoice: 'forced',
          apiKey: KEY,
          baseUrl: 'https://api.openai.com/v1',
          reasoningEffort: 'medium',
        },
      ],
      [
        'gemini',
        { provider: 'gemini', model: 'models/gemini-x', apiKey: KEY },
        {
          provider: 'compatible',
          model: 'models/gemini-x',
          maxOutputTokens: 4096,
          toolChoice: 'forced',
          apiKey: KEY,
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        },
      ],
      [
        'ollama',
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: 'http://localhost:11434/v1',
        },
        {
          provider: 'compatible',
          model: 'llama3',
          maxOutputTokens: 4096,
          toolChoice: 'forced',
          baseUrl: 'http://localhost:11434/v1',
        },
      ],
      [
        'lmstudio',
        {
          provider: 'lmstudio',
          model: 'qwen',
          baseUrl: 'http://127.0.0.1:1234/v1',
          maxOutputTokens: 2048,
        },
        {
          provider: 'compatible',
          model: 'qwen',
          maxOutputTokens: 2048,
          toolChoice: 'forced',
          baseUrl: 'http://127.0.0.1:1234/v1',
        },
      ],
      [
        'compatible',
        {
          provider: 'compatible',
          model: 'org/model',
          baseUrl: 'https://203.0.113.9/openai/v1',
          apiKey: KEY,
        },
        {
          provider: 'compatible',
          model: 'org/model',
          maxOutputTokens: 4096,
          toolChoice: 'forced',
          apiKey: KEY,
          baseUrl: 'https://203.0.113.9/openai/v1',
        },
      ],
    ];

    it.each(cases)('%s maps to its connector', async (_id, dto, expected) => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(dto as never, 'a');
      await expect(service.resolveActiveLlmConfig()).resolves.toEqual(expected);
    });

    it('throws SecretUnreadableError after AI_SETTINGS_SECRET changes', async () => {
      process.env.AI_SETTINGS_SECRET = 'first-secret';
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        'a',
      );
      process.env.AI_SETTINGS_SECRET = 'second-secret';
      const err = await service
        .resolveActiveLlmConfig()
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SecretUnreadableError);
      expect((err as Error).message).not.toContain(KEY);
      expect((err as Error).message).not.toContain(
        String(fake.doc?.apiKeySealed),
      );
    });

    it('AI_SETTINGS_SECRET falls back to the JWT secret', async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        'a',
      );
      process.env.AI_SETTINGS_SECRET = '   ';
      await expect(service.resolveActiveLlmConfig()).resolves.toMatchObject({
        apiKey: KEY,
      });
    });

    it('re-checks the address on every call', async () => {
      await service.save(
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: 'http://localhost:11434/v1',
        },
        'a',
      );
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'false';
      const err = await service
        .resolveActiveLlmConfig()
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AddressError);
      expect((err as AddressError).code).toBe('blocked_address');
    });

    it('a saved document without the key a provider needs throws', async () => {
      fake.doc = {
        scope: AI_SETTINGS_SCOPE,
        provider: 'openai',
        model: 'gpt-x',
        baseUrl: null,
        apiKeySealed: null,
      };
      await expect(service.resolveActiveLlmConfig()).rejects.toThrow(
        'The saved assistant settings have no API key',
      );
    });
  });

  describe('pinned fetch for editable addresses', () => {
    function pinnedCalls(): jest.Mock[] {
      return service.pinnedFactory.mock.results.map(
        (r) => r.value as jest.Mock,
      );
    }

    it('test(): editable addresses go through the pinned fetch', async () => {
      fetchSpy.mockResolvedValueOnce(jsonResponse([{ id: 'llama3' }]));
      await service.test({
        provider: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
      });
      expect(service.pinnedFactory).toHaveBeenCalledTimes(1);
      expect(service.pinnedFactory).toHaveBeenCalledWith(true);
      expect(pinnedCalls()[0]).toHaveBeenCalledTimes(1);
      expect(pinnedCalls()[0].mock.calls[0][0]).toBe(
        'http://localhost:11434/v1/models',
      );
    });

    it('test(): fixed providers use the global fetch', async () => {
      fetchSpy.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'g' }] }));
      await service.test({ provider: 'openai', apiKey: KEY });
      expect(service.pinnedFactory).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('test(): a redirect answered by the server is not followed', async () => {
      const requestImpl = jest.fn(
        (_options: unknown, callback: (res: unknown) => void) => {
          const handlers: Record<string, (arg?: unknown) => void> = {};
          const req = {
            on: () => req,
            write: () => true,
            destroy: () => req,
            end: () => {
              const res = {
                statusCode: 302,
                statusMessage: 'Found',
                headers: { location: 'http://169.254.169.254/' },
                on: (event: string, fn: (arg?: unknown) => void) => {
                  handlers[event] = fn;
                  return res;
                },
                destroy: () => res,
              };
              callback(res);
              handlers.end?.();
              return req;
            },
          };
          return req;
        },
      );
      service.pinnedFactory.mockImplementation((allowPrivate) =>
        createPinnedFetch({
          allowPrivate,
          requestImpl: requestImpl as unknown as PinnedRequestImpl,
        }),
      );
      const result = await service.test({
        provider: 'compatible',
        baseUrl: 'http://127.0.0.1:8080/v1',
      });
      expect(result).toEqual({
        ok: false,
        code: 'provider_error',
        status: 302,
      });
      expect(requestImpl).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('resolveActive(): editable address returns the pinned fetch', async () => {
      await service.save(
        {
          provider: 'lmstudio',
          model: 'qwen',
          baseUrl: 'http://127.0.0.1:1234/v1',
        },
        'a',
      );
      const active = await service.resolveActive();
      expect(active.config).toEqual(await service.resolveActiveLlmConfig());
      expect(active.config.baseUrl).toBe('http://127.0.0.1:1234/v1');
      expect(service.pinnedFactory).toHaveBeenCalledWith(true);
      expect(active.fetchImpl).toBe(pinnedCalls()[0]);
      expect(active.fetchImpl).not.toBe(globalThis.fetch);
    });

    it('resolveActive(): a database error fails instead of using the environment', async () => {
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      jest.spyOn(fake, 'findOne').mockImplementation(() => ({
        lean: () => ({
          exec: () =>
            Promise.reject(
              new Error('Server selection timed out: cluster0.example.net'),
            ),
        }),
      }));

      const err = await service.resolveActive().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        'The assistant settings could not be read',
      );
      await expect(service.resolveActiveLlmConfig()).rejects.toThrow(
        'The assistant settings could not be read',
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(service.pinnedFactory).not.toHaveBeenCalled();
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('Error');
      expect(logged).not.toContain('cluster0.example.net');
      expect(logged).not.toContain('Server selection timed out');
    });

    it('resolveActive(): fixed providers and the environment have no fetchImpl', async () => {
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      const env = await service.resolveActive();
      expect(env).toEqual({ config: resolveLlmConfig() });

      await service.save(
        { provider: 'gemini', model: 'gemini-x', apiKey: KEY },
        'a',
      );
      const fixed = await service.resolveActive();
      expect(fixed.fetchImpl).toBeUndefined();
      expect(service.pinnedFactory).not.toHaveBeenCalled();
    });

    it('without the override the service builds a real pinned fetch', async () => {
      const plain = new AiSettingsService(
        fake as unknown as Model<AiSettings>,
        {
          getJwtConfig: () => ({ secret: 'test-secret' }),
        } as unknown as ConfigService,
      );
      await plain.save(
        {
          provider: 'compatible',
          model: 'm',
          baseUrl: 'http://127.0.0.1:8080/v1',
        },
        'a',
      );
      const active = await plain.resolveActive();
      expect(typeof active.fetchImpl).toBe('function');
      expect(active.fetchImpl).not.toBe(globalThis.fetch);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it('no view ever contains the key or the sealed value', async () => {
    const views: AiSettingsView[] = [];
    views.push(
      await service.save(
        {
          provider: 'compatible',
          model: 'm',
          baseUrl: 'https://203.0.113.9/v1',
          apiKey: KEY,
        },
        'a',
      ),
    );
    views.push(await service.getView(true), await service.getView(false));
    for (const view of views) expectNoSecrets(view, fake, KEY);
  });
});
