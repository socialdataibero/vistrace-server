// House recipe "dumbbell", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: fila (texto: la categoría), serie (uno de los dos grupos), valor (porcentaje); dos filas por categoría
const SERIES = ["Población indígena", "Resto de la población"]
const filas = [...new Set(datos.map((d) => d.fila))]
const pares = d3.groups(datos, (d) => d.fila).map(([fila, v]) => ({ fila,
  a: v.find((d) => d.serie === SERIES[0])?.valor, b: v.find((d) => d.serie === SERIES[1])?.valor }))
const orden = pares.sort((p, q) => (q.b - q.a) - (p.b - p.a)).map((p) => p.fila) // por brecha
const alto = filas.length > 12 ? 19 : 34
return Plot.plot({
  title: titulo("Hogares con internet, población indígena y resto"),
  subtitle: subtitulo("2024 · ordenado por brecha"),
  caption: pie("INEGI, ENIGH 2024 (datos de ejemplo). Cada punto es el porcentaje de hogares de un grupo; la línea une a los dos."),
  style: ESTILO, width: Math.max(width, 560), height: filas.length * alto + 96,
  marginTop: 44, marginRight: 44, marginBottom: 36, marginLeft: 150,
  x: { axis: "top", grid: true, domain: [0, 100], label: "% →" },
  y: { label: null, domain: orden },
  color: { domain: SERIES, range: T.categorica.slice(0, 2), legend: true },
  marks: [
    Plot.link(pares, { y: "fila", x1: "a", x2: "b", stroke: T.gris.fondo, strokeWidth: 3.2, strokeLinecap: "round" }),
    Plot.dot(datos, { y: "fila", x: "valor", fill: "serie", r: 5.5, stroke: T.superficie, strokeWidth: 0.8 }),
    Plot.text(datos, { y: "fila", x: "valor", dy: -11, fontSize: TIPO.etiqueta, fill: "currentColor", ...HALO,
      text: (d) => punto(d.valor, 1) }),
    Plot.dot(datos, Plot.pointerY({ y: "fila", x: "valor", r: 8, fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6, maxRadius: Infinity })),
    Plot.tip(datos, Plot.pointerY({ y: "fila", x: "valor", maxRadius: Infinity, ...GLOBO,
      title: (d) => \`\${d.fila}\\n\${d.serie}\\n\${formatear(d.valor)}\` })),
  ],
})`;
