// Hand-written: the generator writes recipes.generated.ts and <id>.ts, never this file.
import { matchableText, normalizeText, termPattern } from '../text';
import { HOUSE_RECIPES } from './recipes.generated';

export { HOUSE_RECIPES };

export interface HouseRecipe {
  id: string;
  family: string;
  aliases: string[];
  familyWords: string[];
  code: string;
}

export const DEFAULT_RECIPE_ID = 'barras';

/** Leading words that name no form («gráfica de barras» is about «barras»). */
const GENERIC_HEADS = [
  'grafica de ',
  'grafico de ',
  'graficas de ',
  'diagrama de ',
  'diagramas de ',
  'chart ',
];

interface Term {
  recipe: HouseRecipe;
  order: number;
  /** Words left after dropping a generic head. */
  words: number;
  /** Characters left after dropping a generic head. */
  length: number;
  pattern: RegExp;
}

function termsOf(field: 'aliases' | 'familyWords'): Term[] {
  return HOUSE_RECIPES.flatMap((recipe, order) =>
    recipe[field].map((term) => {
      const normalized = normalizeText(term);
      const head = GENERIC_HEADS.find((h) => normalized.startsWith(h));
      const core = head ? normalized.slice(head.length) : normalized;
      return {
        recipe,
        order,
        words: core.split(' ').length,
        length: core.length,
        pattern: termPattern(term),
      };
    }),
  );
}

const ALIASES = termsOf('aliases');
const FAMILY_WORDS = termsOf('familyWords');

/**
 * The recipe of the best term found in a normalised text: more words, then
 * longer, then earlier in the text, then index order.
 */
function bestMatch(text: string, terms: Term[]): HouseRecipe | undefined {
  let best: { term: Term; at: number } | undefined;
  for (const term of terms) {
    const at = term.pattern.exec(text)?.index;
    if (at === undefined) continue;
    const score = best
      ? term.words - best.term.words ||
        term.length - best.term.length ||
        best.at - at ||
        best.term.order - term.order
      : 1;
    if (score > 0) best = { term, at };
  }
  return best?.term.recipe;
}

/** Whether the normalised text holds an alias of some recipe. */
export function holdsAlias(normalized: string): boolean {
  return ALIASES.some((term) => term.pattern.test(normalized));
}

/**
 * texts: the user's last messages, most recent first. In each text an alias
 * beats a family word; a text with no hit passes to the next one.
 */
export function pickRecipe(texts: string[]): HouseRecipe {
  for (const text of texts) {
    const normalized = matchableText(text);
    const recipe =
      bestMatch(normalized, ALIASES) ?? bestMatch(normalized, FAMILY_WORDS);
    if (recipe) return recipe;
  }
  return HOUSE_RECIPES.find((r) => r.id === DEFAULT_RECIPE_ID)!;
}
