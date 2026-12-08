// House recipe "histograma", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: tramo (inicio del tramo de ingreso), ancho (tamaño del tramo), personas (suma del factor); una fila por tramo
// SQL: SELECT floor(ingreso / 2000) * 2000 AS tramo, 2000 AS ancho, sum(factor) AS personas FROM input GROUP BY 1 ORDER BY 1
const TONO = T.serie ?? T.rojo
const filas = [...datos].sort((a, b) => a.tramo - b.tramo)
// Mediana interpolada dentro del tramo donde la suma acumulada pasa de la mitad.
const total = d3.sum(filas, (d) => d.personas)
let acumulado = 0
const t = filas.find((d) => (acumulado += d.personas) >= total / 2)
const mediana = t.tramo + t.ancho * (1 - (acumulado - total / 2) / t.personas)
return Plot.plot({
  title: titulo("Ingreso mensual de las personas que trabajan"),
  subtitle: subtitulo(\`2024 · línea punteada: mediana, \${formatear(mediana, "pesos")}\`),
  caption: pie("INEGI, ENOE 2024 (datos de ejemplo). Cada barra suma a las personas en un tramo de $2,000."),
  style: ESTILO, width: Math.max(width, 560), height: 300,
  marginTop: 10, marginRight: 12, marginBottom: 46, marginLeft: 58,
  x: { label: "Ingreso mensual →", tickFormat: (d) => \`$\${punto(d / 1000)} mil\` },
  y: { grid: true, label: "↑ Personas", tickFormat: poblacion },
  marks: [
    Plot.rectY(filas, { x1: "tramo", x2: (d) => d.tramo + d.ancho, y: "personas", fill: TONO, fillOpacity: 0.9, inset: 0.5,
      tip: { ...GLOBO }, title: (d) => \`\${formatear(d.tramo, "pesos")} a \${formatear(d.tramo + d.ancho, "pesos")}\\n\${poblacion(d.personas)} personas\` }),
    Plot.ruleY([0], { stroke: T.gris.regla }),
    Plot.ruleX([mediana], { stroke: T.gris.tinta, strokeDasharray: "5 3", strokeWidth: 1.2 }),
  ],
})`;
