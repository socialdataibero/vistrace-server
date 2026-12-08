// Reads and writes the assistant settings each account saves from the
// application, and turns them into the LlmConfig the chat uses. Every request
// reads and writes only the caller's own document: { scope: settingsOwnerKey }.
// At start, onModuleInit moves the former installation-wide document.
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '../../../shared/config/config.service';
import { UserRoleEnum } from '../../users/enums/user-role.enum';
import { resolveLlmConfig } from '../llm/llm-config';
import type { LlmConfig, LlmProviderName } from '../llm/llm.types';
import { ACCOUNT_NOT_CONFIGURED_MESSAGE } from './ai-errors';
import {
  AiRequestUser,
  canStoreSettings,
  serverKeyAllowed,
  settingsOwnerKey,
} from './ai-owner';
import {
  AI_PROVIDERS,
  AiProviderId,
  AiProviderPreset,
  isAiProviderId,
} from './ai-providers';
import { SaveAiSettingsDto, TestAiConnectionDto } from './ai-settings.dto';
import { AiSettings } from './ai-settings.schema';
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
  privateHostsMode,
} from './safe-base-url';
import {
  deriveSettingsKey,
  openSecret,
  sealSecret,
  SecretUnreadableError,
} from './secret-box';

export interface AiSettingsView {
  /** False for visitor accounts and requests without a usable account. */
  canEdit: boolean;
  /** saved: the caller's own settings; env: the server's model (AI_USE_SERVER_KEY). */
  source: 'saved' | 'env' | 'none';
  /** What the chat will use; provider is an AiProviderId (saved) or a connector name (env). */
  active: { provider: string; model: string } | null;
  /** Whether this account may use loopback and private addresses. */
  privateHostsAllowed: boolean;
  /** The caller's own settings, never another account's. */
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
  anthropic: 4096,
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

/** MongoDB's duplicate key error (E11000). */
function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 11000
  );
}

/** An expected failure of a settings rule. Messages are fixed sentences. */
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

/** An account allowed to store settings. */
interface StoringAccount {
  /** settingsOwnerKey of the account: the only scope its requests touch. */
  owner: string;
  username: string;
}

/** Scope of the single document kept by the former installation-wide version. */
const INSTALLATION_SCOPE = 'installation';

/** Fields of that document that are not copied to the account's document. */
const NOT_MOVED_FIELDS: ReadonlySet<string> = new Set([
  '_id',
  'scope',
  'createdAt',
  'updatedAt',
  '__v',
  'deleted',
  'deletedAt',
]);

/**
 * Models whose installation-wide document was already handled. A process has
 * one AiSettings model, so the move runs at most once per process.
 */
const installationMoveRan = new WeakSet<object>();

@Injectable()
export class AiSettingsService implements OnModuleInit {
  private readonly logger = new Logger(AiSettingsService.name);

  constructor(
    @InjectModel(AiSettings.name) private readonly model: Model<AiSettings>,
    private readonly config: ConfigService,
  ) {}

  /**
   * Moves the settings saved by the former installation-wide version to the
   * account that saved them. A failure is logged (error name only) and never
   * stops the start.
   */
  async onModuleInit(): Promise<void> {
    if (installationMoveRan.has(this.model)) return;
    installationMoveRan.add(this.model);
    try {
      await this.moveInstallationSettings();
    } catch (err) {
      const name = err instanceof Error ? err.name : typeof err;
      this.logger.warn(
        `Could not move the assistant settings saved for the whole installation (${name})`,
      );
    }
  }

  /**
   * What the caller's chat uses: its own settings when it has some, otherwise
   * the server's model only when AI_USE_SERVER_KEY allows it.
   */
  async getView(
    user: AiRequestUser | undefined | null,
  ): Promise<AiSettingsView> {
    const doc = await this.findOwnDoc(settingsOwnerKey(user));
    const view: AiSettingsView = {
      canEdit: canStoreSettings(user),
      source: 'none',
      active: null,
      privateHostsAllowed: privateHostsAllowedFor(user),
      saved: null,
    };

    if (doc) {
      view.source = 'saved';
      view.active = { provider: doc.provider, model: doc.model };
      // The caller's own data; never the key nor its sealed value.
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
    } else if (serverKeyAllowed()) {
      try {
        const env = resolveLlmConfig();
        view.source = 'env';
        view.active = { provider: env.provider, model: env.model };
      } catch {
        // The server's model is not configured either.
      }
    }
    return view;
  }

  async save(
    dto: SaveAiSettingsDto,
    user: AiRequestUser | undefined | null,
  ): Promise<AiSettingsView> {
    const { owner, username } = storingAccount(user);
    const model = typeof dto.model === 'string' ? dto.model.trim() : '';
    let address: ResolvedAddress;
    let apiKey: string | undefined;
    try {
      if (!model || !MODEL_TEXT.test(model)) {
        throw new SettingsRuleError('model_required');
      }
      const preset = presetOf(dto.provider);
      address = await resolveAddress(
        preset,
        dto.baseUrl,
        privateHostsAllowedFor(user),
      );
      apiKey = await this.resolveKey(dto, preset, address, owner);
    } catch (err) {
      throw toBadRequest(err);
    }

    const preset = AI_PROVIDERS[dto.provider];
    const secretKey = this.secretKey();
    const upsert = () =>
      this.model
        .findOneAndUpdate(
          { scope: owner },
          {
            $set: {
              scope: owner,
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
    return this.getView(user);
  }

  /** Deletes the caller's own settings only. */
  async remove(
    user: AiRequestUser | undefined | null,
  ): Promise<AiSettingsView> {
    const { owner } = storingAccount(user);
    await this.model.deleteMany({ scope: owner }).exec();
    return this.getView(user);
  }

  async test(
    dto: TestAiConnectionDto,
    user: AiRequestUser | undefined | null,
  ): Promise<AiTestResult> {
    // Outside the try: a refused account gets 403, not { ok: false }.
    const { owner } = storingAccount(user);
    const allowPrivate = privateHostsAllowedFor(user);
    let apiKey: string | undefined;
    try {
      const preset = presetOf(dto.provider);
      const address = await resolveAddress(preset, dto.baseUrl, allowPrivate);
      apiKey = await this.resolveKey(dto, preset, address, owner);
      const input = { provider: preset.id, baseUrl: address.url, apiKey };
      const models = preset.fixedBaseUrl
        ? await listProviderModels(input)
        : await listProviderModels(input, this.createPinnedFetch(allowPrivate));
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
   * The configuration the caller's chat uses: its own settings when it has
   * some; otherwise the environment variables exactly as before, but only
   * when AI_USE_SERVER_KEY allows it.
   */
  async resolveActiveLlmConfig(
    user: AiRequestUser | undefined | null,
  ): Promise<LlmConfig> {
    return (await this.resolveActive(user)).config;
  }

  /**
   * Like resolveActiveLlmConfig, plus the fetch the chat must use: a pinned
   * fetch (one checked resolution, no redirects) for editable addresses,
   * undefined (the global fetch) for fixed providers and the environment.
   */
  async resolveActive(
    user: AiRequestUser | undefined | null,
  ): Promise<ActiveLlmSettings> {
    let doc: SettingsDoc | null;
    try {
      doc = await this.findOwnDoc(settingsOwnerKey(user));
    } catch (err) {
      // Fail instead of silently sending the conversation to the provider of
      // the environment when the account may have configured its own.
      const name = err instanceof Error ? err.name : typeof err;
      this.logger.warn(`Could not read the saved assistant settings (${name})`);
      throw new Error('The assistant settings could not be read');
    }
    if (!doc) {
      // The server's key is only used when the server opts in.
      if (serverKeyAllowed()) return { config: resolveLlmConfig() };
      throw new Error(ACCOUNT_NOT_CONFIGURED_MESSAGE);
    }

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
      // Checked on every call: the name may now resolve somewhere else, and
      // the operator's rule or the account's role may have changed.
      baseUrl = normalizeBaseUrl(doc.baseUrl);
      const allowPrivate = privateHostsAllowedFor(user);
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

  /**
   * The former version kept one document for the whole installation. Copies
   * it to the account that saved it unless that account already has its own
   * settings, then deletes it in every case: no sealed key is left without
   * an owner. Requests never read that document.
   */
  private async moveInstallationSettings(): Promise<void> {
    const doc = (await this.model
      .findOne({ scope: INSTALLATION_SCOPE })
      .lean()
      .exec()) as Record<string, unknown> | null;
    if (!doc) return;

    // Only local ADMIN accounts could save it; Ibero accounts are never ADMIN.
    const target = settingsOwnerKey({
      username: doc.updatedBy,
      source: 'local',
    });
    let moved = false;
    if (target !== null && !(await this.findOwnDoc(target))) {
      const fields = Object.fromEntries(
        Object.entries(doc).filter(([name]) => !NOT_MOVED_FIELDS.has(name)),
      );
      // The sealed key is copied as is: same secret, still readable.
      await this.model
        .findOneAndUpdate(
          { scope: target },
          { $set: { ...fields, scope: target } },
          { upsert: true, returnDocument: 'after' },
        )
        .lean()
        .exec();
      moved = true;
    }
    await this.model.deleteMany({ scope: INSTALLATION_SCOPE }).exec();
    this.logger.log(
      moved
        ? 'Moved the assistant settings saved for the whole installation to the account that saved them'
        : 'Deleted the assistant settings saved for the whole installation without moving them (no saving account, or it already has its own)',
    );
  }

  /**
   * The document of one owner key. Without a key (no usable account) there is
   * nothing to read: the database is never asked for an unscoped document.
   */
  private async findOwnDoc(owner: string | null): Promise<SettingsDoc | null> {
    if (owner === null) return null;
    const doc = await this.model.findOne({ scope: owner }).lean().exec();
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
   * The key to use: a typed key wins; the saved key only from the caller's
   * own document, and only for the same provider and the same address it was
   * saved for.
   */
  private async resolveKey(
    dto: TestAiConnectionDto,
    preset: AiProviderPreset,
    address: ResolvedAddress,
    owner: string,
  ): Promise<string | undefined> {
    const typed = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    if (typed) return typed;

    if (dto.useSavedKey === true) {
      const doc = await this.findOwnDoc(owner);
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

/**
 * The caller's owner key and user name, or 403 for visitor accounts and
 * requests without a usable account (before any database or network access).
 */
function storingAccount(
  user: AiRequestUser | undefined | null,
): StoringAccount {
  const owner = settingsOwnerKey(user);
  const username = user?.username;
  if (
    owner === null ||
    typeof username !== 'string' ||
    !canStoreSettings(user)
  ) {
    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      message: 'This account cannot store assistant settings',
      code: 'visitor_account',
    });
  }
  return { owner, username };
}

function presetOf(provider: unknown): AiProviderPreset {
  if (!isAiProviderId(provider)) {
    throw new SettingsRuleError('invalid_provider');
  }
  return AI_PROVIDERS[provider];
}

/**
 * Whether this account may use loopback and private addresses, as the
 * operator decides with AI_SETTINGS_ALLOW_PRIVATE_HOSTS (privateHostsMode):
 * `all` lets every account that can store settings (single-user or local
 * setups); `true` only ADMIN accounts, because on a shared server anyone can
 * create a USER account and none may make the server reach its own services
 * or its network (Ibero accounts are always USER); otherwise nobody may.
 */
function privateHostsAllowedFor(
  user: AiRequestUser | undefined | null,
): boolean {
  const mode = privateHostsMode();
  if (mode === 'all') return canStoreSettings(user);
  if (mode === 'admins') {
    return canStoreSettings(user) && user?.role === UserRoleEnum.ADMIN;
  }
  return false;
}

/** Fixed providers use their own URL; the others need a checked baseUrl. */
async function resolveAddress(
  preset: AiProviderPreset,
  rawBaseUrl: string | undefined,
  allowPrivate: boolean,
): Promise<ResolvedAddress> {
  if (preset.fixedBaseUrl) {
    return { url: preset.fixedBaseUrl, stored: null };
  }
  if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
    throw new AddressError('invalid_address');
  }
  const url = normalizeBaseUrl(rawBaseUrl);
  await assertAllowedAddress(url, { allowPrivate });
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
