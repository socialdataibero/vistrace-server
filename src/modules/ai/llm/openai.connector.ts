// OpenAI connector: Responses API (POST /responses) through fetch.
import {
  isRecord,
  postJson,
  tokenCount,
  toToolInput,
  unreadableResponse,
  withoutTrailingSlashes,
} from './llm-http';
import type { LlmConfig, LlmRequest, LlmResponse } from './llm.types';

const LABEL = 'OpenAI';

export async function callOpenAi(
  config: LlmConfig,
  request: LlmRequest,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<LlmResponse> {
  const { tool } = request;
  const body: Record<string, unknown> = {
    model: request.model,
    instructions: request.system,
    input: request.messages.map((m) => ({ role: m.role, content: m.content })),
    tools: [
      {
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: false,
      },
    ],
    tool_choice:
      request.toolChoice === 'forced'
        ? { type: 'function', name: tool.name }
        : 'auto',
    parallel_tool_calls: false,
    max_output_tokens: request.maxOutputTokens,
    store: false,
  };
  if (request.reasoningEffort) {
    body.reasoning = { effort: request.reasoningEffort };
  }

  const data = await postJson({
    fetchImpl,
    url: `${withoutTrailingSlashes(config.baseUrl ?? '')}/responses`,
    headers: {
      Authorization: `Bearer ${config.apiKey ?? ''}`,
      'Content-Type': 'application/json',
    },
    body,
    provider: 'openai',
    label: LABEL,
    apiKey: config.apiKey,
  });

  if (!isRecord(data) || !Array.isArray(data.output)) {
    throw unreadableResponse(LABEL);
  }

  let toolInput: Record<string, unknown> | null = null;
  let text = '';
  for (const item of data.output) {
    if (!isRecord(item)) continue;
    if (
      item.type === 'function_call' &&
      item.name === tool.name &&
      toolInput === null
    ) {
      toolInput = toToolInput(item.arguments);
    }
    if (item.type === 'message' && !text && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (
          isRecord(part) &&
          part.type === 'output_text' &&
          typeof part.text === 'string' &&
          part.text
        ) {
          text = part.text;
          break;
        }
      }
    }
  }

  const incomplete = isRecord(data.incomplete_details)
    ? data.incomplete_details
    : {};
  const usage = isRecord(data.usage) ? data.usage : {};
  return {
    toolInput,
    text,
    truncated:
      data.status === 'incomplete' && incomplete.reason === 'max_output_tokens',
    usage: {
      inputTokens: tokenCount(usage.input_tokens),
      outputTokens: tokenCount(usage.output_tokens),
    },
  };
}
