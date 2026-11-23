import type { LlmProviderName } from '../llm/llm.types';

// Providers each account can pick for its own settings from the "Configurar
// asistente" screen. Each one maps onto one of the existing connectors.

export const AI_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'gemini',
  'ollama',
  'lmstudio',
  'compatible',
] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export interface AiProviderPreset {
  id: AiProviderId;
  connector: LlmProviderName;
  /** Not editable from the UI. */
  fixedBaseUrl?: string;
  /** Suggestion for editable providers. */
  defaultBaseUrl?: string;
  keyRequired: boolean;
  /** Local model servers (Ollama, LM Studio). */
  local: boolean;
}

export const AI_PROVIDERS: Record<AiProviderId, AiProviderPreset> = {
  anthropic: {
    id: 'anthropic',
    connector: 'anthropic',
    fixedBaseUrl: 'https://api.anthropic.com/v1',
    keyRequired: true,
    local: false,
  },
  openai: {
    id: 'openai',
    connector: 'openai',
    fixedBaseUrl: 'https://api.openai.com/v1',
    keyRequired: true,
    local: false,
  },
  gemini: {
    id: 'gemini',
    connector: 'compatible',
    fixedBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyRequired: true,
    local: false,
  },
  ollama: {
    id: 'ollama',
    connector: 'compatible',
    defaultBaseUrl: 'http://localhost:11434/v1',
    keyRequired: false,
    local: true,
  },
  lmstudio: {
    id: 'lmstudio',
    connector: 'compatible',
    defaultBaseUrl: 'http://localhost:1234/v1',
    keyRequired: false,
    local: true,
  },
  compatible: {
    id: 'compatible',
    connector: 'compatible',
    keyRequired: false,
    local: false,
  },
};

export function isAiProviderId(value: unknown): value is AiProviderId {
  return (
    typeof value === 'string' &&
    (AI_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

/** True when the account types the server address itself (no fixed URL). */
export function providerHasEditableAddress(id: AiProviderId): boolean {
  return !AI_PROVIDERS[id].fixedBaseUrl;
}
