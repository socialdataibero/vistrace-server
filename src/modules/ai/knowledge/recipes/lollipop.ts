// House recipe "lollipop", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: entidad (texto), valor (porcentaje); una fila por entidad
const TONO = T.serie ?? T.rojo
const ELEGIDA = "Oaxaca"
return Plot.plot({
  title: titulo("Hogares con internet por entidad"),
  subtitle: subtitulo("2024 · resaltada: Oaxaca"),
  caption: pie("INEGI, ENDUTIH 2024 (datos de ejemplo). Cada punto es el porcentaje de hogares de una entidad."),
  style: ESTILO, width: Math.max(width, 560), height: Math.max(320, datos.length * 18 + 96),
  marginTop: 34, marginRight: 56, marginBottom: 44, marginLeft: 150,
  x: { grid: true, label: "% →", domain: [0, 100] },
  y: { label: null, tickSize: 0 },
  marks: [
    // sort ordena el eje y de mayor a menor valor.
    Plot.ruleY(datos, { y: "entidad", x1: 0, x2: "valor", sort: { y: "-x2" }, stroke: T.gris.fondo, strokeWidth: 2 }),
    Plot.dot(datos, { y: "entidad", x: "valor", r: 5, stroke: T.superficie, strokeWidth: 1,
      fill: (d) => (d.entidad === ELEGIDA ? TONO : T.gris.tinta) }),
    Plot.text(datos, { y: "entidad", x: "valor", textAnchor: "start", dx: 9, fontSize: TIPO.etiqueta, fill: "currentColor",
      text: (d) => punto(d.valor) }),
    Plot.dot(datos, Plot.pointerY({ y: "entidad", x: "valor", r: 8, fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6, maxRadius: Infinity })),
    Plot.tip(datos, Plot.pointerY({ y: "entidad", x: "valor", maxRadius: Infinity, ...GLOBO,
      title: (d) => \`\${d.entidad}\\n\${formatear(d.valor)}\` })),
  ],
})`;
