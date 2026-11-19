import { resolveLlmConfig } from './llm-config';

const MODEL_ERROR =
  'AI_MODEL must look like "<provider>:<model>" with provider anthropic, openai or compatible';

describe('resolveLlmConfig', () => {
  describe('defaults', () => {
    it('defaults to Anthropic claude-sonnet-4-6, 1400 tokens, forced tool choice', () => {
      expect(resolveLlmConfig({ ANTHROPIC_API_KEY: 'test-key' })).toEqual({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        maxOutputTokens: 1400,
        toolChoice: 'forced',
        apiKey: 'test-key',
      });
    });

    it('has no extra keys on the default path', () => {
      const config = resolveLlmConfig({ ANTHROPIC_API_KEY: 'test-key' });
      expect(Object.keys(config).sort()).toEqual(
        ['apiKey', 'maxOutputTokens', 'model', 'provider', 'toolChoice'].sort(),
      );
    });

    it('reads process.env when no argument is given', () => {
      const saved = {
        AI_MODEL: process.env.AI_MODEL,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
        AI_MAX_OUTPUT_TOKENS: process.env.AI_MAX_OUTPUT_TOKENS,
        AI_TOOL_CHOICE: process.env.AI_TOOL_CHOICE,
        AI_REASONING_EFFORT: process.env.AI_REASONING_EFFORT,
      };
      try {
        process.env.AI_MODEL = 'openai:env-model';
        process.env.OPENAI_API_KEY = 'env-key';
        delete process.env.OPENAI_BASE_URL;
        delete process.env.AI_MAX_OUTPUT_TOKENS;
        delete process.env.AI_TOOL_CHOICE;
        delete process.env.AI_REASONING_EFFORT;
        expect(resolveLlmConfig()).toEqual({
          provider: 'openai',
          model: 'env-model',
          maxOutputTokens: 8000,
          toolChoice: 'forced',
          apiKey: 'env-key',
          baseUrl: 'https://api.openai.com/v1',
        });
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  });

  describe('AI_MODEL', () => {
    it('openai defaults: 8000 tokens and the public base URL', () => {
      expect(
        resolveLlmConfig({
          AI_MODEL: 'openai:some-model',
          OPENAI_API_KEY: 'k',
        }),
      ).toEqual({
        provider: 'openai',
        model: 'some-model',
        maxOutputTokens: 8000,
        toolChoice: 'forced',
        apiKey: 'k',
        baseUrl: 'https://api.openai.com/v1',
      });
    });

    it('compatible defaults: 4096 tokens, base URL required, key optional', () => {
      expect(
        resolveLlmConfig({
          AI_MODEL: 'compatible:some-model',
          AI_BASE_URL: 'http://localhost:11434/v1',
        }),
      ).toEqual({
        provider: 'compatible',
        model: 'some-model',
        maxOutputTokens: 4096,
        toolChoice: 'forced',
        baseUrl: 'http://localhost:11434/v1',
      });
    });

    it('compatible uses AI_API_KEY when set', () => {
      const config = resolveLlmConfig({
        AI_MODEL: 'compatible:m',
        AI_BASE_URL: 'https://api.example.test/v1',
        AI_API_KEY: 'compat-key',
      });
      expect(config.apiKey).toBe('compat-key');
    });

    it('anthropic with an explicit model', () => {
      const config = resolveLlmConfig({
        AI_MODEL: 'anthropic:other-claude',
        ANTHROPIC_API_KEY: 'k',
      });
      expect(config.provider).toBe('anthropic');
      expect(config.model).toBe('other-claude');
      expect(config.maxOutputTokens).toBe(1400);
    });

    it('splits on the FIRST colon so model ids may contain colons and slashes', () => {
      const env = { AI_BASE_URL: 'http://localhost:11434/v1' };
      expect(
        resolveLlmConfig({ ...env, AI_MODEL: 'compatible:llama3.2:latest' })
          .model,
      ).toBe('llama3.2:latest');
      expect(
        resolveLlmConfig({ ...env, AI_MODEL: 'compatible:openai/gpt-oss-120b' })
          .model,
      ).toBe('openai/gpt-oss-120b');
      expect(
        resolveLlmConfig({ ...env, AI_MODEL: 'compatible:org/model:free' })
          .model,
      ).toBe('org/model:free');
    });

    it('trims the value and both of its parts', () => {
      const config = resolveLlmConfig({
        AI_MODEL: '  openai : spaced-model  ',
        OPENAI_API_KEY: '  k  ',
      });
      expect(config.provider).toBe('openai');
      expect(config.model).toBe('spaced-model');
      expect(config.apiKey).toBe('k');
    });

    it('a blank AI_MODEL counts as unset', () => {
      expect(
        resolveLlmConfig({ AI_MODEL: '   ', ANTHROPIC_API_KEY: 'k' }).model,
      ).toBe('claude-sonnet-4-6');
    });

    it('the provider name is case-insensitive; the model keeps its case', () => {
      const keys = {
        ANTHROPIC_API_KEY: 'k',
        OPENAI_API_KEY: 'k',
        AI_BASE_URL: 'http://localhost:11434/v1',
      };
      expect(resolveLlmConfig({ ...keys, AI_MODEL: 'OpenAI:GPT-X' })).toEqual(
        expect.objectContaining({ provider: 'openai', model: 'GPT-X' }),
      );
      expect(
        resolveLlmConfig({ ...keys, AI_MODEL: 'ANTHROPIC:claude-sonnet-4-6' }),
      ).toEqual(
        expect.objectContaining({
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          maxOutputTokens: 1400,
        }),
      );
      expect(
        resolveLlmConfig({ ...keys, AI_MODEL: 'Compatible:Llama3.2:Latest' }),
      ).toEqual(
        expect.objectContaining({
          provider: 'compatible',
          model: 'Llama3.2:Latest',
        }),
      );
    });

    it.each([
      'gpt-5',
      'google:gemini',
      'Google:some-model',
      ':some-model',
      'openai:',
      'openai:   ',
      'anthropic',
    ])('rejects %p', (value) => {
      expect(() =>
        resolveLlmConfig({
          AI_MODEL: value,
          ANTHROPIC_API_KEY: 'k',
          OPENAI_API_KEY: 'k',
        }),
      ).toThrow(new Error(MODEL_ERROR));
    });
  });

  describe('keys and base URLs', () => {
    it('anthropic requires ANTHROPIC_API_KEY (missing or blank)', () => {
      const message = 'ANTHROPIC_API_KEY environment variable is not set';
      expect(() => resolveLlmConfig({})).toThrow(new Error(message));
      expect(() => resolveLlmConfig({ ANTHROPIC_API_KEY: '  ' })).toThrow(
        new Error(message),
      );
    });

    it('anthropic does not accept the other providers keys', () => {
      expect(() =>
        resolveLlmConfig({ OPENAI_API_KEY: 'k', AI_API_KEY: 'k' }),
      ).toThrow('ANTHROPIC_API_KEY environment variable is not set');
    });

    it('openai requires OPENAI_API_KEY (missing or blank) and ignores the others', () => {
      const message = 'OPENAI_API_KEY environment variable is not set';
      expect(() =>
        resolveLlmConfig({
          AI_MODEL: 'openai:m',
          ANTHROPIC_API_KEY: 'k',
          AI_API_KEY: 'k',
        }),
      ).toThrow(new Error(message));
      expect(() =>
        resolveLlmConfig({ AI_MODEL: 'openai:m', OPENAI_API_KEY: '' }),
      ).toThrow(new Error(message));
    });

    it('openai uses OPENAI_BASE_URL when set, trimmed', () => {
      expect(
        resolveLlmConfig({
          AI_MODEL: 'openai:m',
          OPENAI_API_KEY: 'k',
          OPENAI_BASE_URL: ' https://proxy.example.test/v1/ ',
        }).baseUrl,
      ).toBe('https://proxy.example.test/v1/');
    });

    it('openai: a blank OPENAI_BASE_URL falls back to the default', () => {
      expect(
        resolveLlmConfig({
          AI_MODEL: 'openai:m',
          OPENAI_API_KEY: 'k',
          OPENAI_BASE_URL: ' ',
        }).baseUrl,
      ).toBe('https://api.openai.com/v1');
    });

    it.each(['ftp://example.test/v1', 'not a url', 'api.openai.com/v1'])(
      'openai rejects OPENAI_BASE_URL %p',
      (value) => {
        expect(() =>
          resolveLlmConfig({
            AI_MODEL: 'openai:m',
            OPENAI_API_KEY: 'k',
            OPENAI_BASE_URL: value,
          }),
        ).toThrow(new Error('OPENAI_BASE_URL must be an http or https URL'));
      },
    );

    it('compatible requires AI_BASE_URL (missing or blank)', () => {
      const message = 'AI_BASE_URL environment variable is not set';
      expect(() =>
        resolveLlmConfig({ AI_MODEL: 'compatible:m', AI_API_KEY: 'k' }),
      ).toThrow(new Error(message));
      expect(() =>
        resolveLlmConfig({ AI_MODEL: 'compatible:m', AI_BASE_URL: '   ' }),
      ).toThrow(new Error(message));
    });

    it.each(['file:///etc/passwd', 'javascript:alert(1)', 'localhost:11434'])(
      'compatible rejects AI_BASE_URL %p',
      (value) => {
        expect(() =>
          resolveLlmConfig({ AI_MODEL: 'compatible:m', AI_BASE_URL: value }),
        ).toThrow(new Error('AI_BASE_URL must be an http or https URL'));
      },
    );

    it.each([
      ['AI_BASE_URL', 'compatible:m', {}, 'https://user:S3cret@llm.example/v1'],
      ['AI_BASE_URL', 'compatible:m', {}, 'http://onlyuser@localhost:11434/v1'],
      [
        'OPENAI_BASE_URL',
        'openai:m',
        { OPENAI_API_KEY: 'k' },
        'https://u:P4ss@api.example/v1',
      ],
    ])('%s with credentials in it is rejected', (name, model, extra, value) => {
      let message = '';
      try {
        resolveLlmConfig({ ...extra, AI_MODEL: model, [name]: value });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toBe(`${name} must not contain credentials`);
    });

    it('compatible: a blank AI_API_KEY counts as unset', () => {
      const config = resolveLlmConfig({
        AI_MODEL: 'compatible:m',
        AI_BASE_URL: 'http://localhost:11434/v1',
        AI_API_KEY: '  ',
      });
      expect(config).not.toHaveProperty('apiKey');
    });

    it('compatible does not use OPENAI_API_KEY or ANTHROPIC_API_KEY', () => {
      const config = resolveLlmConfig({
        AI_MODEL: 'compatible:m',
        AI_BASE_URL: 'http://localhost:11434/v1',
        OPENAI_API_KEY: 'openai-key',
        ANTHROPIC_API_KEY: 'anthropic-key',
      });
      expect(config).not.toHaveProperty('apiKey');
    });

    it('a base URL of another provider is not validated', () => {
      expect(() =>
        resolveLlmConfig({
          ANTHROPIC_API_KEY: 'k',
          OPENAI_BASE_URL: 'nonsense',
          AI_BASE_URL: 'nonsense',
        }),
      ).not.toThrow();
    });
  });

  describe('AI_MAX_OUTPUT_TOKENS', () => {
    it.each([
      ['anthropic:m', { ANTHROPIC_API_KEY: 'k' }],
      ['openai:m', { OPENAI_API_KEY: 'k' }],
      ['compatible:m', { AI_BASE_URL: 'http://localhost:1/v1' }],
    ])('overrides the default for %s', (model, extra) => {
      expect(
        resolveLlmConfig({
          ...extra,
          AI_MODEL: model,
          AI_MAX_OUTPUT_TOKENS: ' 2048 ',
        }).maxOutputTokens,
      ).toBe(2048);
    });

    it('a blank value counts as unset', () => {
      expect(
        resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_MAX_OUTPUT_TOKENS: ' ' })
          .maxOutputTokens,
      ).toBe(1400);
    });

    it.each(['0', '-5', '1.5', '1e3', 'abc', '12abc', '99999999999999999999'])(
      'rejects %p',
      (value) => {
        expect(() =>
          resolveLlmConfig({
            ANTHROPIC_API_KEY: 'k',
            AI_MAX_OUTPUT_TOKENS: value,
          }),
        ).toThrow(new Error('AI_MAX_OUTPUT_TOKENS must be a positive integer'));
      },
    );

    // The SDK refuses a request that does not stream above 21333 tokens.
    it('anthropic accepts at most 21333', () => {
      expect(
        resolveLlmConfig({
          ANTHROPIC_API_KEY: 'k',
          AI_MAX_OUTPUT_TOKENS: '21333',
        }).maxOutputTokens,
      ).toBe(21333);
      for (const value of ['21334', '32000']) {
        expect(() =>
          resolveLlmConfig({
            ANTHROPIC_API_KEY: 'k',
            AI_MAX_OUTPUT_TOKENS: value,
          }),
        ).toThrow(
          new Error(
            'AI_MAX_OUTPUT_TOKENS must be at most 21333 with the anthropic provider',
          ),
        );
      }
    });

    it.each([
      ['openai:m', { OPENAI_API_KEY: 'k' }],
      ['compatible:m', { AI_BASE_URL: 'http://localhost:1/v1' }],
    ])('%s has no such upper limit', (model, extra) => {
      expect(
        resolveLlmConfig({
          ...extra,
          AI_MODEL: model,
          AI_MAX_OUTPUT_TOKENS: '32000',
        }).maxOutputTokens,
      ).toBe(32000);
    });
  });

  describe('AI_TOOL_CHOICE', () => {
    it.each(['forced', 'auto', ' auto '])('accepts %p', (value) => {
      expect(
        resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_TOOL_CHOICE: value })
          .toolChoice,
      ).toBe(value.trim());
    });

    it.each([
      ['Auto', 'auto'],
      ['AUTO', 'auto'],
      ['FORCED', 'forced'],
      [' Forced ', 'forced'],
    ])('is case-insensitive: %p gives %p', (value, expected) => {
      expect(
        resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_TOOL_CHOICE: value })
          .toolChoice,
      ).toBe(expected);
    });

    it('a blank value counts as unset', () => {
      expect(
        resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_TOOL_CHOICE: '' })
          .toolChoice,
      ).toBe('forced');
    });

    it.each(['required', 'Required', 'none', 'tool'])('rejects %p', (value) => {
      expect(() =>
        resolveLlmConfig({ ANTHROPIC_API_KEY: 'k', AI_TOOL_CHOICE: value }),
      ).toThrow(new Error('AI_TOOL_CHOICE must be "forced" or "auto"'));
    });
  });

  describe('AI_REASONING_EFFORT', () => {
    const openai = { AI_MODEL: 'openai:m', OPENAI_API_KEY: 'k' };

    it('is passed to openai, trimmed', () => {
      expect(
        resolveLlmConfig({ ...openai, AI_REASONING_EFFORT: ' low ' })
          .reasoningEffort,
      ).toBe('low');
    });

    it('is absent when unset or blank', () => {
      expect(resolveLlmConfig(openai)).not.toHaveProperty('reasoningEffort');
      expect(
        resolveLlmConfig({ ...openai, AI_REASONING_EFFORT: '  ' }),
      ).not.toHaveProperty('reasoningEffort');
    });

    it.each(['Low', 'very-low', 'low medium', '1', 'low;'])(
      'openai rejects %p',
      (value) => {
        expect(() =>
          resolveLlmConfig({ ...openai, AI_REASONING_EFFORT: value }),
        ).toThrow(new Error('AI_REASONING_EFFORT must be a lowercase word'));
      },
    );

    it('is ignored (not sent, not validated) for anthropic and compatible', () => {
      expect(
        resolveLlmConfig({
          ANTHROPIC_API_KEY: 'k',
          AI_REASONING_EFFORT: 'Not A Word',
        }),
      ).not.toHaveProperty('reasoningEffort');
      expect(
        resolveLlmConfig({
          AI_MODEL: 'compatible:m',
          AI_BASE_URL: 'http://localhost:1/v1',
          AI_REASONING_EFFORT: 'low',
        }),
      ).not.toHaveProperty('reasoningEffort');
    });
  });

  it('never puts a key in an error message', () => {
    const secret = 'sk-secret-should-not-leak';
    const envs = [
      { AI_MODEL: 'bad', ANTHROPIC_API_KEY: secret },
      { AI_MODEL: 'openai:m', OPENAI_API_KEY: secret, OPENAI_BASE_URL: 'x' },
      { ANTHROPIC_API_KEY: secret, AI_MAX_OUTPUT_TOKENS: secret },
    ];
    for (const env of envs) {
      let message = '';
      try {
        resolveLlmConfig(env);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(secret);
    }
  });
});
