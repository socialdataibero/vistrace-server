// The recipe codes are data: these tests read them as strings and never run them.
import { readFileSync } from 'fs';
import { join } from 'path';
import { normalizeText } from '../text';
import { DEFAULT_RECIPE_ID, HOUSE_RECIPES, pickRecipe } from './index';

const IDS = [
  'barras',
  'lineas',
  'dispersion',
  'apiladas',
  'heatmap',
  'puntos-intervalo',
  'histograma',
  'coropleta',
  'sankey',
  'treemap',
  'tabla-barras',
  'cifra',
  'waffle',
  'pendiente',
  'dumbbell',
  'bump',
  'cascada',
  'caja',
  'lollipop',
  'matriz',
];

const MISSING_NAMES = [
  'colorCambioTexto',
  'entidades',
  'paises',
  'REJILLA_',
  'azar(',
  'htl',
  'FileAttachment',
  'fetch(',
  'import ',
];

/** The code without `//` line comments. */
function withoutLineComments(code: string): string {
  return code
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

const list = (terms: string): string[] => (terms ? terms.split(' | ') : []);

/** aliases and familyWords of each recipe. */
const TERMS: Record<string, [string[], string[]]> = Object.fromEntries(
  (
    [
      [
        'barras',
        'grafica de barras | grafico de barras | graficas de barras | bar chart | barras horizontales | barras verticales',
        'barras | barra | bars | comparar | compara | comparacion | ranking',
      ],
      [
        'lineas',
        'grafica de lineas | grafico de lineas | line chart',
        'lineas | linea | evolucion | tendencia | a lo largo del tiempo | trend | serie de tiempo | series de tiempo | serie temporal | time series',
      ],
      [
        'dispersion',
        'diagrama de dispersion | grafica de dispersion | scatter | scatterplot | scatter plot | nube de puntos',
        'dispersion | relacion entre | correlacion | se relaciona | se relacionan',
      ],
      [
        'apiladas',
        'barras apiladas | apiladas | apilada | stacked bar | stacked bars | stacked',
        'parte del total | composicion | reparto | proporcion',
      ],
      ['heatmap', 'heatmap | heat map | mapa de calor', 'cruce | cruzar'],
      [
        'puntos-intervalo',
        'barras de error | error bars | puntos e intervalo | grafica de intervalos',
        'intervalo de confianza | intervalos de confianza | precision | margen de error | incertidumbre | error estandar',
      ],
      [
        'histograma',
        'histograma | histogram',
        'distribucion | se distribuye | distribuyen',
      ],
      [
        'coropleta',
        'coropleta | choropleth | mapa coropletico | mapa | mapas',
        'geografica | geografico | territorial',
      ],
      [
        'sankey',
        'sankey | diagrama de sankey | aluvial | alluvial',
        'flujo | flujos | transicion',
      ],
      [
        'treemap',
        'treemap | tree map | mapa de arbol | rectangulos anidados',
        'jerarquia | jerarquica | anidado',
      ],
      [
        'tabla-barras',
        'tabla de barras | tabla con barras | barrita | barritas | minigrafica | minigraficas | sparkline | sparklines',
        'tabla | table | listado | detalle por fila',
      ],
      [
        'cifra',
        'numero grande | big number | cifra grande | cifra destacada | kpi grande | indicador grande',
        'cifra | dato clave | un solo numero | kpi',
      ],
      [
        'waffle',
        'waffle | waffle chart | cuadritos',
        'de cada 100 | de cada cien',
      ],
      [
        'pendiente',
        'grafica de pendiente | grafico de pendiente | grafica de pendientes | slopegraph | slope chart',
        'pendiente | antes y despues | dos momentos | slope',
      ],
      [
        'dumbbell',
        'dumbbell | mancuerna | mancuernas',
        'brecha | diferencia entre dos grupos',
      ],
      [
        'bump',
        'bump | bump chart | grafica de posiciones',
        'cambio de lugar | cambio de posicion | escalafon | posiciones | posicion',
      ],
      [
        'cascada',
        'cascada | waterfall | waterfall chart | grafica de cascada',
        'descomposicion | contribucion | que explica el cambio',
      ],
      [
        'caja',
        'diagrama de caja | diagramas de caja | grafica de caja | caja y bigotes | boxplot | box plot | bigotes',
        'caja | cajas | cuartiles | mediana | rango intercuartil',
      ],
      ['lollipop', 'lollipop | piruleta | grafica de paleta', ''],
      [
        'matriz',
        'matriz origen destino | matriz de origen y destino | matriz de flujos',
        'matriz | matrices | matrix | de donde a donde | origen destino',
      ],
    ] as const
  ).map(([id, aliases, familyWords]) => [
    id,
    [list(aliases), list(familyWords)],
  ]),
);

describe('HOUSE_RECIPES', () => {
  it('holds the 20 house recipes in catalog order, with unique ids', () => {
    expect(HOUSE_RECIPES.map((r) => r.id)).toEqual(IDS);
    expect(new Set(HOUSE_RECIPES.map((r) => r.id)).size).toBe(20);
  });

  it('the default recipe exists', () => {
    expect(DEFAULT_RECIPE_ID).toBe('barras');
    expect(HOUSE_RECIPES.some((r) => r.id === DEFAULT_RECIPE_ID)).toBe(true);
  });

  describe.each(HOUSE_RECIPES.map((r) => [r.id, r] as const))(
    '%s',
    (_id, recipe) => {
      it('has a family and at least one alias (family words may be empty)', () => {
        expect(recipe.family.length).toBeGreaterThan(0);
        expect(recipe.aliases.length).toBeGreaterThan(0);
        expect(Array.isArray(recipe.familyWords)).toBe(true);
      });

      it('its terms are in normalised form', () => {
        for (const term of [...recipe.aliases, ...recipe.familyWords]) {
          expect(normalizeText(term)).toBe(term);
        }
      });

      it('builds no HTML from text', () => {
        for (const name of [
          'innerHTML',
          'insertAdjacentHTML',
          'outerHTML',
          'document.write',
        ]) {
          expect({ name, found: recipe.code.includes(name) }).toEqual({
            name,
            found: false,
          });
        }
      });

      it('its code is non-empty, at most 4,600 characters and returns an element', () => {
        expect(recipe.code.trim().length).toBeGreaterThan(0);
        expect(recipe.code.length).toBeLessThanOrEqual(4600);
        expect(recipe.code).toContain('return');
        expect(recipe.code.startsWith('// Filas:')).toBe(true);
      });

      it('never reads T.serie without a fallback and never assigns into T', () => {
        const code = withoutLineComments(recipe.code);
        expect(code).not.toMatch(/\bT\.serie\b(?!\s*\?\?(?!=))/);
        expect(code).not.toMatch(
          /(?<![\w$.])T(?:\.[\w$]+|\[[^\]]*\])+\s*(?:\*\*|<<|>>>?|\?\?|&&|\|\||[-+*/%&|^])?=(?![=>])/,
        );
      });

      it('uses none of the names the chart frame lacks', () => {
        for (const name of MISSING_NAMES) {
          expect({ name, found: recipe.code.includes(name) }).toEqual({
            name,
            found: false,
          });
        }
      });

      it('uses globoHTML only when it defines it', () => {
        if (recipe.code.includes('globoHTML')) {
          expect(recipe.code).toMatch(
            /(?:function\s+globoHTML\b|(?:const|let|var)\s+globoHTML\s*=)/,
          );
        }
      });

      it('has no triple backtick (it goes inside a fenced block)', () => {
        expect(recipe.code).not.toContain('```');
      });
    },
  );

  it('holds exactly these terms', () => {
    expect(
      Object.fromEntries(
        HOUSE_RECIPES.map((r) => [r.id, [r.aliases, r.familyWords]]),
      ),
    ).toEqual(TERMS);
  });

  it('no alias or family word belongs to two recipes (normalised, plural endings included)', () => {
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const recipe of HOUSE_RECIPES) {
      const terms = new Set(
        [...recipe.aliases, ...recipe.familyWords].map(normalizeText),
      );
      for (const term of terms) {
        for (const form of [term, `${term}s`, `${term}es`]) {
          const other = owner.get(form);
          if (other && other !== recipe.id) {
            clashes.push(`${form}: ${other} / ${recipe.id}`);
          }
        }
        if (!owner.has(term)) owner.set(term, recipe.id);
      }
    }
    expect(clashes).toEqual([]);
  });
});

describe('pickRecipe', () => {
  it.each<[string, string[], string]>([
    ['slope by its alias', ['Haz una gráfica de pendiente'], 'pendiente'],
    ['sankey by the longest alias', ['un diagrama de sankey'], 'sankey'],
    [
      'a family word when there is no alias',
      ['¿Cómo se distribuye el ingreso?'],
      'histograma',
    ],
    ['«mapa de calor» beats «mapa»', ['un mapa de calor'], 'heatmap'],
    ['«mapa» alone is the choropleth', ['un mapa por estado'], 'coropleta'],
    [
      'an earlier message when the last has none',
      ['hazla', 'quiero una pendiente'],
      'pendiente',
    ],
    ['nothing matches: the default', ['hola'], 'barras'],
    ['no texts: the default', [], 'barras'],
    ['«encaja» does not match «caja»', ['esto encaja bien'], 'barras'],
    ['accents and capitals', ['GRÁFICA DE LÍNEAS'], 'lineas'],
    ['plural ending «es»', ['dos histogramas'], 'histograma'],
    ['«barras apiladas» beats «barras»', ['barras apiladas'], 'apiladas'],
    ['equal hits: the earlier in the text', ['barras y lineas'], 'barras'],
    [
      'the most recent text wins over an older one',
      ['ahora un treemap', 'un sankey'],
      'treemap',
    ],
    [
      'a family word in the latest text beats an alias in an older one',
      ['compara la evolucion', 'un boxplot'],
      'lineas',
    ],
    [
      'an alias beats a family word in the same text',
      ['la evolucion en un boxplot'],
      'caja',
    ],
    [
      '«barras apiladas» beats the generic «grafica de barras»',
      ['Hazme una gráfica de barras apiladas por sexo'],
      'apiladas',
    ],
    [
      '«barras de error» beats the generic «grafica de barras»',
      ['Gráfica de barras de error por entidad'],
      'puntos-intervalo',
    ],
    [
      'among equal hits the earlier in the text wins',
      ['Líneas o barras, lo que sea mejor'],
      'lineas',
    ],
    [
      'the same, the other way round',
      ['barras o líneas, lo que sea mejor'],
      'barras',
    ],
    [
      'an identifier matches nothing',
      ['Grafica el total de tabla_hogares por estado'],
      'barras',
    ],
    ['an irregular plural is its own term', ['dos matrices'], 'matriz'],
    [
      '«matriz de origen y destino»',
      ['Haz dos matrices de origen y destino por año'],
      'matriz',
    ],
    ['a phrase across line breaks', ['un mapa  de\ncalor'], 'heatmap'],
    [
      'the text after 2,000 characters is not read',
      [`${'hola '.repeat(400)}un sankey`],
      'barras',
    ],
    ['English alias', ['a bar chart please'], 'barras'],
    ['box plot with a plural', ['two box plots'], 'caja'],
    [
      '«mapa» is an alias: it beats the family word «mediana»',
      ['Un mapa de los municipios con la mediana del ingreso'],
      'coropleta',
    ],
    ['«slope» alone is a family word', ['the slope of income'], 'pendiente'],
    [
      'an alias of another recipe beats «slope»',
      ['the slope as a scatter'],
      'dispersion',
    ],
    ['«kpi» is a family word', ['el kpi del mes'], 'cifra'],
    [
      '«origen destino» is a family word',
      ['los viajes origen destino'],
      'matriz',
    ],
    ['«serie de tiempo» is a family word', ['una serie de tiempo'], 'lineas'],
  ])('%s', (_label, texts, id) => {
    expect(pickRecipe(texts).id).toBe(id);
  });
});

describe('recipe files', () => {
  const read = (file: string) => readFileSync(join(__dirname, file), 'utf8');
  const code = (id: string) => HOUSE_RECIPES.find((r) => r.id === id)!.code;

  it.each(IDS)('the header of %s.ts says the file is the source', (id) => {
    const [first, second] = read(`${id}.ts`).split('\n');
    expect(first).toBe(
      `// House recipe "${id}", prepared for the chart frame of the app. Edit it here: this file is the source.`,
    );
    expect(second).toBe(
      '// Inside the template literal, backslashes, backticks and ${ are escaped.',
    );
  });

  it('the header of recipes.generated.ts says the file is the source of the terms', () => {
    const [first, second] = read('recipes.generated.ts').split('\n');
    expect(first).toBe(
      '// The house recipes and their terms (aliases, familyWords), in tie-break order.',
    );
    expect(second).toBe(
      "// Edit the terms here: this file is the source. Each recipe's code lives in its own <id>.ts.",
    );
  });

  it('cascada has no fixed base: its value axis comes from the data', () => {
    const cascada = code('cascada');
    expect(cascada).not.toMatch(/\b15000\b|\b19000\b/);
    expect(cascada).toContain(
      'const bajo = d3.min(datos, (d) => (d.tipo === "total" ? d.fin : Math.min(d.inicio, d.fin)))',
    );
    expect(cascada).toContain(
      'const alto = d3.max(datos, (d) => (d.tipo === "total" ? d.fin : Math.max(d.inicio, d.fin)))',
    );
    expect(cascada).toContain('domain: [BASE, TECHO]');
    expect(cascada).toContain('(d.tipo === "total" ? BASE : d.inicio)');
  });

  it.each(['histograma', 'caja', 'bump'])(
    '%s sketches its SQL reading FROM input, with ORDER BY',
    (id) => {
      const sql = code(id)
        .split('\n')
        .filter((line) => line.startsWith('// SQL:'));
      expect(sql).toHaveLength(1);
      expect(sql[0]).toContain('FROM input');
      expect(sql[0]).toContain('ORDER BY');
    },
  );
});
