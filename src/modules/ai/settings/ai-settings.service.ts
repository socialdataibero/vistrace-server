// Reads and writes the assistant settings saved from the application, and
// turns them into the LlmConfig the chat uses.
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '../../../shared/config/config.service';
import { resolveLlmConfig } from '../llm/llm-config';
import type { LlmConfig, LlmProviderName } from '../llm/llm.types';
import {
  AI_PROVIDERS,
  AiProviderId,
  AiProviderPreset,
  isAiProviderId,
} from './ai-providers';
import { SaveAiSettingsDto, TestAiConnectionDto } from './ai-settings.dto';
import { AI_SETTINGS_SCOPE, AiSettings } from './ai-settings.schema';
import {
  ListedModel,
  listProviderModels,
  ProviderTestError,
} from './list-models';
import { createPinnedFetch } from './pinned-fetch';
import { redactSecret } from './provider-http';
import {
  AddressError,
  assertAllowedAddress,
  normalizeBaseUrl,
  privateHostsAllowed,
} from './safe-base-url';
import {
  deriveSettingsKey,
  openSecret,
  sealSecret,
  SecretUnreadableError,
} from './secret-box';

export interface AiSettingsView {
  canEdit: boolean;
  source: 'saved' | 'env' | 'none';
  /** What the chat will use; provider is an AiProviderId (saved) or a connector name (env). */
  active: { provider: string; model: string } | null;
  privateHostsAllowed: boolean;
  saved: null | {
    provider: AiProviderId;
    model: string;
    baseUrl: string | null;
    hasKey: boolean;
    keyHint: string | null;
    keyReadable: boolean;
    maxOutputTokens: number | null;
    reasoningEffort: string | null;
    updatedAt: string | null;
    updatedBy: string | null;
  };
}

export type AiTestResult =
  | { ok: true; models: ListedModel[] }
  | { ok: false; code: string; status?: number; detail?: string };

/** The chat configuration plus, for typed addresses, the fetch to use. */
export interface ActiveLlmSettings {
  config: LlmConfig;
  /** Pinned fetch for editable addresses; undefined uses the global fetch. */
  fetchImpl?: typeof fetch;
}

type SettingsDoc = AiSettings & { updatedAt?: Date | string | null };

const DEFAULT_MAX_OUTPUT_TOKENS: Record<LlmProviderName, number> = {
  anthropic: 1400,
  openai: 8000,
  compatible: 4096,
};

const HINT_MIN_KEY_LENGTH = 12;
// No control characters (the model id travels in request bodies and logs).
// eslint-disable-next-line no-control-regex
const MODEL_TEXT = /^[^\u0000-\u001f\u007f]+$/;

type RuleCode =
  | 'invalid_provider'
  | 'model_required'
  | 'saved_key_mismatch'
  | 'key_unreadable'
  | 'key_required';

const RULE_MESSAGES: Record<RuleCode, string> = {
  invalid_provider: 'Unknown provider',
  model_required: 'A model is required',
  saved_key_mismatch:
    'The saved API key belongs to another provider or address; type the key again',
  key_unreadable:
    'The saved API key could not be decrypted; type the key again',
  key_required: 'This provider needs an API key',
};

const ADDRESS_MESSAGES: Record<AddressError['code'], string> = {
  invalid_address: 'The server address must be an http or https URL',
  blocked_address: 'The server address is not allowed',
  unreachable: 'The server address could not be resolved',
};

/** An expected failure of a settings rule. Messages are fixed sentences. */
/** MongoDB's duplicate key error (E11000). */
function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 11000
  );
}

class SettingsRuleError extends Error {
  readonly code: RuleCode;

  constructor(code: RuleCode) {
    super(RULE_MESSAGES[code]);
    this.name = 'SettingsRuleError';
    this.code = code;
  }
}

interface ResolvedAddress {
  /** URL the requests go to. */
  url: string;
  /** Value stored in the document: the normalized URL, or null for fixed providers. */
  stored: string | null;
}

@Injectable()
export class AiSettingsService {
  private readonly logger = new Logger(AiSettingsService.name);

  constructor(
    @InjectModel(AiSettings.name) private readonly model: Model<AiSettings>,
    private readonly config: ConfigService,
  ) {}

  async getView(canEdit: boolean): Promise<AiSettingsView> {
    const doc = await this.findDoc();
    const view: AiSettingsView = {
      canEdit,
      source: 'none',
      active: null,
      privateHostsAllowed: privateHostsAllowed(),
      saved: null,
    };

    if (doc) {
      view.source = 'saved';
      view.active = { provider: doc.provider, model: doc.model };
    } else {
      try {
        const env = resolveLlmConfig();
        view.source = 'env';
        view.active = { provider: env.provider, model: env.model };
      } catch {
        // Not configured through the environment either.
      }
    }

    if (canEdit && doc) {
      view.saved = {
        provider: doc.provider,
        model: doc.model,
        baseUrl: doc.baseUrl ?? null,
        hasKey: Boolean(doc.apiKeySealed),
        keyHint: doc.apiKeyHint ?? null,
        keyReadable: this.keyReadable(doc),
        maxOutputTokens: doc.maxOutputTokens ?? null,
        reasoningEffort: doc.reasoningEffort ?? null,
        updatedAt: toIso(doc.updatedAt),
        updatedBy: doc.updatedBy ?? null,
      };
    }
    return view;
  }

  async save(
    dto: SaveAiSettingsDto,
    username: string,
  ): Promise<AiSettingsView> {
    const model = typeof dto.model === 'string' ? dto.model.trim() : '';
    let address: ResolvedAddress;
    let apiKey: string | undefined;
    try {
      if (!model || !MODEL_TEXT.test(model)) {
        throw new SettingsRuleError('model_required');
      }
      const preset = presetOf(dto.provider);
      address = await resolveAddress(preset, dto.baseUrl);
      apiKey = await this.resolveKey(dto, preset, address);
    } catch (err) {
      throw toBadRequest(err);
    }

    const preset = AI_PROVIDERS[dto.provider];
    const secretKey = this.secretKey();
    const upsert = () =>
      this.model
        .findOneAndUpdate(
          { scope: AI_SETTINGS_SCOPE },
          {
            $set: {
              scope: AI_SETTINGS_SCOPE,
              provider: dto.provider,
              model,
              baseUrl: address.stored,
              apiKeySealed: apiKey ? sealSecret(apiKey, secretKey) : null,
              apiKeyHint:
                apiKey && apiKey.length >= HINT_MIN_KEY_LENGTH
                  ? apiKey.slice(-4)
                  : null,
              maxOutputTokens: dto.maxOutputTokens ?? null,
              reasoningEffort:
                preset.connector === 'openai'
                  ? (dto.reasoningEffort ?? null)
                  : null,
              updatedBy: username,
            },
          },
          { upsert: true, returnDocument: 'after' },
        )
        .lean()
        .exec();
    try {
      await upsert();
    } catch (err) {
      // Two concurrent first saves: mongoose-delete's {deleted:{$ne:true}}
      // stops MongoDB from retrying the upsert itself. The document exists
      // now, so the same call updates it.
      if (!isDuplicateKeyError(err)) throw err;
      await upsert();
    }
    return this.getView(true);
  }

  async remove(): Promise<AiSettingsView> {
    await this.model.deleteMany({ scope: AI_SETTINGS_SCOPE }).exec();
    return this.getView(true);
  }

  async test(dto: TestAiConnectionDto): Promise<AiTestResult> {
    let apiKey: string | undefined;
    try {
      const preset = presetOf(dto.provider);
      const address = await resolveAddress(preset, dto.baseUrl);
      apiKey = await this.resolveKey(dto, preset, address);
      const input = { provider: preset.id, baseUrl: address.url, apiKey };
      const models = preset.fixedBaseUrl
        ? await listProviderModels(input)
        : await listProviderModels(
            input,
            this.createPinnedFetch(privateHostsAllowed()),
          );
      return { ok: true, models };
    } catch (err) {
      if (err instanceof SettingsRuleError || err instanceof AddressError) {
        return { ok: false, code: err.code };
      }
      if (err instanceof ProviderTestError) {
        const result: AiTestResult = { ok: false, code: err.code };
        if (err.status !== undefined) result.status = err.status;
        if (err.detail !== undefined) result.detail = err.detail;
        return result;
      }
      const name = err instanceof Error ? err.name : typeof err;
      const message = err instanceof Error ? err.message : '';
      this.logger.warn(
        `Unexpected error while testing the AI provider: ${name}: ${redactSecret(
          redactSecret(message, apiKey),
          dto.apiKey,
        )}`,
      );
      return { ok: false, code: 'provider_error' };
    }
  }

  /**
   * The configuration the chat uses: the saved settings when there are some,
   * otherwise the environment variables exactly as before.
   */
  async resolveActiveLlmConfig(): Promise<LlmConfig> {
    return (await this.resolveActive()).config;
  }

  /**
   * Like resolveActiveLlmConfig, plus the fetch the chat must use: a pinned
   * fetch (one checked resolution, no redirects) for editable addresses,
   * undefined (the global fetch) for fixed providers and the environment.
   */
  async resolveActive(): Promise<ActiveLlmSettings> {
    let doc: SettingsDoc | null;
    try {
      doc = await this.findDoc();
    } catch (err) {
      // Fail instead of silently sending the conversation to the provider of
      // the environment when an administrator may have configured another.
      const name = err instanceof Error ? err.name : typeof err;
      this.logger.warn(`Could not read the saved assistant settings (${name})`);
      throw new Error('The assistant settings could not be read');
    }
    if (!doc) return { config: resolveLlmConfig() };

    if (!isAiProviderId(doc.provider)) {
      throw new Error('The saved assistant settings name an unknown provider');
    }
    const preset = AI_PROVIDERS[doc.provider];

    let apiKey: string | undefined;
    if (doc.apiKeySealed) {
      apiKey = openSecret(doc.apiKeySealed, this.secretKey());
    } else if (preset.keyRequired) {
      throw new Error('The saved assistant settings have no API key');
    }

    let baseUrl: string | undefined;
    let fetchImpl: typeof fetch | undefined;
    if (preset.fixedBaseUrl) {
      // The anthropic connector ignores baseUrl.
      if (preset.connector !== 'anthropic') baseUrl = preset.fixedBaseUrl;
    } else {
      if (!doc.baseUrl) throw new AddressError('invalid_address');
      // Checked on every call: the name may now resolve somewhere else.
      baseUrl = normalizeBaseUrl(doc.baseUrl);
      const allowPrivate = privateHostsAllowed();
      await assertAllowedAddress(baseUrl, { allowPrivate });
      fetchImpl = this.createPinnedFetch(allowPrivate);
    }

    const config: LlmConfig = {
      provider: preset.connector,
      model: doc.model,
      maxOutputTokens:
        doc.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS[preset.connector],
      toolChoice: 'forced',
    };
    if (apiKey !== undefined) config.apiKey = apiKey;
    if (baseUrl !== undefined) config.baseUrl = baseUrl;
    if (preset.connector === 'openai' && doc.reasoningEffort) {
      config.reasoningEffort = doc.reasoningEffort;
    }
    return fetchImpl ? { config, fetchImpl } : { config };
  }

  /**
   * The fetch used for every request to an editable address. Specs override
   * it to avoid the network; production always uses createPinnedFetch.
   */
  protected createPinnedFetch(allowPrivate: boolean): typeof fetch {
    return createPinnedFetch({ allowPrivate });
  }

  private async findDoc(): Promise<SettingsDoc | null> {
    const doc = await this.model
      .findOne({ scope: AI_SETTINGS_SCOPE })
      .lean()
      .exec();
    return (doc as SettingsDoc | null) ?? null;
  }

  /** AI_SETTINGS_SECRET when set, otherwise the JWT secret. */
  private secretKey(): Buffer {
    const own = process.env.AI_SETTINGS_SECRET?.trim();
    return deriveSettingsKey(own ? own : this.config.getJwtConfig().secret);
  }

  private keyReadable(doc: SettingsDoc): boolean {
    if (!doc.apiKeySealed) return true;
    try {
      openSecret(doc.apiKeySealed, this.secretKey());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The key to use: a typed key wins; the saved key only for the same
   * provider and the same address it was saved for.
   */
  private async resolveKey(
    dto: TestAiConnectionDto,
    preset: AiProviderPreset,
    address: ResolvedAddress,
  ): Promise<string | undefined> {
    const typed = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    if (typed) return typed;

    if (dto.useSavedKey === true) {
      const doc = await this.findDoc();
      const sameTarget =
        !!doc &&
        !!doc.apiKeySealed &&
        doc.provider === preset.id &&
        (preset.fixedBaseUrl !== undefined || doc.baseUrl === address.stored);
      if (!doc || !doc.apiKeySealed || !sameTarget) {
        throw new SettingsRuleError('saved_key_mismatch');
      }
      try {
        return openSecret(doc.apiKeySealed, this.secretKey());
      } catch (err) {
        if (err instanceof SecretUnreadableError) {
          throw new SettingsRuleError('key_unreadable');
        }
        throw err;
      }
    }

    if (preset.keyRequired) throw new SettingsRuleError('key_required');
    return undefined;
  }
}

function presetOf(provider: unknown): AiProviderPreset {
  if (!isAiProviderId(provider)) {
    throw new SettingsRuleError('invalid_provider');
  }
  return AI_PROVIDERS[provider];
}

/** Fixed providers use their own URL; the others need a checked baseUrl. */
async function resolveAddress(
  preset: AiProviderPreset,
  rawBaseUrl: string | undefined,
): Promise<ResolvedAddress> {
  if (preset.fixedBaseUrl) {
    return { url: preset.fixedBaseUrl, stored: null };
  }
  if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
    throw new AddressError('invalid_address');
  }
  const url = normalizeBaseUrl(rawBaseUrl);
  await assertAllowedAddress(url, { allowPrivate: privateHostsAllowed() });
  return { url, stored: url };
}

function toBadRequest(err: unknown): unknown {
  let code: string;
  let message: string;
  if (err instanceof SettingsRuleError) {
    code = err.code;
    message = RULE_MESSAGES[err.code];
  } else if (err instanceof AddressError) {
    code = err.code;
    message = ADDRESS_MESSAGES[err.code];
  } else {
    return err;
  }
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    message,
    code,
  });
}

function toIso(value: Date | string | null | undefined): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}
