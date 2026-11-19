// Provider-neutral shapes shared by the AI connectors.

export type LlmProviderName = 'anthropic' | 'openai' | 'compatible';

export type LlmToolChoice = 'forced' | 'auto';

export interface LlmConfig {
  provider: LlmProviderName;
  model: string;
  maxOutputTokens: number;
  toolChoice: LlmToolChoice;
  reasoningEffort?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  model: string;
  system: string;
  messages: LlmChatMessage[];
  tool: LlmToolDefinition;
  toolChoice: LlmToolChoice;
  maxOutputTokens: number;
  reasoningEffort?: string;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  toolInput: Record<string, unknown> | null;
  text: string;
  truncated: boolean;
  usage: LlmUsage;
}

/** A provider answered with a non-2xx HTTP status. */
export class LlmHttpError extends Error {
  readonly status: number;
  readonly provider: LlmProviderName;

  constructor(message: string, status: number, provider: LlmProviderName) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
    this.provider = provider;
  }
}
