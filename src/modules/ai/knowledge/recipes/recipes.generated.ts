// The house recipes and their terms (aliases, familyWords), in tie-break order.
// Edit the terms here: this file is the source. Each recipe's code lives in its own <id>.ts.

import { code as barras } from './barras';
import { code as lineas } from './lineas';
import { code as dispersion } from './dispersion';
import { code as apiladas } from './apiladas';
import { code as heatmap } from './heatmap';
import { code as puntosIntervalo } from './puntos-intervalo';
import { code as histograma } from './histograma';
import { code as coropleta } from './coropleta';
import { code as sankey } from './sankey';
import { code as treemap } from './treemap';
import { code as tablaBarras } from './tabla-barras';
import { code as cifra } from './cifra';
import { code as waffle } from './waffle';
import { code as pendiente } from './pendiente';
import { code as dumbbell } from './dumbbell';
import { code as bump } from './bump';
import { code as cascada } from './cascada';
import { code as caja } from './caja';
import { code as lollipop } from './lollipop';
import { code as matriz } from './matriz';

export const HOUSE_RECIPES: {
  id: string;
  family: string;
  aliases: string[];
  familyWords: string[];
  code: string;
}[] = [
  {
    id: 'barras',
    family: 'comparacion',
    aliases: [
      'grafica de barras',
      'grafico de barras',
      'graficas de barras',
      'bar chart',
      'barras horizontales',
      'barras verticales',
    ],
    familyWords: [
      'barras',
      'barra',
      'bars',
      'comparar',
      'compara',
      'comparacion',
      'ranking',
    ],
    code: barras,
  },
  {
    id: 'lineas',
    family: 'tiempo',
    aliases: ['grafica de lineas', 'grafico de lineas', 'line chart'],
    familyWords: [
      'lineas',
      'linea',
      'evolucion',
      'tendencia',
      'a lo largo del tiempo',
      'trend',
      'serie de tiempo',
      'series de tiempo',
      'serie temporal',
      'time series',
    ],
    code: lineas,
  },
  {
    id: 'dispersion',
    family: 'correlacion',
    aliases: [
      'diagrama de dispersion',
      'grafica de dispersion',
      'scatter',
      'scatterplot',
      'scatter plot',
      'nube de puntos',
    ],
    familyWords: [
      'dispersion',
      'relacion entre',
      'correlacion',
      'se relaciona',
      'se relacionan',
    ],
    code: dispersion,
  },
  {
    id: 'apiladas',
    family: 'parte-todo',
    aliases: [
      'barras apiladas',
      'apiladas',
      'apilada',
      'stacked bar',
      'stacked bars',
      'stacked',
    ],
    familyWords: ['parte del total', 'composicion', 'reparto', 'proporcion'],
    code: apiladas,
  },
  {
    id: 'heatmap',
    family: 'comparacion',
    aliases: ['heatmap', 'heat map', 'mapa de calor'],
    familyWords: ['cruce', 'cruzar'],
    code: heatmap,
  },
  {
    id: 'puntos-intervalo',
    family: 'precision',
    aliases: [
      'barras de error',
      'error bars',
      'puntos e intervalo',
      'grafica de intervalos',
    ],
    familyWords: [
      'intervalo de confianza',
      'intervalos de confianza',
      'precision',
      'margen de error',
      'incertidumbre',
      'error estandar',
    ],
    code: puntosIntervalo,
  },
  {
    id: 'histograma',
    family: 'distribucion',
    aliases: ['histograma', 'histogram'],
    familyWords: ['distribucion', 'se distribuye', 'distribuyen'],
    code: histograma,
  },
  {
    id: 'coropleta',
    family: 'mapas',
    aliases: ['coropleta', 'choropleth', 'mapa coropletico', 'mapa', 'mapas'],
    familyWords: ['geografica', 'geografico', 'territorial'],
    code: coropleta,
  },
  {
    id: 'sankey',
    family: 'flujo',
    aliases: ['sankey', 'diagrama de sankey', 'aluvial', 'alluvial'],
    familyWords: ['flujo', 'flujos', 'transicion'],
    code: sankey,
  },
  {
    id: 'treemap',
    family: 'parte-todo',
    aliases: ['treemap', 'tree map', 'mapa de arbol', 'rectangulos anidados'],
    familyWords: ['jerarquia', 'jerarquica', 'anidado'],
    code: treemap,
  },
  {
    id: 'tabla-barras',
    family: 'tablas',
    aliases: [
      'tabla de barras',
      'tabla con barras',
      'barrita',
      'barritas',
      'minigrafica',
      'minigraficas',
      'sparkline',
      'sparklines',
    ],
    familyWords: ['tabla', 'table', 'listado', 'detalle por fila'],
    code: tablaBarras,
  },
  {
    id: 'cifra',
    family: 'comparacion',
    aliases: [
      'numero grande',
      'big number',
      'cifra grande',
      'cifra destacada',
      'kpi grande',
      'indicador grande',
    ],
    familyWords: ['cifra', 'dato clave', 'un solo numero', 'kpi'],
    code: cifra,
  },
  {
    id: 'waffle',
    family: 'unidades',
    aliases: ['waffle', 'waffle chart', 'cuadritos'],
    familyWords: ['de cada 100', 'de cada cien'],
    code: waffle,
  },
  {
    id: 'pendiente',
    family: 'tiempo',
    aliases: [
      'grafica de pendiente',
      'grafico de pendiente',
      'grafica de pendientes',
      'slopegraph',
      'slope chart',
    ],
    familyWords: ['pendiente', 'antes y despues', 'dos momentos', 'slope'],
    code: pendiente,
  },
  {
    id: 'dumbbell',
    family: 'comparacion',
    aliases: ['dumbbell', 'mancuerna', 'mancuernas'],
    familyWords: ['brecha', 'diferencia entre dos grupos'],
    code: dumbbell,
  },
  {
    id: 'bump',
    family: 'tiempo',
    aliases: ['bump', 'bump chart', 'grafica de posiciones'],
    familyWords: [
      'cambio de lugar',
      'cambio de posicion',
      'escalafon',
      'posiciones',
      'posicion',
    ],
    code: bump,
  },
  {
    id: 'cascada',
    family: 'parte-todo',
    aliases: ['cascada', 'waterfall', 'waterfall chart', 'grafica de cascada'],
    familyWords: ['descomposicion', 'contribucion', 'que explica el cambio'],
    code: cascada,
  },
  {
    id: 'caja',
    family: 'distribucion',
    aliases: [
      'diagrama de caja',
      'diagramas de caja',
      'grafica de caja',
      'caja y bigotes',
      'boxplot',
      'box plot',
      'bigotes',
    ],
    familyWords: [
      'caja',
      'cajas',
      'cuartiles',
      'mediana',
      'rango intercuartil',
    ],
    code: caja,
  },
  {
    id: 'lollipop',
    family: 'comparacion',
    aliases: ['lollipop', 'piruleta', 'grafica de paleta'],
    familyWords: [],
    code: lollipop,
  },
  {
    id: 'matriz',
    family: 'flujo',
    aliases: [
      'matriz origen destino',
      'matriz de origen y destino',
      'matriz de flujos',
    ],
    familyWords: [
      'matriz',
      'matrices',
      'matrix',
      'de donde a donde',
      'origen destino',
    ],
    code: matriz,
  },
];
