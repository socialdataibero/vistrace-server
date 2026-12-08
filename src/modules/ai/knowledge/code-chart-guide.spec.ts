import * as guide from './code-chart-guide';
import { CODE_CHART_GUIDE, houseExample } from './code-chart-guide';
import { HOUSE_RECIPES } from './recipes';

describe('CODE_CHART_GUIDE', () => {
  it('is the only text export besides houseExample (no always-on rules)', () => {
    expect(Object.keys(guide).sort()).toEqual([
      'CODE_CHART_GUIDE',
      'houseExample',
    ]);
  });

  it('starts with its heading and holds every part, in order', () => {
    expect(CODE_CHART_GUIDE.startsWith('## Code charts\n\n')).toBe(true);
    let from = 0;
    for (const part of [
      '\n\nWhen to use it\n',
      '\n\nPlan shape\n',
      '\n\nThe code\n',
      '\n\nForms\n',
      '\n\nBe honest\n',
      '\n\nCorrections\n',
    ]) {
      const at = CODE_CHART_GUIDE.indexOf(part, from);
      expect({ part, found: at >= 0 }).toEqual({ part, found: true });
      from = at;
    }
    expect(
      CODE_CHART_GUIDE.endsWith(
        '- replaces only changes code. If the data must change (another column or another aggregation), add a new sql step and a new code chart, and say so.',
      ),
    ).toBe(true);
  });

  it.each([
    'Observable Plot 0.6.17 or d3 7.9 (d3.sankey and topojson are loaded too)',
    'In every other case use a catalog chart (chartType), even when an example of that form is shown below.',
    'Only the first 250 rows of the previous step reach the code.',
    'Each draw has 8 seconds.',
    'DATE and TIMESTAMP values arrive as Date objects at UTC midnight',
    'Never put row values into innerHTML or into any HTML string: create elements and set textContent.',
    'One series: const TONO = T.serie ?? T.rojo, then use TONO. T.serie may be missing: never use it without that fallback, never assign into T and never reorder its arrays in place.',
    'In Plot.text write fill: "currentColor", ...HALO',
    'These names do NOT exist here unless your code defines them: globoHTML, colorCambioTexto, entidades, paises, REJILLA_COLS, REJILLA_FILAS, azar, htl, html, svg, md, DOM, Inputs, FileAttachment, require.',
    'with node ids that tell the two sides apart ("o:" + origen, "d:" + destino)',
    'if one area fills the whole map its rings run the wrong way: reverse them.',
    '- If the code shown ends with a line that starts with "// … cut", part of it is missing: do not replace it, and say that the code is too long to change from here.',
    'T.gris.trazo, T.gris.fondo, T.gris.tinta (the darkest grey),',
    'Height: one number from about 300 to 380',
    '28 px per row when they are few, down to about 14 px when they are many, plus margins.',
    'dumbbell or slope for two moments (colour by series, or by direction with T.cambio; when colour means something add its legend; in a slope chart no y axis, the periods on top, and name and value at each end).',
    'because the same name can be on both; origin-destination matrix with Plot.cell.',
    'Values that come from the data are hidden in the message as "…".',
    'This is the one exception to the rule that only new nodes can be returned.',
    'A sankey whose origins and destinations share names (flows between the same places or states) is a code chart too',
    'at most 6 short labels',
  ])('says: %s', (sentence) => {
    expect(CODE_CHART_GUIDE).toContain(sentence);
  });

  it('is at most 9,800 characters', () => {
    expect(CODE_CHART_GUIDE.length).toBeLessThanOrEqual(9800);
  });

  it('with the largest example stays at most 13,800 characters', () => {
    const largest = Math.max(
      ...HOUSE_RECIPES.map((r) => houseExample(r).length),
    );
    expect(CODE_CHART_GUIDE.length + largest).toBeLessThanOrEqual(13800);
  });
});

describe('houseExample', () => {
  it('wraps the recipe code in a js fence under its heading', () => {
    const recipe = HOUSE_RECIPES[0];
    expect(houseExample(recipe)).toBe(
      `### House example: ${recipe.id}\n` +
        "Sample code from the house catalog, drawn over invented rows. It is here only to show how house code is written, not because a code chart is needed. Copy how it is written (helpers, marks, options). Its title, subtitle, caption, years, names, highlighted items, domains and fixed numbers belong to those invented rows: never reuse them. Write every text from the user's request and the tables in the context.\n" +
        '```js\n' +
        recipe.code +
        '\n```',
    );
  });

  it('uses the code as it is, for any recipe', () => {
    const recipe = {
      id: 'x',
      family: 'f',
      aliases: ['x'],
      familyWords: [],
      code: 'return `a${b}` // \\n',
    };
    expect(houseExample(recipe)).toContain('```js\nreturn `a${b}` // \\n\n```');
  });
});
