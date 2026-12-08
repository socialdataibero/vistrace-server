// AiSettingsService with an in-memory Model and a faked fetch (no Mongo, no
// network: every address is a literal IP or a *.localhost name, and DNS is
// faked to fail). Every account has its own document; after each test, every
// filter the service gave the Model is checked to address exactly one
// account's document. The start-up move of the former installation-wide
// document is tested apart, at the end.
import { promises as dnsPromises } from 'node:dns';
import {
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import type { Model } from 'mongoose';
import type { ConfigService } from '../../../shared/config/config.service';
import { resolveLlmConfig } from '../llm/llm-config';
import type { AiRequestUser } from './ai-owner';
import { AiSettings } from './ai-settings.schema';
import { AiSettingsService, AiSettingsView } from './ai-settings.service';
import * as listModelsModule from './list-models';
import { createPinnedFetch, PinnedRequestImpl } from './pinned-fetch';
import { AddressError } from './safe-base-url';
import {
  deriveSettingsKey,
  sealSecret,
  SecretUnreadableError,
} from './secret-box';

type Doc = Record<string, unknown>;

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => doc[key] === value);
}

/** Implements exactly the Model calls the service may use, for many accounts. */
class FakeModel {
  docs: Doc[] = [];
  /** Every filter the service passed (checked after each test). */
  filters: Doc[] = [];

  /** The stored document of an owner key (a test helper, not a Model call). */
  docOf(scope: string): Doc | null {
    return this.docs.find((doc) => doc.scope === scope) ?? null;
  }

  findOne(filter: Doc) {
    this.filters.push(filter);
    return {
      lean: () => ({
        exec: () => {
          const doc = this.docs.find((d) => matches(d, filter));
          return Promise.resolve(doc ? { ...doc } : null);
        },
      }),
    };
  }

  findOneAndUpdate(
    filter: Doc,
    update: { $set: Doc },
    options: { upsert: boolean; returnDocument: string },
  ) {
    this.filters.push(filter);
    expect(Object.keys(update)).toEqual(['$set']);
    expect(options).toEqual({ upsert: true, returnDocument: 'after' });
    return {
      lean: () => ({
        exec: () => {
          const now = new Date('2026-11-22T10:00:00.000Z');
          let doc = this.docs.find((d) => matches(d, filter));
          if (doc) {
            Object.assign(doc, update.$set, { updatedAt: now });
          } else {
            doc = {
              ...filter,
              ...update.$set,
              createdAt: now,
              updatedAt: now,
            };
            this.docs.push(doc);
          }
          return Promise.resolve({ ...doc });
        },
      }),
    };
  }

  deleteMany(filter: Doc) {
    this.filters.push(filter);
    return {
      exec: () => {
        const kept = this.docs.filter((doc) => !matches(doc, filter));
        const deletedCount = this.docs.length - kept.length;
        this.docs = kept;
        return Promise.resolve({ deletedCount });
      },
    };
  }
}

const VARIABLES = [
  'AI_USE_SERVER_KEY',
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

/**
 * The account most tests act as: a local administrator, because many tests
 * use loopback addresses (Ollama, LM Studio), and with
 * AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true (set before each test) only
 * administrators may.
 */
const ANA: AiRequestUser = { username: 'ana', role: 'ADMIN' };
const ANA_SCOPE = 'user:local:ana';
/** An Ibero account with the same user name: a different account. */
const ANA_IBERO: AiRequestUser = {
  username: 'Ana',
  source: 'ibero',
  role: 'USER',
};
const ANA_IBERO_SCOPE = 'user:ibero:ana';
/** Another local account, an administrator: the role opens no other account. */
const BETO: AiRequestUser = { username: 'beto', role: 'ADMIN' };
const BETO_SCOPE = 'user:local:beto';
const VISITOR: AiRequestUser = {
  username: 'v-42@public.ibero-data',
  source: 'ibero',
  role: 'USER',
};
const NOT_CONFIGURED = 'No assistant model is configured for this account';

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
  for (const doc of fake.docs) {
    const sealed = doc.apiKeySealed;
    if (typeof sealed === 'string') expect(text).not.toContain(sealed);
  }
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
  let lookupSpy: jest.SpiedFunction<typeof dnsPromises.lookup>;

  beforeEach(() => {
    for (const key of VARIABLES) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'true';
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected fetch'));
    // No test needs DNS; a lookup would mean a name was about to be resolved.
    lookupSpy = jest
      .spyOn(dnsPromises, 'lookup')
      .mockRejectedValue(new Error('unexpected lookup'));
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
    // Every Model call addressed exactly one account's document.
    for (const filter of fake.filters) {
      expect(Object.keys(filter)).toEqual(['scope']);
      expect(filter.scope).toEqual(
        expect.stringMatching(/^user:(local|ibero):\S/),
      );
    }
  });

  describe('getView', () => {
    it('own settings: source saved, with the details of the account', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      process.env.AI_USE_SERVER_KEY = 'true';
      await service.save(
        {
          provider: 'compatible',
          model: 'llama3.2:latest',
          baseUrl: 'http://127.0.0.1:1234/v1/',
          apiKey: KEY,
          maxOutputTokens: 3000,
        },
        ANA,
      );

      const view = await service.getView(ANA);
      expect(view).toEqual({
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
          updatedBy: 'ana',
        },
      });
      expectNoSecrets(view, fake, KEY, ENV_KEY);
    });

    it('no own settings, server key not allowed: source none even with the environment configured', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      const view = await service.getView(ANA);
      expect(view).toEqual({
        canEdit: true,
        source: 'none',
        active: null,
        privateHostsAllowed: true,
        saved: null,
      });
    });

    it.each(['false', '', '1', 'yes', 'on'])(
      'AI_USE_SERVER_KEY=%p does not lend the server model',
      async (value) => {
        process.env.ANTHROPIC_API_KEY = ENV_KEY;
        process.env.AI_USE_SERVER_KEY = value;
        expect(await service.getView(ANA)).toMatchObject({
          source: 'none',
          active: null,
        });
      },
    );

    it('no own settings, server key allowed: source env with provider and model only', async () => {
      process.env.AI_USE_SERVER_KEY = ' TRUE ';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'false';
      const view = await service.getView(ANA);
      expect(view).toEqual({
        canEdit: true,
        source: 'env',
        active: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        privateHostsAllowed: false,
        saved: null,
      });
      expect(JSON.stringify(view)).not.toContain(ENV_KEY);
    });

    it('no own settings, server key allowed but the environment invalid or missing: source none', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      process.env.AI_MODEL = 'nonsense';
      expect(await service.getView(ANA)).toEqual({
        canEdit: true,
        source: 'none',
        active: null,
        privateHostsAllowed: true,
        saved: null,
      });

      delete process.env.AI_MODEL;
      delete process.env.ANTHROPIC_API_KEY;
      expect(await service.getView(ANA)).toMatchObject({
        source: 'none',
        active: null,
        saved: null,
      });
    });

    it('canEdit is false for visitors and requests without a usable account', async () => {
      for (const user of [VISITOR, undefined, null, { role: 'ADMIN' }]) {
        expect(await service.getView(user)).toEqual({
          canEdit: false,
          source: 'none',
          active: null,
          privateHostsAllowed: false,
          saved: null,
        });
      }
      // Only the visitor has an owner key; the others never reach the Model.
      expect(fake.filters).toEqual([
        { scope: 'user:ibero:v-42@public.ibero-data' },
      ]);
    });

    it('a visitor still sees the server model when the server lends it', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      expect(await service.getView(VISITOR)).toEqual({
        canEdit: false,
        source: 'env',
        active: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        privateHostsAllowed: false,
        saved: null,
      });
    });

    it('keyReadable is false after AI_SETTINGS_SECRET changes', async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      process.env.AI_SETTINGS_SECRET = 'a-new-secret';
      const view = await service.getView(ANA);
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
        ANA,
      );
      const view = await service.getView(ANA);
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
        ANA,
      );
      expect(fake.docs).toHaveLength(1);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        scope: ANA_SCOPE,
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        baseUrl: null,
        apiKeyHint: KEY.slice(-4),
        maxOutputTokens: null,
        reasoningEffort: null,
        updatedBy: 'ana',
      });
      expect(fake.docOf(ANA_SCOPE)?.apiKeySealed).toMatch(/^v1\./);
      expect(JSON.stringify(fake.docs)).not.toContain(KEY);
      expect(view).toMatchObject({ canEdit: true, source: 'saved' });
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
        ANA,
      );
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        reasoningEffort: 'low',
        baseUrl: null,
      });
    });

    it('gemini ignores a baseUrl sent by the client', async () => {
      await service.save(
        {
          provider: 'gemini',
          model: 'models/gemini-x',
          apiKey: KEY,
          baseUrl: 'http://203.0.113.9',
        },
        ANA,
      );
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        provider: 'gemini',
        baseUrl: null,
      });
    });

    it('ollama: normalized address, no key, no hint', async () => {
      await service.save(
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: ' http://localhost:11434/v1/// ',
        },
        ANA,
      );
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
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
        ANA,
      );
      expect(fake.docOf(ANA_SCOPE)?.apiKeySealed).toMatch(/^v1\./);
      expect(fake.docOf(ANA_SCOPE)?.apiKeyHint).toBeNull();
      expect(JSON.stringify(fake.docs)).not.toContain('short-key');
    });

    it('updatedBy keeps the user name as the account has it', async () => {
      const view = await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA_IBERO,
      );
      expect(fake.docOf(ANA_IBERO_SCOPE)).toMatchObject({
        scope: ANA_IBERO_SCOPE,
        updatedBy: 'Ana',
      });
      expect(view.saved?.updatedBy).toBe('Ana');
    });

    it('a duplicate key on a concurrent first save runs the update once more', async () => {
      const original = fake.findOneAndUpdate.bind(fake);
      const spy = jest
        .spyOn(fake, 'findOneAndUpdate')
        .mockImplementationOnce((filter, update, options) => {
          // The other request's insert won the race.
          void original(filter, update, options).lean().exec();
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
        ANA,
      );

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls.map((call) => call[0])).toEqual([
        { scope: ANA_SCOPE },
        { scope: ANA_SCOPE },
      ]);
      expect(fake.docs).toHaveLength(1);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        provider: 'gemini',
        model: 'gemini-x',
      });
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
          ANA,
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
          maxOutputTokens: 4000,
        },
        ANA,
      );
      await service.save(
        {
          provider: 'lmstudio',
          model: 'qwen',
          baseUrl: 'http://127.0.0.1:1234/v1',
        },
        ANA,
      );
      expect(fake.docs).toHaveLength(1);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        provider: 'lmstudio',
        model: 'qwen',
        apiKeySealed: null,
        apiKeyHint: null,
        maxOutputTokens: null,
        reasoningEffort: null,
        updatedBy: 'ana',
      });
    });

    it.each([[''], ['   '], ['bad\nmodel'], ['tab\tmodel'], ['del\u007f']])(
      'model %p -> model_required',
      async (model) => {
        const err = await service
          .save({ provider: 'openai', model, apiKey: KEY }, ANA)
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('model_required');
        expect(fake.docs).toEqual([]);
      },
    );

    it.each(['anthropic', 'openai', 'gemini'] as const)(
      '%s without a key -> key_required',
      async (provider) => {
        const err = await service
          .save({ provider, model: 'm' }, ANA)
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
        .save({ provider: 'compatible', model: 'm', baseUrl }, ANA)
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
          ANA,
        )
        .catch((e: unknown) => e);
      expect(badRequestCode(err)).toBe('blocked_address');
    });

    describe('useSavedKey', () => {
      it('re-seals the saved key for the same fixed provider', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          ANA,
        );
        const firstSeal = fake.docOf(ANA_SCOPE)?.apiKeySealed;
        await service.save(
          { provider: 'openai', model: 'gpt-y', useSavedKey: true },
          ANA,
        );
        expect(fake.docOf(ANA_SCOPE)?.apiKeySealed).toMatch(/^v1\./);
        expect(fake.docOf(ANA_SCOPE)?.apiKeySealed).not.toBe(firstSeal);
        expect(fake.docOf(ANA_SCOPE)?.apiKeyHint).toBe(KEY.slice(-4));
        const config = await service.resolveActiveLlmConfig(ANA);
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
          ANA,
        );
        await service.save(
          {
            provider: 'compatible',
            model: 'n',
            baseUrl: 'https://203.0.113.9/v1/',
            useSavedKey: true,
          },
          ANA,
        );
        expect((await service.resolveActiveLlmConfig(ANA)).apiKey).toBe(KEY);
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
          ANA,
        );
        const err = await service
          .save({ ...change, model: 'm', useSavedKey: true }, ANA)
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
        expect(fake.docOf(ANA_SCOPE)?.provider).toBe('openai');
      });

      it('is refused for another address of the same provider', async () => {
        await service.save(
          {
            provider: 'compatible',
            model: 'm',
            baseUrl: 'https://203.0.113.9/v1',
            apiKey: KEY,
          },
          ANA,
        );
        const err = await service
          .save(
            {
              provider: 'compatible',
              model: 'm',
              baseUrl: 'https://203.0.113.10/v1',
              useSavedKey: true,
            },
            ANA,
          )
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
        expect(fake.docOf(ANA_SCOPE)?.baseUrl).toBe('https://203.0.113.9/v1');
      });

      it('is refused when nothing is saved or the saved settings have no key', async () => {
        let err = await service
          .save({ provider: 'openai', model: 'm', useSavedKey: true }, ANA)
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');

        await service.save(
          {
            provider: 'ollama',
            model: 'm',
            baseUrl: 'http://localhost:11434/v1',
          },
          ANA,
        );
        err = await service
          .save(
            {
              provider: 'ollama',
              model: 'm',
              baseUrl: 'http://localhost:11434/v1',
              useSavedKey: true,
            },
            ANA,
          )
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');
      });

      it('key_unreadable when the secret changed', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          ANA,
        );
        process.env.AI_SETTINGS_SECRET = 'rotated';
        const err = await service
          .save({ provider: 'openai', model: 'gpt-x', useSavedKey: true }, ANA)
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('key_unreadable');
      });

      it('a typed key wins over useSavedKey', async () => {
        await service.save(
          { provider: 'openai', model: 'gpt-x', apiKey: KEY },
          ANA,
        );
        await service.save(
          {
            provider: 'openai',
            model: 'gpt-x',
            apiKey: OTHER_KEY,
            useSavedKey: true,
          },
          ANA,
        );
        expect((await service.resolveActiveLlmConfig(ANA)).apiKey).toBe(
          OTHER_KEY,
        );
      });
    });
  });

  describe('remove', () => {
    it('deletes the settings of the caller; the view then follows AI_USE_SERVER_KEY', async () => {
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      let view = await service.remove(ANA);
      expect(fake.docs).toEqual([]);
      expect(view).toEqual({
        canEdit: true,
        source: 'none',
        active: null,
        privateHostsAllowed: true,
        saved: null,
      });

      process.env.AI_USE_SERVER_KEY = 'true';
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      view = await service.remove(ANA);
      expect(fake.docs).toEqual([]);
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
      const result = await service.test(
        {
          provider: 'openai',
          apiKey: KEY,
          baseUrl: 'http://203.0.113.9/v1',
        },
        ANA,
      );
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
      // A typed key needs no database read.
      expect(fake.filters).toEqual([]);
    });

    it('ollama without a key sends no Authorization header', async () => {
      fetchSpy.mockResolvedValueOnce(
        jsonResponse({ data: [{ id: 'llama3' }] }),
      );
      const result = await service.test(
        {
          provider: 'ollama',
          baseUrl: 'http://localhost:11434/v1/',
        },
        ANA,
      );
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
        ANA,
      );
      fetchSpy.mockResolvedValueOnce(jsonResponse([{ id: 'm' }]));
      const ok = await service.test(
        {
          provider: 'compatible',
          baseUrl: 'https://203.0.113.9/v1',
          useSavedKey: true,
        },
        ANA,
      );
      expect(ok).toEqual({ ok: true, models: [{ id: 'm', label: 'm' }] });
      expect((fetchSpy.mock.calls[0][1] as RequestInit).headers).toEqual({
        Authorization: `Bearer ${KEY}`,
      });

      fetchSpy.mockClear();
      const other = await service.test(
        {
          provider: 'compatible',
          baseUrl: 'https://203.0.113.66/v1',
          useSavedKey: true,
        },
        ANA,
      );
      expect(other).toEqual({ ok: false, code: 'saved_key_mismatch' });
      const otherProvider = await service.test(
        {
          provider: 'ollama',
          baseUrl: 'https://203.0.113.9/v1',
          useSavedKey: true,
        },
        ANA,
      );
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
      const result = await service.test(
        { provider: 'openai', apiKey: KEY },
        ANA,
      );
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
      const result = await service.test(
        {
          provider: 'compatible',
          baseUrl: 'http://127.0.0.1:8080/v1',
        },
        ANA,
      );
      expect(result).toEqual({
        ok: false,
        code: 'provider_error',
        status: 500,
      });
    });

    it('a network failure returns unreachable', async () => {
      fetchSpy.mockRejectedValueOnce(new TypeError(`fetch failed ${KEY}`));
      const result = await service.test(
        { provider: 'anthropic', apiKey: KEY },
        ANA,
      );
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
      const result = await service.test(dto, ANA);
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
      const result = await service.test(
        {
          provider: 'openai',
          apiKey: ` ${KEY} `,
        },
        ANA,
      );
      expect(result).toEqual({ ok: false, code: 'provider_error' });
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0][0]);
      expect(logged).toContain('socket closed for [redacted]');
      expect(logged).not.toContain(KEY);
    });
  });

  describe('resolveActiveLlmConfig', () => {
    it('without own settings and without AI_USE_SERVER_KEY the account must connect its own model', async () => {
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      await expect(service.resolveActiveLlmConfig(ANA)).rejects.toThrow(
        NOT_CONFIGURED,
      );
      process.env.AI_USE_SERVER_KEY = 'false';
      const err = await service
        .resolveActiveLlmConfig(ANA)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(NOT_CONFIGURED);
      expect((err as Error).message).not.toContain(ENV_KEY);
    });

    it('without own settings and AI_USE_SERVER_KEY=true returns resolveLlmConfig() unchanged', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      await expect(service.resolveActiveLlmConfig(ANA)).resolves.toEqual(
        resolveLlmConfig(),
      );
    });

    it('with AI_USE_SERVER_KEY=true and without environment it throws as today', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
      await expect(service.resolveActiveLlmConfig(ANA)).rejects.toThrow(
        'ANTHROPIC_API_KEY environment variable is not set',
      );
    });

    it('a request without a usable account is treated as an account without settings', async () => {
      for (const user of [undefined, null, { role: 'ADMIN' }]) {
        await expect(service.resolveActive(user)).rejects.toThrow(
          NOT_CONFIGURED,
        );
      }
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      await expect(service.resolveActive(undefined)).resolves.toEqual({
        config: resolveLlmConfig(),
      });
      // Never an unscoped read.
      expect(fake.filters).toEqual([]);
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
          maxOutputTokens: 4096,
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
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(dto as never, ANA);
      await expect(service.resolveActiveLlmConfig(ANA)).resolves.toEqual(
        expected,
      );
    });

    it('throws SecretUnreadableError after AI_SETTINGS_SECRET changes', async () => {
      process.env.AI_SETTINGS_SECRET = 'first-secret';
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      process.env.AI_SETTINGS_SECRET = 'second-secret';
      const err = await service
        .resolveActiveLlmConfig(ANA)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SecretUnreadableError);
      expect((err as Error).message).not.toContain(KEY);
      expect((err as Error).message).not.toContain(
        String(fake.docOf(ANA_SCOPE)?.apiKeySealed),
      );
    });

    it('AI_SETTINGS_SECRET falls back to the JWT secret', async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      process.env.AI_SETTINGS_SECRET = '   ';
      await expect(service.resolveActiveLlmConfig(ANA)).resolves.toMatchObject({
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
        ANA,
      );
      process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = 'false';
      const err = await service
        .resolveActiveLlmConfig(ANA)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AddressError);
      expect((err as AddressError).code).toBe('blocked_address');
    });

    it('a saved document without the key a provider needs throws', async () => {
      fake.docs.push({
        scope: ANA_SCOPE,
        provider: 'openai',
        model: 'gpt-x',
        baseUrl: null,
        apiKeySealed: null,
      });
      await expect(service.resolveActiveLlmConfig(ANA)).rejects.toThrow(
        'The saved assistant settings have no API key',
      );
    });

    it('requests never read a leftover installation-wide document (onModuleInit moves it)', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: KEY },
        ANA,
      );
      const sealed = fake.docOf(ANA_SCOPE)?.apiKeySealed;
      fake.docs = [
        {
          scope: 'installation',
          provider: 'openai',
          model: 'gpt-installation',
          baseUrl: null,
          apiKeySealed: sealed,
        },
      ];
      fake.filters = [];
      for (const user of [ANA, BETO, undefined]) {
        await expect(service.resolveActiveLlmConfig(user)).resolves.toEqual(
          resolveLlmConfig(),
        );
        expect(await service.getView(user)).toMatchObject({
          source: 'env',
          saved: null,
        });
      }
      expect(
        fake.filters.some((filter) => filter.scope === 'installation'),
      ).toBe(false);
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
      await service.test(
        {
          provider: 'ollama',
          baseUrl: 'http://localhost:11434/v1',
        },
        ANA,
      );
      expect(service.pinnedFactory).toHaveBeenCalledTimes(1);
      expect(service.pinnedFactory).toHaveBeenCalledWith(true);
      expect(pinnedCalls()[0]).toHaveBeenCalledTimes(1);
      expect(pinnedCalls()[0].mock.calls[0][0]).toBe(
        'http://localhost:11434/v1/models',
      );
    });

    it('test(): fixed providers use the global fetch', async () => {
      fetchSpy.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'g' }] }));
      await service.test({ provider: 'openai', apiKey: KEY }, ANA);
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
      const result = await service.test(
        {
          provider: 'compatible',
          baseUrl: 'http://127.0.0.1:8080/v1',
        },
        ANA,
      );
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
        ANA,
      );
      const active = await service.resolveActive(ANA);
      expect(active.config).toEqual(await service.resolveActiveLlmConfig(ANA));
      expect(active.config.baseUrl).toBe('http://127.0.0.1:1234/v1');
      expect(service.pinnedFactory).toHaveBeenCalledWith(true);
      expect(active.fetchImpl).toBe(pinnedCalls()[0]);
      expect(active.fetchImpl).not.toBe(globalThis.fetch);
    });

    it('resolveActive(): a database error fails instead of using the environment', async () => {
      process.env.AI_USE_SERVER_KEY = 'true';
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

      const err = await service.resolveActive(ANA).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        'The assistant settings could not be read',
      );
      await expect(service.resolveActiveLlmConfig(ANA)).rejects.toThrow(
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
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      const env = await service.resolveActive(ANA);
      expect(env).toEqual({ config: resolveLlmConfig() });

      await service.save(
        { provider: 'gemini', model: 'gemini-x', apiKey: KEY },
        ANA,
      );
      const fixed = await service.resolveActive(ANA);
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
        ANA,
      );
      const active = await plain.resolveActive(ANA);
      expect(typeof active.fetchImpl).toBe('function');
      expect(active.fetchImpl).not.toBe(globalThis.fetch);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('accounts that cannot store settings', () => {
    it.each<[string, AiRequestUser | undefined | null]>([
      ['a visitor', VISITOR],
      [
        'a visitor in capitals',
        { username: 'V-42@PUBLIC.IBERO-DATA', role: 'USER' },
      ],
      ['a request without an account', undefined],
      ['null', null],
      ['an account without a user name', { role: 'ADMIN' }],
      ['a blank user name', { username: '   ', role: 'ADMIN' }],
    ])(
      '%s gets 403 visitor_account before any database or network access',
      async (_label, user) => {
        const list = jest.spyOn(listModelsModule, 'listProviderModels');
        const calls: Array<() => Promise<unknown>> = [
          () =>
            service.save(
              {
                provider: 'compatible',
                model: 'm',
                baseUrl: 'https://models.example.test/v1',
                apiKey: KEY,
              },
              user,
            ),
          () =>
            service.save(
              { provider: 'openai', model: 'm', useSavedKey: true },
              user,
            ),
          () =>
            service.test(
              {
                provider: 'compatible',
                baseUrl: 'https://models.example.test/v1',
                apiKey: KEY,
              },
              user,
            ),
          () => service.test({ provider: 'openai', apiKey: KEY }, user),
          () => service.test({ provider: 'openai', useSavedKey: true }, user),
          () => service.remove(user),
        ];
        for (const call of calls) {
          const err = await call().catch((e: unknown) => e);
          expect(err).toBeInstanceOf(ForbiddenException);
          const exception = err as ForbiddenException;
          expect(exception.getStatus()).toBe(403);
          expect(exception.getResponse()).toEqual({
            statusCode: 403,
            error: 'Forbidden',
            message: 'This account cannot store assistant settings',
            code: 'visitor_account',
          });
          expect(JSON.stringify(exception.getResponse())).not.toContain(KEY);
        }
        expect(fake.filters).toEqual([]);
        expect(fake.docs).toEqual([]);
        expect(lookupSpy).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(list).not.toHaveBeenCalled();
        expect(service.pinnedFactory).not.toHaveBeenCalled();
      },
    );

    it("a visitor's chat uses the server model only when the server lends it", async () => {
      await expect(service.resolveActive(VISITOR)).rejects.toThrow(
        NOT_CONFIGURED,
      );
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      await expect(service.resolveActive(VISITOR)).resolves.toEqual({
        config: resolveLlmConfig(),
      });
    });
  });

  describe('who may use loopback and private addresses (AI_SETTINGS_ALLOW_PRIVATE_HOSTS)', () => {
    /** Anyone can create a local USER account. */
    const CARLA: AiRequestUser = { username: 'carla', role: 'USER' };
    const VISITOR_SCOPE = 'user:ibero:v-42@public.ibero-data';

    type Kind = 'USER' | 'MANAGER' | 'no role' | 'ADMIN' | 'visitor' | 'Ibero';
    const ACCOUNTS: Array<[Kind, AiRequestUser, string]> = [
      ['USER', CARLA, 'user:local:carla'],
      ['MANAGER', { username: 'mara', role: 'MANAGER' }, 'user:local:mara'],
      ['no role', { username: 'nora' }, 'user:local:nora'],
      ['ADMIN', BETO, BETO_SCOPE],
      ['visitor', VISITOR, VISITOR_SCOPE],
      // Ibero accounts always enter as USER.
      ['Ibero', ANA_IBERO, ANA_IBERO_SCOPE],
    ];
    const EVERY_ACCOUNT_THAT_CAN_STORE: Kind[] = [
      'USER',
      'MANAGER',
      'no role',
      'ADMIN',
      'Ibero',
    ];
    /** Accounts that may use them for each value of the variable. */
    const MODES: Array<[string | undefined, Kind[]]> = [
      ['all', EVERY_ACCOUNT_THAT_CAN_STORE],
      [' ALL ', EVERY_ACCOUNT_THAT_CAN_STORE],
      ['true', ['ADMIN']],
      [undefined, []],
      ['false', []],
      ['admins', []],
    ];
    /** NODE_ENV plays no part: every case runs under each of these. */
    const NODE_ENVS = ['development', 'test', 'production', undefined];
    const PRIVATE_URLS = [
      'http://127.0.0.1:11434/v1',
      'http://localhost:1234/v1',
      'http://[::1]:8080/v1',
      'http://192.168.1.20/v1',
      'http://10.0.0.5:8080/v1',
    ];
    /** Link-local, metadata, unspecified, multicast, reserved: never, for anyone. */
    const ALWAYS_REFUSED_URLS = [
      'http://169.254.169.254/latest',
      'http://[fe80::1]/v1',
      'http://metadata.google.internal/',
      // Cloud metadata inside private ranges (AWS, Google Cloud, Alibaba).
      'http://[fd00:ec2::254]/latest',
      'http://[fd20:ce::254]/computeMetadata/v1',
      'http://100.100.100.200/latest',
      'http://0.0.0.0:11434/v1',
      'http://224.0.0.1/v1',
      'http://240.0.0.1/v1',
    ];
    /** Each address, and whether an allowed account may use it. */
    const URLS: Array<[string, boolean]> = [
      ...PRIVATE_URLS.map((url): [string, boolean] => [url, true]),
      ...ALWAYS_REFUSED_URLS.map((url): [string, boolean] => [url, false]),
    ];

    interface Case {
      mode: string | undefined;
      nodeEnv: string | undefined;
      kind: Kind;
      user: AiRequestUser;
      scope: string;
      allowed: boolean;
    }

    /** Every value × NODE_ENV × account. */
    const CASES: Case[] = MODES.flatMap(([mode, allowedKinds]) =>
      NODE_ENVS.flatMap((nodeEnv) =>
        ACCOUNTS.map(([kind, user, scope]) => ({
          mode,
          nodeEnv,
          kind,
          user,
          scope,
          allowed: allowedKinds.includes(kind),
        })),
      ),
    );

    let savedNodeEnv: string | undefined;

    function setVariable(name: string, value: string | undefined): void {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }

    /** Sets the environment of a case and forgets what earlier cases did. */
    function enter(c: Case): void {
      setVariable('AI_SETTINGS_ALLOW_PRIVATE_HOSTS', c.mode);
      setVariable('NODE_ENV', c.nodeEnv);
      fake.docs = [];
      fetchSpy.mockClear();
      service.pinnedFactory.mockClear();
    }

    /** Names the case in a failed assertion. */
    function label(c: Case, baseUrl?: string) {
      return { mode: c.mode, nodeEnv: c.nodeEnv, account: c.kind, baseUrl };
    }

    /** `<status> <code>` of a refused request, or the AddressError code. */
    function refusal(err: unknown): string {
      if (
        err instanceof BadRequestException ||
        err instanceof ForbiddenException
      ) {
        const body = err.getResponse() as { code?: unknown };
        return `${err.getStatus()} ${String(body.code)}`;
      }
      if (err instanceof AddressError) return err.code;
      throw err;
    }

    beforeEach(() => {
      savedNodeEnv = process.env.NODE_ENV;
    });

    afterEach(() => {
      setVariable('NODE_ENV', savedNodeEnv);
    });

    it('save: the three values for USER, ADMIN, visitor and Ibero accounts, whatever NODE_ENV says', async () => {
      for (const c of CASES) {
        for (const [baseUrl, mayBeAllowed] of URLS) {
          enter(c);
          const allowed = c.allowed && mayBeAllowed;
          const outcome = await service
            .save({ provider: 'compatible', model: 'm', baseUrl }, c.user)
            .then(() => 'saved', refusal);
          let expected = allowed ? 'saved' : '400 blocked_address';
          if (c.kind === 'visitor') expected = '403 visitor_account';
          expect({ ...label(c, baseUrl), outcome }).toEqual({
            ...label(c, baseUrl),
            outcome: expected,
          });
          expect(fake.docs).toHaveLength(allowed ? 1 : 0);
          if (allowed) expect(fake.docOf(c.scope)?.baseUrl).toBe(baseUrl);
        }
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(lookupSpy).not.toHaveBeenCalled();
    });

    it('test: the three values for USER, ADMIN, visitor and Ibero accounts, whatever NODE_ENV says', async () => {
      fetchSpy.mockImplementation(() =>
        Promise.resolve(jsonResponse([{ id: 'llama3' }])),
      );
      for (const c of CASES) {
        for (const [baseUrl, mayBeAllowed] of URLS) {
          enter(c);
          const allowed = c.allowed && mayBeAllowed;
          const outcome = await service
            .test({ provider: 'ollama', baseUrl }, c.user)
            .then((result) => (result.ok ? 'ok' : result.code), refusal);
          let expected = allowed ? 'ok' : 'blocked_address';
          if (c.kind === 'visitor') expected = '403 visitor_account';
          expect({ ...label(c, baseUrl), outcome }).toEqual({
            ...label(c, baseUrl),
            outcome: expected,
          });
          // A refused address is never requested; an allowed one goes through
          // a pinned fetch that allows it too.
          expect(service.pinnedFactory.mock.calls).toEqual(
            allowed ? [[true]] : [],
          );
          expect(fetchSpy.mock.calls.map((call) => call[0])).toEqual(
            allowed ? [`${baseUrl}/models`] : [],
          );
        }
      }
      expect(lookupSpy).not.toHaveBeenCalled();
      expect(fake.docs).toEqual([]);
    });

    it('chat: the three values for USER, ADMIN, visitor and Ibero accounts, whatever NODE_ENV says', async () => {
      for (const c of CASES) {
        for (const [baseUrl, mayBeAllowed] of URLS) {
          enter(c);
          const allowed = c.allowed && mayBeAllowed;
          // Saved earlier, under another value or role (a visitor cannot save).
          fake.docs = [
            {
              scope: c.scope,
              provider: 'ollama',
              model: 'llama3',
              baseUrl,
              apiKeySealed: null,
            },
          ];
          const outcome = await service.resolveActive(c.user).then((active) => {
            expect(active.config.baseUrl).toBe(baseUrl);
            expect(active.fetchImpl).toBe(
              service.pinnedFactory.mock.results[0]?.value,
            );
            return 'ok';
          }, refusal);
          expect({ ...label(c, baseUrl), outcome }).toEqual({
            ...label(c, baseUrl),
            outcome: allowed ? 'ok' : 'blocked_address',
          });
          expect(service.pinnedFactory.mock.calls).toEqual(
            allowed ? [[true]] : [],
          );
        }
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(lookupSpy).not.toHaveBeenCalled();
    });

    it('view: privateHostsAllowed follows the same rule, whatever NODE_ENV says', async () => {
      for (const c of CASES) {
        enter(c);
        const { privateHostsAllowed } = await service.getView(c.user);
        expect({ ...label(c), privateHostsAllowed }).toEqual({
          ...label(c),
          privateHostsAllowed: c.allowed,
        });
      }
      // A request without a usable account never may.
      for (const mode of ['all', 'true']) {
        process.env.AI_SETTINGS_ALLOW_PRIVATE_HOSTS = mode;
        for (const user of [undefined, null, { role: 'ADMIN' }]) {
          expect((await service.getView(user)).privateHostsAllowed).toBe(false);
        }
      }
    });

    it('with AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true, the chat of an account that is no longer an administrator never reaches a loopback address it saved', async () => {
      await service.save(
        {
          provider: 'ollama',
          model: 'llama3',
          baseUrl: 'http://localhost:11434/v1',
        },
        { ...CARLA, role: 'ADMIN' },
      );
      const err = await service.resolveActive(CARLA).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AddressError);
      expect((err as AddressError).code).toBe('blocked_address');
      expect(service.pinnedFactory).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('with AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true, a USER account still uses public addresses, through a pinned fetch that refuses private ones', async () => {
      const url = 'https://203.0.113.9/v1';
      fetchSpy.mockResolvedValueOnce(jsonResponse([{ id: 'm' }]));
      await expect(
        service.test(
          { provider: 'compatible', baseUrl: url, apiKey: KEY },
          CARLA,
        ),
      ).resolves.toEqual({ ok: true, models: [{ id: 'm', label: 'm' }] });
      expect(service.pinnedFactory).toHaveBeenLastCalledWith(false);

      await service.save(
        { provider: 'compatible', model: 'm', baseUrl: url, apiKey: KEY },
        CARLA,
      );
      const active = await service.resolveActive(CARLA);
      expect(active.config).toMatchObject({ baseUrl: url, apiKey: KEY });
      expect(service.pinnedFactory).toHaveBeenCalledTimes(2);
      expect(service.pinnedFactory).toHaveBeenLastCalledWith(false);
    });
  });

  describe('isolation between accounts', () => {
    const A_URL = 'https://203.0.113.9/v1';

    beforeEach(async () => {
      await service.save(
        {
          provider: 'compatible',
          model: 'ana-model',
          baseUrl: A_URL,
          apiKey: KEY,
          maxOutputTokens: 3000,
        },
        ANA,
      );
      fake.filters = [];
    });

    it('another account never sees the model or key of the first one', async () => {
      for (const other of [BETO, ANA_IBERO, VISITOR]) {
        const view = await service.getView(other);
        expect(view).toMatchObject({
          source: 'none',
          active: null,
          saved: null,
        });
        const text = JSON.stringify(view);
        expect(text).not.toContain('ana-model');
        expect(text).not.toContain('203.0.113.9');
        expect(text).not.toContain(KEY.slice(-4));
        expectNoSecrets(view, fake, KEY);
      }

      // Not even when the server lends its model to accounts without one.
      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.ANTHROPIC_API_KEY = ENV_KEY;
      expect(await service.getView(BETO)).toEqual({
        canEdit: true,
        source: 'env',
        active: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        privateHostsAllowed: true,
        saved: null,
      });
      expect((await service.getView(ANA)).saved?.model).toBe('ana-model');
      expect(fake.filters.map((filter) => filter.scope)).toEqual([
        BETO_SCOPE,
        ANA_IBERO_SCOPE,
        'user:ibero:v-42@public.ibero-data',
        BETO_SCOPE,
        ANA_SCOPE,
      ]);
    });

    it('a local and an Ibero account with the same user name keep separate documents', async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-ibero', apiKey: OTHER_KEY },
        ANA_IBERO,
      );
      expect(fake.docs).toHaveLength(2);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        provider: 'compatible',
        model: 'ana-model',
        updatedBy: 'ana',
      });
      expect(fake.docOf(ANA_IBERO_SCOPE)).toMatchObject({
        provider: 'openai',
        model: 'gpt-ibero',
        updatedBy: 'Ana',
      });
      expect((await service.resolveActiveLlmConfig(ANA)).apiKey).toBe(KEY);
      expect((await service.resolveActiveLlmConfig(ANA_IBERO)).apiKey).toBe(
        OTHER_KEY,
      );
      expect((await service.getView(ANA_IBERO)).saved?.model).toBe('gpt-ibero');
    });

    it('a user name that only differs by surrounding spaces is another account', async () => {
      const spaced: AiRequestUser = { username: 'ana ', role: 'USER' };
      const view = await service.getView(spaced);
      expect(view).toMatchObject({ source: 'none', active: null, saved: null });
      expect(JSON.stringify(view)).not.toContain('ana-model');
      await expect(service.resolveActive(spaced)).rejects.toThrow(
        NOT_CONFIGURED,
      );
      await service.remove(spaced);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({ model: 'ana-model' });
      expect(fake.filters.map((filter) => filter.scope)).not.toContain(
        ANA_SCOPE,
      );
    });

    it("saving never overwrites another account's document", async () => {
      await service.save(
        { provider: 'openai', model: 'gpt-beto', apiKey: OTHER_KEY },
        BETO,
      );
      expect(fake.docs).toHaveLength(2);
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({
        provider: 'compatible',
        model: 'ana-model',
        baseUrl: A_URL,
        maxOutputTokens: 3000,
        updatedBy: 'ana',
      });
      expect((await service.resolveActiveLlmConfig(ANA)).apiKey).toBe(KEY);
      expect((await service.resolveActiveLlmConfig(BETO)).apiKey).toBe(
        OTHER_KEY,
      );
    });

    it("another account cannot reuse the first one's saved key (no request is sent)", async () => {
      for (const other of [BETO, ANA_IBERO]) {
        const err = await service
          .save(
            {
              provider: 'compatible',
              model: 'm',
              baseUrl: A_URL,
              useSavedKey: true,
            },
            other,
          )
          .catch((e: unknown) => e);
        expect(badRequestCode(err)).toBe('saved_key_mismatch');

        const result = await service.test(
          { provider: 'compatible', baseUrl: A_URL, useSavedKey: true },
          other,
        );
        expect(result).toEqual({ ok: false, code: 'saved_key_mismatch' });
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(service.pinnedFactory).not.toHaveBeenCalled();
      expect(fake.docs).toHaveLength(1);
      expect(fake.docOf(ANA_SCOPE)?.model).toBe('ana-model');
    });

    it("another account's remove leaves the first one's document", async () => {
      for (const other of [BETO, ANA_IBERO]) {
        const view = await service.remove(other);
        expect(view.source).toBe('none');
        expect(view.saved).toBeNull();
      }
      expect(fake.docOf(ANA_SCOPE)).toMatchObject({ model: 'ana-model' });
      expect(fake.filters).toEqual([
        { scope: BETO_SCOPE },
        { scope: BETO_SCOPE },
        { scope: ANA_IBERO_SCOPE },
        { scope: ANA_IBERO_SCOPE },
      ]);
      expect((await service.getView(ANA)).saved?.model).toBe('ana-model');
    });

    it("resolveActive of another account never yields the first one's key", async () => {
      const others: Array<AiRequestUser | undefined> = [
        BETO,
        ANA_IBERO,
        VISITOR,
        undefined,
      ];
      for (const other of others) {
        const err = await service.resolveActive(other).catch((e: unknown) => e);
        expect((err as Error).message).toBe(NOT_CONFIGURED);
      }

      process.env.AI_USE_SERVER_KEY = 'true';
      process.env.AI_MODEL = 'openai:gpt-env';
      process.env.OPENAI_API_KEY = ENV_KEY;
      for (const other of others) {
        const active = await service.resolveActive(other);
        expect(active).toEqual({ config: resolveLlmConfig() });
        expect(active.config.apiKey).toBe(ENV_KEY);
        expect(JSON.stringify(active.config)).not.toContain(KEY);
      }

      const own = await service.resolveActive(ANA);
      expect(own.config).toMatchObject({
        provider: 'compatible',
        model: 'ana-model',
        apiKey: KEY,
        baseUrl: A_URL,
      });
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
        ANA,
      ),
    );
    views.push(
      await service.save(
        { provider: 'openai', model: 'gpt-x', apiKey: OTHER_KEY },
        BETO,
      ),
    );
    views.push(
      await service.getView(ANA),
      await service.getView(BETO),
      await service.getView(ANA_IBERO),
      await service.getView(VISITOR),
      await service.getView(undefined),
    );
    for (const view of views) expectNoSecrets(view, fake, KEY, OTHER_KEY);
  });
});

describe('AiSettingsService.onModuleInit: settings saved for the whole installation', () => {
  const config = { getJwtConfig: () => ({ secret: 'test-secret' }) };
  const ROOT: AiRequestUser = { username: 'root', role: 'ADMIN' };
  const ROOT_SCOPE = 'user:local:root';
  let savedSecret: string | undefined;
  let fake: FakeModel;
  let service: AiSettingsService;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  /** A document as the former version saved it (sealed with the JWT secret). */
  function installationDoc(fields: Doc = {}): Doc {
    return {
      _id: 'installation-id',
      scope: 'installation',
      provider: 'openai',
      model: 'gpt-installation',
      baseUrl: null,
      apiKeySealed: sealSecret(KEY, deriveSettingsKey('test-secret')),
      apiKeyHint: KEY.slice(-4),
      maxOutputTokens: 4000,
      reasoningEffort: 'low',
      updatedBy: 'root',
      createdAt: new Date('2026-11-01T09:00:00.000Z'),
      updatedAt: new Date('2026-11-02T09:00:00.000Z'),
      __v: 0,
      deleted: false,
      deletedAt: null,
      ...fields,
    };
  }

  beforeEach(() => {
    savedSecret = process.env.AI_SETTINGS_SECRET;
    delete process.env.AI_SETTINGS_SECRET;
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    fake = new FakeModel();
    service = new AiSettingsService(
      fake as unknown as Model<AiSettings>,
      config as unknown as ConfigService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (savedSecret === undefined) delete process.env.AI_SETTINGS_SECRET;
    else process.env.AI_SETTINGS_SECRET = savedSecret;
  });

  it('moves it to the local account that saved it, then deletes it', async () => {
    const original = installationDoc();
    fake.docs = [{ ...original }];

    await service.onModuleInit();

    expect(fake.docOf('installation')).toBeNull();
    expect(fake.docs).toEqual([
      {
        scope: ROOT_SCOPE,
        provider: 'openai',
        model: 'gpt-installation',
        baseUrl: null,
        apiKeySealed: original.apiKeySealed,
        apiKeyHint: KEY.slice(-4),
        maxOutputTokens: 4000,
        reasoningEffort: 'low',
        updatedBy: 'root',
        // Set by the upsert, not copied.
        createdAt: new Date('2026-11-22T10:00:00.000Z'),
        updatedAt: new Date('2026-11-22T10:00:00.000Z'),
      },
    ]);
    expect(fake.filters).toEqual([
      { scope: 'installation' },
      { scope: ROOT_SCOPE },
      { scope: ROOT_SCOPE },
      { scope: 'installation' },
    ]);
    // The account that saved it keeps its model and its (still readable) key.
    await expect(service.resolveActiveLlmConfig(ROOT)).resolves.toMatchObject({
      provider: 'openai',
      model: 'gpt-installation',
      apiKey: KEY,
    });
    expect((await service.getView(ROOT)).source).toBe('saved');
    // One line, without values.
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    for (const value of [
      'root',
      'gpt-installation',
      KEY,
      String(original.apiKeySealed),
    ]) {
      expect(line).not.toContain(value);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('an account that already has its own settings keeps them; the document is deleted anyway', async () => {
    const own: Doc = {
      scope: ROOT_SCOPE,
      provider: 'gemini',
      model: 'own-model',
      baseUrl: null,
      apiKeySealed: null,
      updatedBy: 'root',
    };
    fake.docs = [installationDoc(), { ...own }];
    const update = jest.spyOn(fake, 'findOneAndUpdate');

    await service.onModuleInit();

    expect(fake.docs).toEqual([own]);
    expect(update).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, Doc]>([
    ['without updatedBy', { updatedBy: undefined }],
    ['with updatedBy null', { updatedBy: null }],
    ['with an empty updatedBy', { updatedBy: '' }],
    ['with a blank updatedBy', { updatedBy: '   ' }],
    ['with a non-string updatedBy', { updatedBy: 42 }],
  ])('%s it is deleted without moving it', async (_label, fields) => {
    fake.docs = [installationDoc(fields)];
    const update = jest.spyOn(fake, 'findOneAndUpdate');

    await service.onModuleInit();

    expect(fake.docs).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(fake.filters).toEqual([
      { scope: 'installation' },
      { scope: 'installation' },
    ]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('a database error is logged by its name only and the start goes on', async () => {
    jest.spyOn(fake, 'findOne').mockImplementation(() => ({
      lean: () => ({
        exec: () =>
          Promise.reject(
            new Error('connect ECONNREFUSED cluster0.example.net:27017'),
          ),
      }),
    }));

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('(Error)');
    expect(line).not.toContain('cluster0.example.net');
    expect(log).not.toHaveBeenCalled();
  });

  it('a failed copy keeps the document for the next start (the key is not lost)', async () => {
    fake.docs = [installationDoc()];
    jest.spyOn(fake, 'findOneAndUpdate').mockImplementation(() => ({
      lean: () => ({
        exec: () => Promise.reject(new Error('write failed')),
      }),
    }));

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    expect(fake.docOf('installation')).not.toBeNull();
    expect(fake.docOf(ROOT_SCOPE)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  it('without such a document nothing else happens, and it runs once per process', async () => {
    await service.onModuleInit();
    expect(fake.filters).toEqual([{ scope: 'installation' }]);

    // Neither a second call nor a second instance on the same model asks again.
    fake.docs = [installationDoc()];
    await service.onModuleInit();
    await new AiSettingsService(
      fake as unknown as Model<AiSettings>,
      config as unknown as ConfigService,
    ).onModuleInit();
    expect(fake.filters).toEqual([{ scope: 'installation' }]);
    expect(fake.docs).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
