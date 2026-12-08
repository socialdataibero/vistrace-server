import { chartMode, ChartModeInput } from './chart-mode';
import { pickRecipe } from './recipes';

const user = (content: string) => ({ role: 'user', content });
const assistant = (content: string) => ({ role: 'assistant', content });

describe('chartMode', () => {
  it.each<[string, ChartModeInput, boolean, boolean]>([
    [
      'a chart word in the last message',
      { messages: [user('Haz una gráfica de ventas')] },
      true,
      true,
    ],
    [
      'a chart word only in the message before',
      {
        messages: [
          user('quiero visualizar las ventas'),
          assistant('¿De qué año?'),
          user('2024'),
        ],
      },
      true,
      true,
    ],
    [
      'a chart word only in the third-last user message',
      {
        messages: [
          user('dibuja las ventas'),
          assistant('listo'),
          user('gracias'),
          assistant('de nada'),
          user('hola'),
        ],
      },
      false,
      false,
    ],
    [
      'assistant messages never count',
      { messages: [assistant('Puedo hacer una gráfica'), user('hola')] },
      false,
      false,
    ],
    [
      'a code chart on the page turns it on without words',
      {
        messages: [user('hola')],
        existingNodes: [{ kind: 'from' }, { kind: 'code-chart' }],
      },
      true,
      false,
    ],
    [
      'a kind that is not exactly "code-chart" does not count',
      {
        messages: [user('hola')],
        existingNodes: [{ kind: {} }, { kind: 'CODE-CHART' }, {}],
      },
      false,
      false,
    ],
    ['capitals', { messages: [user('UNA GRAFICA')] }, true, true],
    ['accents', { messages: [user('Dibújalo')] }, true, true],
    ['visualización', { messages: [user('una visualización')] }, true, true],
    ['código', { messages: [user('con código')] }, true, true],
    ['d3 as a word', { messages: [user('usa D3, por favor')] }, true, true],
    ['d3 inside a word', { messages: [user('el folio abcd3x')] }, false, false],
    ['plot', { messages: [user('with Observable Plot')] }, true, true],
    ['mapa', { messages: [user('un mapa por estado')] }, true, true],
    ['diagrama', { messages: [user('un diagrama')] }, true, true],
    ['chart', { messages: [user('a chart')] }, true, true],
    ['graph', { messages: [user('a graph')] }, true, true],
    ['a recipe alias', { messages: [user('un sankey')] }, true, true],
    [
      'a recipe family word never opens it',
      { messages: [user('compara los estados')] },
      false,
      false,
    ],
    ['no words and no nodes', { messages: [user('Hello')] }, false, false],
    ['no messages', { messages: [] }, false, false],
  ])('%s', (_label, input, on, byWords) => {
    expect(chartMode(input)).toEqual(expect.objectContaining({ on, byWords }));
  });

  it('keeps the last two user messages, most recent first', () => {
    const mode = chartMode({
      messages: [
        user('uno'),
        assistant('a'),
        user('dos'),
        assistant('b'),
        user('tres'),
      ],
    });
    expect(mode.recentUserTexts).toEqual(['tres', 'dos']);
  });

  it('ignores messages whose content is not a string', () => {
    const mode = chartMode({
      messages: [
        user('una gráfica'),
        { role: 'user', content: 42 as unknown as string },
      ],
    });
    expect(mode).toEqual({
      on: true,
      byWords: true,
      recentUserTexts: ['una gráfica'],
    });
  });
});

describe('chartMode: the chart pattern', () => {
  it.each<[string, boolean]>([
    ['Grafica las ventas', true],
    ['quiero visualizarlo', true],
    ['Dibújame algo', true],
    ['usa d3', true],
    ['Plot the income by state', true],
    ['a bar chart', true],
    ['a graph of sales', true],
    ['un mapa', true],
    ['dos mapas', true],
    ['un diagrama', true],
    ['Una pirámide de población', true],
    ['Ilustra cómo cambian', true],
    ['hazlo con código', true],
    ['desde código', true],
    ['mediante código', true],
    ['usando código', true],
    ['en código d3', true],
    ['código Plot', true],
    ['with code', true],
    ['from code', true],
    ['in code', true],
    ['Normaliza los datos demográficos por entidad', false],
    ['Compute the geographic breakdown of sales', false],
    ['Agrega el código postal como texto', false],
    ['el código de municipio', false],
    ['un paragraph', false],
    ['las figuras del informe', false],
    ['Haz una figura con los casos', false],
    ['Haz un ranking con código SQL', false],
    ['Agrégalo con código postal', false],
    ['Únelas con código de municipio', false],
    ['Únelas con código del municipio', false],
    ['Hazlo con código, por favor', true],
    ['con código Plot', true],
    ['el mapamundi', false],
    ['tabla_grafica', false],
  ])('«%s» → %s', (text, expected) => {
    expect(chartMode({ messages: [user(text)] }).byWords).toBe(expected);
  });

  it('looks only at the first 2,000 characters of each message', () => {
    const late = `${'hola '.repeat(400)}una gráfica`;
    expect(chartMode({ messages: [user(late)] }).byWords).toBe(false);
  });

  it('two 10 MB messages are read in a few milliseconds', () => {
    const big = 'Hola sin palabras '.repeat(600000);
    const start = Date.now();
    const mode = chartMode({ messages: [user(big), user(big)] });
    pickRecipe(mode.recentUserTexts);
    expect(Date.now() - start).toBeLessThan(100);
    expect(mode.recentUserTexts.every((t) => t.length <= 2000)).toBe(true);
  });
});

describe('chartMode: wrong shapes never throw', () => {
  it.each<[string, unknown]>([
    ['an object', {}],
    ['an object with length', { length: 0 }],
    ['a string', 'abc'],
    ['null', null],
    ['a number', 3],
  ])('existingNodes that is %s counts as empty', (_label, existingNodes) => {
    const input = {
      messages: [user('hola')],
      existingNodes,
    } as unknown as ChartModeInput;
    expect(chartMode(input)).toEqual({
      on: false,
      byWords: false,
      recentUserTexts: ['hola'],
    });
  });

  it('entries that are not objects are skipped', () => {
    const input = {
      messages: [user('hola')],
      existingNodes: [null, 3, 'code-chart', { kind: 'code-chart' }],
    } as unknown as ChartModeInput;
    expect(chartMode(input).on).toBe(true);
  });

  it('messages that are not an array, or odd entries, count as no messages', () => {
    for (const messages of [undefined, null, {}, 'x', [null, 3, {}]]) {
      const input = { messages } as unknown as ChartModeInput;
      expect(chartMode(input)).toEqual({
        on: false,
        byWords: false,
        recentUserTexts: [],
      });
    }
  });
});

describe('chart mode and example for chart requests and data requests', () => {
  it.each<[string, string | null]>([
    ['Hazme una gráfica de barras apiladas por sexo', 'apiladas'],
    ['Gráfica de barras de error por entidad', 'puntos-intervalo'],
    ['Gráfica de pendiente de la pobreza entre 2018 y 2024', 'pendiente'],
    ['Diagrama de sankey de la migración', 'sankey'],
    ['Matriz origen-destino de la migración', 'matriz'],
    [
      'Hazme una tabla con la pobreza y una barrita en cada fila',
      'tabla-barras',
    ],
    ['Quiero una cifra grande con el ingreso total', 'cifra'],
    ['Pon un KPI grande con el total de ventas', 'cifra'],
    ['Un indicador grande con el total de casos', 'cifra'],
    ['Compara los ingresos por región. Hazlo con código.', 'barras'],
    ['Pinta la pobreza en el mapa de México', 'coropleta'],
    ['Un mapa de calor de ventas por mes y región', 'heatmap'],
    ['quiero crear una gráfica desde código', 'barras'],
    ['Grafica la distribución del ingreso', 'histograma'],
    ['Líneas o barras, lo que sea mejor, pero en una gráfica', 'lineas'],
    ['¿Cómo se distribuye el ingreso de los hogares?', null],
    ['Filtra las ventas del canal En línea y muéstrame una tabla', null],
    ['Ordena la tabla por valor', null],
    ['Calcula la mediana del ingreso por hogar', null],
    ['¿Qué pasos quedan pendientes?', null],
    ['Agrega el código postal como texto', null],
    ['Normaliza los datos demográficos por entidad', null],
    ['Compute the geographic breakdown of sales by region', null],
    ['Quita las barras diagonales de las fechas', null],
    ['Cuenta cuántos registros tienen vacío el campo caja', null],
    ['Grafica el total de tabla_hogares por estado', 'barras'],
    ['Una pirámide de población por sexo y edad', 'barras'],
    ['Un mapa de los municipios con la mediana del ingreso', 'coropleta'],
    ['Haz un ranking con código SQL', null],
    ['Compute the slope of income vs age', null],
    ['Calcula el KPI de ventas por mes', null],
    ['Agrega una columna con la figura jurídica', null],
    ['Calcula los viajes origen destino por municipio', null],
    ['Calcula el time series forecast', null],
    ['Una slope chart del ingreso entre 2018 y 2024', 'pendiente'],
    ['Una gráfica con el KPI de ventas', 'cifra'],
    ['Una serie de tiempo del desempleo en una gráfica', 'lineas'],
  ])('«%s» → %s', (message, example) => {
    const mode = chartMode({ messages: [user(message)] });
    expect(mode.byWords).toBe(example !== null);
    expect(mode.on).toBe(example !== null);
    if (example !== null) {
      expect(pickRecipe(mode.recentUserTexts).id).toBe(example);
    }
  });
});

// Ordinary data requests and chart requests that measure the gate.
const ORDINARY = [
  'Filtra la tabla para quedarte solo con 2023',
  'Une las dos tablas por la clave de entidad',
  '¿Cuántas filas tiene el archivo?',
  'Elimina las columnas vacías',
  'Renombra la columna ingreso_total a ingreso',
  'Calcula la mediana del ingreso por hogar',
  'Compara el promedio de 2022 con el de 2023',
  '¿Qué significa la cifra de 3.1 que aparece en el resumen?',
  'Cuenta cuántos registros tienen vacío el campo caja',
  '¿Qué pasos quedan pendientes?',
  'Agrupa por estado y suma la migración interna',
  'Quita las barras diagonales de las fechas',
  'Explícame qué hace este paso de SQL',
  'Ordena el ranking de municipios por población',
  'Calcula la tasa de crecimiento por año',
  'Haz un listado de los municipios sin datos',
  'Recodifica con un mapa de valores: 1 = Sí, 2 = No',
  'Crea una línea base con el promedio de 2019',
  'Cruza la tabla de hogares con la de personas',
  'Calcula la proporción de mujeres en cada municipio',
  'Agrega el código postal como texto',
  'Normaliza los datos demográficos por entidad',
  'Calcula la brecha salarial entre hombres y mujeres',
  'Saca el margen de error de la encuesta',
  'Filtra los registros con flujo de efectivo negativo',
  'Join the sales table with the customers table on customer_id',
  'Count the rows where the status is pending',
  'Remove the trailing line breaks in the comments column',
  'Compute the geographic breakdown of sales by region',
  'Elimina los registros duplicados',
];
const CHARTS = [
  'Muéstrame cómo cambió el desempleo de 2015 a 2024',
  'Quiero ver la evolución del PIB por trimestre',
  'Pon las ventas por región en barras',
  'Hazme un histograma de la edad',
  'Un pastel con la participación de cada partido',
  'Una pirámide de población por sexo y edad',
  'Un diagrama de caja del ingreso por región',
  'Haz un mapa de calor de delitos por mes y estado',
  'Pinta la tendencia de las ventas mensuales',
  'Show me sales over time as a line',
  'Plot the income by state',
  'Make a pie of market share',
  'Visualize the correlation between age and income',
  'Muéstrame cómo se relacionan la escolaridad y el ingreso con puntos',
  'Muestra en barras horizontales los 10 estados con más homicidios',
  'Un sankey de origen a destino',
  'Haz un treemap del gasto por dependencia',
  'Dibuja la población por entidad',
  'Pon un KPI grande con el total de ventas',
  'Haz un waffle de cuántos de cada 100 votaron',
  'Ponlo en un pay por categoría',
  'Una dona con el porcentaje por género',
  'Quiero ver la serie mensual en un área apilada',
  'Show a scatter of price vs size',
  'Make a heatmap of hours by weekday',
  'Compare the two years side by side as bars',
  'Show the trend of unemployment over the years',
  'Display the share of each category as a donut',
  'Haz una figura con el número de casos por año',
  'Ilustra cómo cambian las posiciones de los equipos cada temporada',
];

describe('chart mode on 60 messages', () => {
  const opens = (message: string) =>
    chartMode({ messages: [user(message)] }).byWords;

  it('opens on at most 3 of the 30 ordinary messages, and these are they', () => {
    const falsePositives = ORDINARY.filter(opens);
    expect(falsePositives.length).toBeLessThanOrEqual(3);
    expect(falsePositives).toEqual([
      'Recodifica con un mapa de valores: 1 = Sí, 2 = No',
    ]);
  });

  it('opens on these chart requests (the others get the catalog chart rules)', () => {
    expect(CHARTS.filter(opens)).toEqual([
      'Hazme un histograma de la edad',
      'Una pirámide de población por sexo y edad',
      'Un diagrama de caja del ingreso por región',
      'Haz un mapa de calor de delitos por mes y estado',
      'Plot the income by state',
      'Visualize the correlation between age and income',
      'Muestra en barras horizontales los 10 estados con más homicidios',
      'Un sankey de origen a destino',
      'Haz un treemap del gasto por dependencia',
      'Dibuja la población por entidad',
      'Pon un KPI grande con el total de ventas',
      'Haz un waffle de cuántos de cada 100 votaron',
      'Quiero ver la serie mensual en un área apilada',
      'Show a scatter of price vs size',
      'Make a heatmap of hours by weekday',
      'Ilustra cómo cambian las posiciones de los equipos cada temporada',
    ]);
  });
});
