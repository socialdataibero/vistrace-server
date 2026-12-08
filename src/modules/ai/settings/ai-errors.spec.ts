import { LlmHttpError } from '../llm/llm.types';
import {
  ACCOUNT_NOT_CONFIGURED_MESSAGE,
  AiChatErrorCode,
  classifyChatError,
  typedAddressChatMessage,
} from './ai-errors';
import { AddressError } from './safe-base-url';

function named(name: string, message = 'x', code?: string): Error {
  const err = new Error(message) as Error & { code?: string };
  err.name = name;
  if (code !== undefined) err.code = code;
  return err;
}

function http(status: number, detail: string): LlmHttpError {
  return new LlmHttpError(
    `AI provider API error ${status}: ${detail}`,
    status,
    'compatible',
  );
}

describe('classifyChatError', () => {
  it('maps SecretUnreadableError to ai_key_unreadable', () => {
    expect(classifyChatError(named('SecretUnreadableError'))).toBe(
      'ai_key_unreadable',
    );
  });

  it('maps AddressError by its code', () => {
    expect(classifyChatError(named('AddressError', 'x', 'unreachable'))).toBe(
      'ai_unreachable',
    );
    expect(
      classifyChatError(named('AddressError', 'x', 'blocked_address')),
    ).toBe('ai_blocked_address');
    expect(
      classifyChatError(named('AddressError', 'x', 'invalid_address')),
    ).toBe('ai_blocked_address');
  });

  it.each<[number, string, AiChatErrorCode | undefined]>([
    [401, 'invalid x-api-key', 'ai_invalid_key'],
    [403, 'region not supported', 'ai_no_access'],
    [402, 'billing_error', 'ai_quota'],
    [429, 'You exceeded your current quota', 'ai_quota'],
    [429, 'enforced spend limit reached', 'ai_quota'],
    [429, 'Rate limit reached', 'ai_rate_limited'],
    [404, 'The requested resource could not be found.', 'ai_model_not_found'],
    [
      400,
      'Your credit balance is too low to access the Anthropic API.',
      'ai_quota',
    ],
    [400, 'billing issue', 'ai_quota'],
    [400, 'API key not valid. Please pass a valid API key.', 'ai_invalid_key'],
    [422, 'invalid api_key', 'ai_invalid_key'],
    [
      400,
      'registry.ollama.ai/library/gemma does not support tools',
      'ai_tools_unsupported',
    ],
    [400, 'Tools are not supported for this model', 'ai_tools_unsupported'],
    [400, 'tool use is not supported', 'ai_tools_unsupported'],
    [422, 'function calling is not supported', 'ai_tools_unsupported'],
    [
      400,
      'tool_choice: type "tool" and "any" are not supported for this model.',
      'ai_tools_unsupported',
    ],
    [400, "model 'llama9' not found", 'ai_model_not_found'],
    [400, 'The model `gpt-x` does not exist', 'ai_model_not_found'],
    [422, 'Unknown model: foo', 'ai_model_not_found'],
    [400, 'something else entirely', undefined],
    [500, 'internal error', undefined],
  ])('maps LlmHttpError %i "%s" to %s', (status, detail, code) => {
    expect(classifyChatError(http(status, detail))).toBe(code);
  });

  it('does not apply the plain-message rules to an HTTP error', () => {
    expect(
      classifyChatError(http(500, 'did not answer within')),
    ).toBeUndefined();
  });

  it.each<[string, AiChatErrorCode]>([
    ['No assistant model is configured for this account', 'ai_not_configured'],
    ['ANTHROPIC_API_KEY environment variable is not set', 'ai_not_configured'],
    ['AI_BASE_URL must be an http or https URL', 'ai_not_configured'],
    ['AI_MAX_OUTPUT_TOKENS must be a positive integer', 'ai_not_configured'],
    ['Could not reach the AI provider API: ECONNREFUSED', 'ai_unreachable'],
    [
      `Could not reach the AI provider API: ${new AddressError('blocked_address').message}`,
      'ai_blocked_address',
    ],
    ['The OpenAI API did not answer within 120 seconds', 'ai_timeout'],
    [
      'The model reached AI_MAX_OUTPUT_TOKENS (4096) before returning the plan.',
      'ai_truncated',
    ],
  ])('maps the plain error "%s" to %s', (message, code) => {
    expect(classifyChatError(new Error(message))).toBe(code);
  });

  it('the account rule matches its exact message only', () => {
    expect(ACCOUNT_NOT_CONFIGURED_MESSAGE).toBe(
      'No assistant model is configured for this account',
    );
    for (const message of [
      `Proxy said: ${ACCOUNT_NOT_CONFIGURED_MESSAGE}`,
      `${ACCOUNT_NOT_CONFIGURED_MESSAGE}.`,
      ACCOUNT_NOT_CONFIGURED_MESSAGE.toLowerCase(),
    ]) {
      expect(classifyChatError(new Error(message))).toBeUndefined();
    }
    // A provider's HTTP error that repeats it is not "not configured".
    expect(
      classifyChatError(
        new LlmHttpError(ACCOUNT_NOT_CONFIGURED_MESSAGE, 500, 'compatible'),
      ),
    ).toBeUndefined();
  });

  it('returns undefined for an unknown error', () => {
    expect(
      classifyChatError(new Error('Something unexpected')),
    ).toBeUndefined();
  });

  it('returns undefined for a non-Error value', () => {
    expect(
      classifyChatError('environment variable is not set'),
    ).toBeUndefined();
    expect(classifyChatError(undefined)).toBeUndefined();
    expect(classifyChatError(42)).toBeUndefined();
  });
});

describe('typedAddressChatMessage', () => {
  it('an HTTP error keeps only the status, never the body', () => {
    const err = http(404, '<html>internal admin page</html>');
    expect(typedAddressChatMessage(err, classifyChatError(err))).toBe(
      'AI provider API error 404',
    );
  });

  it('a network error never carries the address or port', () => {
    const err = new Error(
      'Could not reach the AI provider API: connect ECONNREFUSED 10.8.0.5:8080',
    );
    expect(typedAddressChatMessage(err, classifyChatError(err))).toBe(
      'Could not reach the AI provider API',
    );
  });

  it('a refused address keeps the fixed blocked text', () => {
    const blocked = new AddressError('blocked_address').message;
    const err = new Error(`Could not reach the AI provider API: ${blocked}`);
    expect(typedAddressChatMessage(err, classifyChatError(err))).toBe(blocked);
  });

  it('the fixed texts of the chat code are kept', () => {
    const err = new Error(
      'The AI provider API did not answer within 120 seconds',
    );
    expect(typedAddressChatMessage(err, classifyChatError(err))).toBe(
      err.message,
    );
  });
});
