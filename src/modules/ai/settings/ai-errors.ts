// Stable codes for the errors of /ai/chat, so the client can explain them.
import { isRecord } from '../llm/llm-http';
import { LlmHttpError } from '../llm/llm.types';

export type AiChatErrorCode =
  | 'ai_not_configured'
  | 'ai_invalid_key'
  | 'ai_no_access'
  | 'ai_quota'
  | 'ai_rate_limited'
  | 'ai_model_not_found'
  | 'ai_tools_unsupported'
  | 'ai_unreachable'
  | 'ai_timeout'
  | 'ai_truncated'
  | 'ai_key_unreadable'
  | 'ai_blocked_address';

/**
 * Thrown by AiSettingsService.resolveActive when the account has no settings
 * of its own and the server does not lend its environment model.
 */
export const ACCOUNT_NOT_CONFIGURED_MESSAGE =
  'No assistant model is configured for this account';

const QUOTA_TEXT = /quota|credit|billing|spend/i;
const BILLING_TEXT = /credit balance|billing/i;
const API_KEY_TEXT = /api[ _-]?key/i;
const TOOLS_UNSUPPORTED_TEXT =
  /does not support tools|tools? (is|are) not supported|tool use is not supported|function calling is not supported|tool_choice/i;
const MODEL_TEXT = /model/i;
const NOT_FOUND_TEXT = /not found|does not exist|unknown/i;
/** AddressError('blocked_address')'s fixed text, also when a fetch wraps it. */
const BLOCKED_ADDRESS_TEXT =
  'The server address points to a network that is not allowed';
const UNREACHABLE_TEXT = /^Could not reach the /;

function classifyHttpError(err: LlmHttpError): AiChatErrorCode | undefined {
  const { status, message } = err;
  if (status === 401) return 'ai_invalid_key';
  if (status === 403) return 'ai_no_access';
  if (status === 402) return 'ai_quota';
  if (status === 429) {
    return QUOTA_TEXT.test(message) ? 'ai_quota' : 'ai_rate_limited';
  }
  if (status === 404) return 'ai_model_not_found';
  if (status === 400 || status === 422) {
    if (BILLING_TEXT.test(message)) return 'ai_quota';
    if (API_KEY_TEXT.test(message)) return 'ai_invalid_key';
    if (TOOLS_UNSUPPORTED_TEXT.test(message)) return 'ai_tools_unsupported';
    if (MODEL_TEXT.test(message) && NOT_FOUND_TEXT.test(message)) {
      return 'ai_model_not_found';
    }
  }
  return undefined;
}

/**
 * Messages of the plain errors thrown by the existing config and HTTP code,
 * and by the per-account settings (an account without a model).
 */
function classifyMessage(message: string): AiChatErrorCode | undefined {
  if (
    message === ACCOUNT_NOT_CONFIGURED_MESSAGE ||
    /environment variable is not set$/.test(message) ||
    /^AI_[A-Z_]+ must /.test(message)
  ) {
    return 'ai_not_configured';
  }
  // The pinned fetch refused the address; postJson wrapped the AddressError.
  if (
    UNREACHABLE_TEXT.test(message) &&
    message.endsWith(BLOCKED_ADDRESS_TEXT)
  ) {
    return 'ai_blocked_address';
  }
  if (UNREACHABLE_TEXT.test(message)) return 'ai_unreachable';
  if (/did not answer within/.test(message)) return 'ai_timeout';
  if (/reached AI_MAX_OUTPUT_TOKENS/.test(message)) return 'ai_truncated';
  return undefined;
}

/** The code for an error thrown while answering /ai/chat, or undefined. */
export function classifyChatError(err: unknown): AiChatErrorCode | undefined {
  if (!(err instanceof Error) && !isRecord(err)) return undefined;
  const { name, code } = err as { name?: unknown; code?: unknown };

  if (name === 'SecretUnreadableError') return 'ai_key_unreadable';
  if (name === 'AddressError') {
    return code === 'unreachable' ? 'ai_unreachable' : 'ai_blocked_address';
  }
  if (err instanceof LlmHttpError) return classifyHttpError(err);
  // A provider's HTTP error text is never matched against the rules below.
  if (err instanceof Error) return classifyMessage(err.message);
  return undefined;
}

/**
 * The message /ai/chat may return for a request to a typed (editable) address:
 * never the server's answer body nor the network reason (address and port).
 * The other errors of the chat code are fixed texts and are kept.
 */
export function typedAddressChatMessage(
  err: unknown,
  code: AiChatErrorCode | undefined,
): string {
  if (err instanceof LlmHttpError) return `AI provider API error ${err.status}`;
  const message = err instanceof Error ? err.message : 'Unknown error';
  if (UNREACHABLE_TEXT.test(message)) {
    return code === 'ai_blocked_address'
      ? BLOCKED_ADDRESS_TEXT
      : 'Could not reach the AI provider API';
  }
  return message;
}
