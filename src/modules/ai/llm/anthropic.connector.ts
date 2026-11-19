// Anthropic connector: the installed SDK, same call as before the refactor.
import Anthropic from '@anthropic-ai/sdk';
import type { Tool, ToolChoice } from '@anthropic-ai/sdk/resources/messages';
import { isRecord, tokenCount } from './llm-http';
import { LlmConfig, LlmHttpError, LlmRequest, LlmResponse } from './llm.types';

export async function callAnthropic(
  config: LlmConfig,
  request: LlmRequest,
): Promise<LlmResponse> {
  const client = new Anthropic({ apiKey: config.apiKey });
  const { tool } = request;
  const toolChoice: ToolChoice =
    request.toolChoice === 'forced'
      ? { type: 'tool', name: tool.name, disable_parallel_tool_use: true }
      : { type: 'auto', disable_parallel_tool_use: true };

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model: request.model,
      max_tokens: request.maxOutputTokens,
      system: request.system,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      tools: [
        {
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters as Tool.InputSchema,
        },
      ],
      tool_choice: toolChoice,
    });
  } catch (err) {
    // Structural check: the SDK is mocked in tests, so no instanceof on its
    // classes (Error is the built-in base every SDK error extends).
    if (
      err instanceof Error &&
      typeof (err as { status?: unknown }).status === 'number'
    ) {
      const { status } = err as Error & { status: number };
      throw new LlmHttpError(err.message, status, 'anthropic');
    }
    throw err;
  }

  let toolInput: Record<string, unknown> | null = null;
  let text = '';
  for (const block of response.content ?? []) {
    if (
      block.type === 'tool_use' &&
      block.name === tool.name &&
      isRecord(block.input)
    ) {
      toolInput = block.input;
    }
    if (block.type === 'text' && !text && typeof block.text === 'string') {
      text = block.text;
    }
  }

  const usage: Record<string, unknown> = isRecord(response.usage)
    ? response.usage
    : {};
  return {
    toolInput,
    text,
    truncated: response.stop_reason === 'max_tokens',
    usage: {
      inputTokens: tokenCount(usage.input_tokens),
      outputTokens: tokenCount(usage.output_tokens),
    },
  };
}
