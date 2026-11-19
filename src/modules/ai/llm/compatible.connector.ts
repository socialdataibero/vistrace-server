// Generic connector for OpenAI-compatible servers: Chat Completions
// (POST /chat/completions) through fetch. Only widely supported fields are
// sent, because servers differ and unknown fields can be rejected.
import {
  isRecord,
  postJson,
  tokenCount,
  toToolInput,
  unreadableResponse,
  withoutTrailingSlashes,
} from './llm-http';
import type { LlmConfig, LlmRequest, LlmResponse } from './llm.types';

const LABEL = 'AI provider';

export async function callCompatible(
  config: LlmConfig,
  request: LlmRequest,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<LlmResponse> {
  const { tool } = request;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const data = await postJson({
    fetchImpl,
    url: `${withoutTrailingSlashes(config.baseUrl ?? '')}/chat/completions`,
    headers,
    body: {
      model: request.model,
      messages: [
        { role: 'system', content: request.system },
        ...request.messages.map((m) => ({ role: m.role, content: m.content })),
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        },
      ],
      tool_choice:
        request.toolChoice === 'forced'
          ? { type: 'function', function: { name: tool.name } }
          : 'auto',
      max_tokens: request.maxOutputTokens,
    },
    provider: 'compatible',
    label: LABEL,
    apiKey: config.apiKey,
  });

  const choice: unknown =
    isRecord(data) && Array.isArray(data.choices) ? data.choices[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw unreadableResponse(LABEL);
  }
  const { message } = choice;

  let toolInput: Record<string, unknown> | null = null;
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      if (
        isRecord(call) &&
        isRecord(call.function) &&
        call.function.name === tool.name
      ) {
        toolInput = toToolInput(call.function.arguments);
        if (toolInput) break;
      }
    }
  }

  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {};
  return {
    toolInput,
    text:
      typeof message.content === 'string' && message.content
        ? message.content
        : '',
    truncated: choice.finish_reason === 'length',
    usage: {
      inputTokens: tokenCount(usage.prompt_tokens),
      outputTokens: tokenCount(usage.completion_tokens),
    },
  };
}
