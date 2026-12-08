/** Only this many characters of a message are read when matching words. */
export const MATCH_WINDOW = 2000;

/**
 * Lower case without accents, every character that is not a letter, a digit
 * or `_` turned into a space, spaces collapsed: «Gráfica», «GRAFICA» and
 * «grafica» compare equal, and «origen-destino» reads «origen destino».
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim();
}

/** The normalised start of a message: the part that word matching reads. */
export function matchableText(text: string): string {
  return normalizeText(text.slice(0, MATCH_WINDOW));
}

/** Not preceded by a letter, a digit or `_`. */
export const WORD_START = '(?<![\\p{L}\\p{N}_])';
/** Not followed by a letter, a digit or `_`. */
export const WORD_END = '(?![\\p{L}\\p{N}_])';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whole-word pattern for a term (a word or a phrase), to be run on
 * normalised text, allowing a plural ending (s / es) on its last word.
 */
export function termPattern(term: string): RegExp {
  const words = normalizeText(term).split(' ').map(escapeRegExp);
  return new RegExp(`${WORD_START}${words.join(' ')}(?:s|es)?${WORD_END}`, 'u');
}
