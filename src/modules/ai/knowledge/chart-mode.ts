import { holdsAlias } from './recipes';
import { MATCH_WINDOW, matchableText, WORD_END, WORD_START } from './text';

export interface ChartModeInput {
  messages: { role: string; content: string }[];
  existingNodes?: { kind?: unknown }[];
}

export interface ChartMode {
  on: boolean;
  byWords: boolean;
  /** The last 2 user messages, most recent first, each cut to its first 2,000 characters. */
  recentUserTexts: string[];
}

/**
 * Words that ask for a chart or for code, on normalised text. «con código»
 * and the like do not count before «sql», «postal», «de» or «del».
 */
const CHART_WORDS = new RegExp(
  `${WORD_START}(?:grafic|visualiz|dibuj|plot|chart|graph|diagrama|piramide|ilustr)` +
    `|${WORD_START}(?:d3|mapas?|codigo (?:d3|plot)|(?:with|from|in) code)${WORD_END}` +
    `|${WORD_START}(?:con|desde|mediante|usando) codigo${WORD_END}(?! (?:sql|postal|de|del)${WORD_END})`,
  'u',
);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Whether the request is about charts: by the user's words or by a code chart on the page. */
export function chartMode(input: ChartModeInput): ChartMode {
  const messages: unknown[] = Array.isArray(input.messages)
    ? input.messages
    : [];
  const recentUserTexts = messages
    .filter(isObject)
    .filter((m) => m.role === 'user' && typeof m.content === 'string')
    .map((m) => (m.content as string).slice(0, MATCH_WINDOW))
    .slice(-2)
    .reverse();
  const byWords = recentUserTexts.some((text) => {
    const normalized = matchableText(text);
    return CHART_WORDS.test(normalized) || holdsAlias(normalized);
  });
  const nodes: unknown[] = Array.isArray(input.existingNodes)
    ? input.existingNodes
    : [];
  const hasCodeChart = nodes.some(
    (node) => isObject(node) && node.kind === 'code-chart',
  );
  return { on: byWords || hasCodeChart, byWords, recentUserTexts };
}
