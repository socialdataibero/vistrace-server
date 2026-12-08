// The one function the service uses: picks the connector, runs at most two
// attempts (forced, then auto when forced tool choice is rejected) and refuses
// an answer that the output limit may have cut.
import { callAnthropic } from './anthropic.connector';
import { callCompatible } from './compatible.connector';
import { callOpenAi } from './openai.connector';
import {
  LlmChatMessage,
  LlmConfig,
  LlmHttpError,
  LlmRequest,
  LlmResponse,
  LlmToolChoice,
  LlmToolDefinition,
  LlmUsage,
} from './llm.types';

export type LlmCall = (
  config: LlmConfig,
  request: LlmRequest,
) => Promise<LlmResponse>;

export interface LlmChatInput {
  system: string;
  messages: LlmChatMessage[];
  tool: LlmToolDefinition;
}

export interface LlmChatResult {
  toolInput: Record<string, unknown> | null;
  text: string;
  usage: LlmUsage;
}

/** Sends one request to the configured provider. */
export function callLlmProvider(
  config: LlmConfig,
  request: LlmRequest,
): Promise<LlmResponse> {
  switch (config.provider) {
    case 'anthropic':
      return callAnthropic(config, request);
    case 'openai':
      return callOpenAi(config, request);
    case 'compatible':
      return callCompatible(config, request);
  }
}

/** Status codes that may mean "this model rejects forced tool choice". */
const FORCED_TOOL_CHOICE_REJECTED = [400, 422];

export async function runLlmChat(
  config: LlmConfig,
  input: LlmChatInput,
  call: LlmCall = callLlmProvider,
): Promise<LlmChatResult> {
  const buildRequest = (toolChoice: LlmToolChoice): LlmRequest => {
    const request: LlmRequest = {
      model: config.model,
      system: input.system,
      messages: input.messages,
      tool: input.tool,
      toolChoice,
      maxOutputTokens: config.maxOutputTokens,
    };
    if (config.reasoningEffort) {
      request.reasoningEffort = config.reasoningEffort;
    }
    return request;
  };

  const responses: LlmResponse[] = [];
  try {
    responses.push(await call(config, buildRequest(config.toolChoice)));
  } catch (err) {
    const retry =
      config.toolChoice === 'forced' &&
      err instanceof LlmHttpError &&
      FORCED_TOOL_CHOICE_REJECTED.includes(err.status);
    if (!retry) throw err;
    responses.push(await call(config, buildRequest('auto')));
  }

  const final = responses[responses.length - 1];
  // A cut Anthropic tool_use input can be partial; the other connectors only
  // return a tool call whose arguments parsed whole.
  if (
    final.truncated &&
    (final.toolInput === null || config.provider === 'anthropic')
  ) {
    throw new Error(
      `The model reached AI_MAX_OUTPUT_TOKENS (${config.maxOutputTokens}) before returning the plan. Raise AI_MAX_OUTPUT_TOKENS or lower the reasoning effort.`,
    );
  }

  const usage = responses.reduce<LlmUsage>(
    (sum, r) => ({
      inputTokens: sum.inputTokens + r.usage.inputTokens,
      outputTokens: sum.outputTokens + r.usage.outputTokens,
    }),
    { inputTokens: 0, outputTokens: 0 },
  );
  return { toolInput: final.toolInput, text: final.text, usage };
}
