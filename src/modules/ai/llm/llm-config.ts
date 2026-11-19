import type { LlmConfig, LlmProviderName, LlmToolChoice } from './llm.types';

const DEFAULT_MODEL = 'anthropic:claude-sonnet-4-6';
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

const DEFAULT_MAX_OUTPUT_TOKENS: Record<LlmProviderName, number> = {
  anthropic: 1400,
  openai: 8000,
  compatible: 4096,
};

/**
 * Above this, @anthropic-ai/sdk refuses a request that does not stream
 * (60 min x tokens / 128000 must stay within 10 min), before sending it.
 */
const ANTHROPIC_MAX_TOKENS = 21333;

const PROVIDERS: readonly LlmProviderName[] = [
  'anthropic',
  'openai',
  'compatible',
];

/** Trimmed value, or undefined when unset, empty or whitespace-only. */
function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function requireKey(env: NodeJS.ProcessEnv, name: string): string {
  const value = read(env, name);
  if (!value) throw new Error(`${name} environment variable is not set`);
  return value;
}

function httpUrl(value: string, name: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(`${name} must be an http or https URL`);
  }
  // fetch refuses such URLs and its error would echo them, password included.
  if (url.username || url.password) {
    throw new Error(`${name} must not contain credentials`);
  }
  return value;
}

function parseModel(value: string): {
  provider: LlmProviderName;
  model: string;
} {
  const colon = value.indexOf(':');
  const provider =
    colon === -1 ? '' : value.slice(0, colon).trim().toLowerCase();
  const model = colon === -1 ? '' : value.slice(colon + 1).trim();
  if (!PROVIDERS.includes(provider as LlmProviderName) || !model) {
    throw new Error(
      'AI_MODEL must look like "<provider>:<model>" with provider anthropic, openai or compatible',
    );
  }
  return { provider: provider as LlmProviderName, model };
}

/** Reads the AI configuration from the environment (on every request). */
export function resolveLlmConfig(
  env: NodeJS.ProcessEnv = process.env,
): LlmConfig {
  const { provider, model } = parseModel(
    read(env, 'AI_MODEL') ?? DEFAULT_MODEL,
  );

  let apiKey: string | undefined;
  let baseUrl: string | undefined;
  if (provider === 'anthropic') {
    apiKey = requireKey(env, 'ANTHROPIC_API_KEY');
  } else if (provider === 'openai') {
    apiKey = requireKey(env, 'OPENAI_API_KEY');
    baseUrl = httpUrl(
      read(env, 'OPENAI_BASE_URL') ?? DEFAULT_OPENAI_BASE_URL,
      'OPENAI_BASE_URL',
    );
  } else {
    const rawBaseUrl = read(env, 'AI_BASE_URL');
    if (!rawBaseUrl) {
      throw new Error('AI_BASE_URL environment variable is not set');
    }
    baseUrl = httpUrl(rawBaseUrl, 'AI_BASE_URL');
    apiKey = read(env, 'AI_API_KEY');
  }

  let maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS[provider];
  const rawMax = read(env, 'AI_MAX_OUTPUT_TOKENS');
  if (rawMax !== undefined) {
    maxOutputTokens = Number(rawMax);
    if (
      !/^\d+$/.test(rawMax) ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens <= 0
    ) {
      throw new Error('AI_MAX_OUTPUT_TOKENS must be a positive integer');
    }
    if (provider === 'anthropic' && maxOutputTokens > ANTHROPIC_MAX_TOKENS) {
      throw new Error(
        `AI_MAX_OUTPUT_TOKENS must be at most ${ANTHROPIC_MAX_TOKENS} with the anthropic provider`,
      );
    }
  }

  const rawToolChoice = (read(env, 'AI_TOOL_CHOICE') ?? 'forced').toLowerCase();
  if (rawToolChoice !== 'forced' && rawToolChoice !== 'auto') {
    throw new Error('AI_TOOL_CHOICE must be "forced" or "auto"');
  }
  const toolChoice: LlmToolChoice = rawToolChoice;

  let reasoningEffort: string | undefined;
  if (provider === 'openai') {
    reasoningEffort = read(env, 'AI_REASONING_EFFORT');
    if (reasoningEffort !== undefined && !/^[a-z]+$/.test(reasoningEffort)) {
      throw new Error('AI_REASONING_EFFORT must be a lowercase word');
    }
  }

  const config: LlmConfig = { provider, model, maxOutputTokens, toolChoice };
  if (apiKey !== undefined) config.apiKey = apiKey;
  if (baseUrl !== undefined) config.baseUrl = baseUrl;
  if (reasoningEffort !== undefined) config.reasoningEffort = reasoningEffort;
  return config;
}
