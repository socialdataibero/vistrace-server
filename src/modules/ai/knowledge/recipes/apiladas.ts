// House recipe "apiladas", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: grupo (texto), categoria (Estudia, Trabaja o Ninguna), valor (% del grupo; cada grupo suma 100)
const CATEGORIAS = ["Estudia", "Trabaja", "Ninguna"]
const n = new Set(datos.map((d) => d.grupo)).size
return Plot.plot({
  title: titulo("Qué hacen las personas de 15 a 24 años"),
  subtitle: subtitulo("2024 · actividad principal"),
  caption: pie("INEGI, ENOE 2024 (datos de ejemplo). Cada barra suma 100 % de las personas del grupo."),
  style: ESTILO, width: Math.max(width, 560), height: Math.max(220, n * 44 + 110),
  marginTop: 20, marginRight: 20, marginBottom: 46, marginLeft: 200,
  x: { label: "% →", domain: [0, 100] },
  y: { label: null },
  color: { domain: CATEGORIAS, range: T.categorica, legend: true },
  marks: [
    Plot.barX(datos, Plot.stackX({ y: "grupo", x: "valor", fill: "categoria", order: CATEGORIAS, insetTop: 4, insetBottom: 4,
      stroke: T.superficie, strokeWidth: 1 })),
    Plot.text(datos, Plot.stackX({ y: "grupo", x: "valor", z: "categoria", order: CATEGORIAS, text: (d) => (d.valor >= 8 ? \`\${d.valor} %\` : ""),
      fill: T.gris.papel, fontSize: TIPO.etiqueta, fontWeight: 600 })),
    Plot.barX(datos, Plot.pointerY(Plot.stackX({ y: "grupo", x: "valor", z: "categoria", order: CATEGORIAS, fill: "none",
      stroke: T.gris.tinta, strokeWidth: 1.6, insetTop: 4, insetBottom: 4, maxRadius: Infinity }))),
  ],
})`;
