import {
  MATCH_WINDOW,
  matchableText,
  normalizeText,
  termPattern,
} from './text';

describe('normalizeText', () => {
  it.each<[string, string]>([
    ['Gráfica', 'grafica'],
    ['GRÁFICA', 'grafica'],
    ['¿Cómo se distribuye?', 'como se distribuye'],
    ['Matriz origen-destino', 'matriz origen destino'],
    ['tabla_hogares', 'tabla_hogares'],
    ['  muchas   palabras\n\ty  líneas  ', 'muchas palabras y lineas'],
    ['año, niño', 'ano nino'],
    ['3.1 %', '3 1'],
  ])('%s → %s', (text, expected) => {
    expect(normalizeText(text)).toBe(expected);
  });
});

describe('matchableText', () => {
  it('looks only at the first 2,000 characters', () => {
    expect(MATCH_WINDOW).toBe(2000);
    const text = `${'a '.repeat(1000)}grafica`;
    expect(matchableText(text)).not.toContain('grafica');
    expect(matchableText(`grafica ${'a '.repeat(2000)}`)).toContain('grafica');
  });

  it('a 10 MB message is read in a few milliseconds', () => {
    const big = 'Hola sin palabras '.repeat(600000);
    const start = Date.now();
    matchableText(big);
    expect(Date.now() - start).toBeLessThan(50);
  });
});

describe('termPattern', () => {
  const hit = (term: string, text: string) =>
    termPattern(term).test(normalizeText(text));

  it.each<[string, string, boolean]>([
    ['mapa de calor', 'Un mapa de calor', true],
    ['mapa de calor', 'un mapa  de\ncalor', true],
    ['histograma', 'dos histogramas', true],
    ['box plot', 'two box plots', true],
    ['caja', 'esto encaja bien', false],
    ['tabla', 'el total de tabla_hogares', false],
    ['tabla', 'tabla_hogares', false],
    ['tabla', 'la tabla, por favor', true],
    ['origen destino', 'Matriz origen-destino', true],
  ])('%s in «%s» → %s', (term, text, expected) => {
    expect(hit(term, text)).toBe(expected);
  });
});
