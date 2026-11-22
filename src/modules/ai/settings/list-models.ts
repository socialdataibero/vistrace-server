// Lists the models a provider offers; used to test a connection and key.
import { isRecord } from '../llm/llm-http';
import { AI_PROVIDERS, AiProviderId } from './ai-providers';
import {
  getJson,
  GetJsonResult,
  ProviderNetworkError,
  redactSecret,
} from './provider-http';

export type TestErrorCode =
  | 'invalid_key'
  | 'forbidden'
  | 'quota'
  | 'rate_limited'
  | 'not_found'
  | 'unreachable'
  | 'timeout'
  | 'bad_response'
  | 'provider_error';

const TEST_ERROR_MESSAGES: Record<TestErrorCode, string> = {
  invalid_key: 'The provider rejected the API key',
  forbidden: 'The API key has no access to this resource',
  quota: 'The account has no quota or credit left',
  rate_limited: 'The provider is limiting requests; try again later',
  not_found: 'The provider has no models endpoint at this address',
  unreachable: 'Could not reach the provider',
  timeout: 'The provider did not answer in time',
  bad_response: 'The provider returned a response that could not be read',
  provider_error: 'The provider returned an error',
};

/** A connection test failed in an expected way. Messages never carry the key. */
export class ProviderTestError extends Error {
  readonly code: TestErrorCode;
  readonly status?: number;
  readonly detail?: string;

  constructor(code: TestErrorCode, status?: number, detail?: string) {
    super(TEST_ERROR_MESSAGES[code]);
    this.name = 'ProviderTestError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export interface ListedModel {
  id: string;
  label: string;
}

export interface ListModelsInput {
  provider: AiProviderId;
  baseUrl: string;
  apiKey?: string;
}

const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_MAX_PAGES = 5;
const MAX_MODELS = 500;
const MAX_DETAIL = 200;

const OPENAI_EXCLUDED =
  /embedding|image|realtime|live|transcribe|whisper|tts|audio|moderation|dall-e|sora/i;
const GEMINI_EXCLUDED = /embedding|imagen|image|veo|tts|audio|aqa|live/i;
const QUOTA_TEXT = /quota|credit|billing|spend/i;
const API_KEY_TEXT = /api[ _-]?key/i;

interface ParsedItem {
  id: string;
  item: Record<string, unknown>;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** The items of `{ data: [...] }`, a bare array or `{ models: [...] }`. */
function itemsOf(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (isRecord(body)) {
    if (Array.isArray(body.data)) return body.data;
    if (Array.isArray(body.models)) return body.models;
  }
  return null;
}

function idOf(item: Record<string, unknown>): string | null {
  if (nonEmptyString(item.id)) return item.id;
  if (nonEmptyString(item.name)) return item.name;
  return null;
}

/** The provider's own error message, or undefined. */
function providerMessage(body: unknown): string | undefined {
  const first: unknown = Array.isArray(body) ? body[0] : body;
  if (!isRecord(first)) return undefined;
  const { error, message } = first;
  if (isRecord(error) && nonEmptyString(error.message)) return error.message;
  if (nonEmptyString(error)) return error;
  if (nonEmptyString(message)) return message;
  return undefined;
}

function errorCodeFor(status: number, rawText: string): TestErrorCode {
  if (status === 401) return 'invalid_key';
  if (status === 403) return 'forbidden';
  if (status === 402) return 'quota';
  if (status === 429)
    return QUOTA_TEXT.test(rawText) ? 'quota' : 'rate_limited';
  if (status === 404) return 'not_found';
  if (status === 400 && API_KEY_TEXT.test(rawText)) return 'invalid_key';
  return 'provider_error';
}

function httpError(input: ListModelsInput, result: GetJsonResult): Error {
  const code = errorCodeFor(result.status, result.rawText);
  // Only reflect the body of the well-known providers, never of a server at
  // an address typed by the user.
  let detail: string | undefined;
  if (AI_PROVIDERS[input.provider].fixedBaseUrl) {
    const message = providerMessage(result.body);
    if (message) {
      detail = redactSecret(message, input.apiKey).slice(0, MAX_DETAIL);
    }
  }
  return new ProviderTestError(code, result.status, detail);
}

function networkError(err: unknown): Error {
  if (err instanceof ProviderNetworkError) {
    return new ProviderTestError(err.kind);
  }
  return err instanceof Error ? err : new Error('Unknown error');
}

async function fetchPage(
  input: ListModelsInput,
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<{ items: unknown[]; body: unknown }> {
  let result: GetJsonResult;
  try {
    result = await getJson({ fetchImpl, url, headers });
  } catch (err) {
    throw networkError(err);
  }
  if (!result.ok) throw httpError(input, result);
  const items = itemsOf(result.body);
  if (!items) throw new ProviderTestError('bad_response', result.status);
  return { items, body: result.body };
}

async function fetchAnthropicItems(
  input: ListModelsInput,
  fetchImpl: typeof fetch,
): Promise<unknown[]> {
  const headers: Record<string, string> = {
    'anthropic-version': ANTHROPIC_VERSION,
  };
  if (input.apiKey) headers['x-api-key'] = input.apiKey;

  const firstUrl = `${input.baseUrl}/models?limit=1000`;
  const items: unknown[] = [];
  let url = firstUrl;
  for (let page = 0; page < ANTHROPIC_MAX_PAGES; page++) {
    const { items: pageItems, body } = await fetchPage(
      input,
      url,
      headers,
      fetchImpl,
    );
    items.push(...pageItems);
    if (
      !isRecord(body) ||
      body.has_more !== true ||
      typeof body.last_id !== 'string'
    ) {
      break;
    }
    url = `${firstUrl}&after_id=${encodeURIComponent(body.last_id)}`;
  }
  return items;
}

async function fetchBearerItems(
  input: ListModelsInput,
  fetchImpl: typeof fetch,
): Promise<unknown[]> {
  const headers: Record<string, string> = {};
  if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;
  const { items } = await fetchPage(
    input,
    `${input.baseUrl}/models`,
    headers,
    fetchImpl,
  );
  return items;
}

/**
 * Items with an id, deduplicated by id (first wins), in the order received.
 * An id that contains the key is dropped: a server echoing it must not get
 * the key into the list.
 */
function parseItems(
  items: unknown[],
  apiKey: string | undefined,
): ParsedItem[] {
  const seen = new Set<string>();
  const parsed: ParsedItem[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = idOf(item);
    if (id === null || seen.has(id)) continue;
    if (apiKey && id.includes(apiKey)) continue;
    seen.add(id);
    parsed.push({ id, item });
  }
  return parsed;
}

function anthropicModels(
  parsed: ParsedItem[],
  apiKey: string | undefined,
): ListedModel[] {
  return parsed.map(({ id, item }) => ({
    id,
    label: nonEmptyString(item.display_name)
      ? redactSecret(item.display_name, apiKey)
      : id,
  }));
}

function openAiModels(parsed: ParsedItem[]): ListedModel[] {
  const kept = parsed.filter(({ id }) => !OPENAI_EXCLUDED.test(id));
  const allDated = kept.every(
    ({ item }) =>
      typeof item.created === 'number' && Number.isFinite(item.created),
  );
  if (allDated) {
    // Array.prototype.sort is stable, so equal dates keep their order.
    kept.sort(
      (a, b) => (b.item.created as number) - (a.item.created as number),
    );
  }
  return kept.map(({ id }) => ({ id, label: id }));
}

function geminiModels(parsed: ParsedItem[]): ListedModel[] {
  return parsed
    .filter(({ id }) => !GEMINI_EXCLUDED.test(id))
    .map(({ id }) => ({ id, label: id.replace(/^models\//, '') }));
}

/**
 * Lists the provider's models. Throws ProviderTestError for every expected
 * failure; the API key never appears in its message or detail.
 */
export async function listProviderModels(
  input: ListModelsInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ListedModel[]> {
  const isAnthropic = input.provider === 'anthropic';
  const items = isAnthropic
    ? await fetchAnthropicItems(input, fetchImpl)
    : await fetchBearerItems(input, fetchImpl);
  const parsed = parseItems(items, input.apiKey);

  let models: ListedModel[];
  if (isAnthropic) models = anthropicModels(parsed, input.apiKey);
  else if (input.provider === 'openai') models = openAiModels(parsed);
  else if (input.provider === 'gemini') models = geminiModels(parsed);
  else models = parsed.map(({ id }) => ({ id, label: id }));

  return models.slice(0, MAX_MODELS);
}
