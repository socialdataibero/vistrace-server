// House recipe "matriz", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: origen (texto), destino (texto), personas (número, o null en la diagonal); una fila por par origen-destino
const lugares = [...new Set(datos.map((d) => d.origen))]
return Plot.plot({
  title: titulo("Migración entre estados"),
  subtitle: subtitulo("2015 - 2020 · filas: de dónde salieron; columnas: a dónde llegaron"),
  caption: pie("INEGI, Censo 2020 (datos de ejemplo). Cada celda son las personas que se mudaron de la fila a la columna."),
  style: ESTILO, width: Math.max(width, 560), height: lugares.length * 36 + 150,
  marginTop: 120, marginRight: 20, marginBottom: 10, marginLeft: 130,
  x: { axis: "top", label: null, domain: lugares, tickRotate: -40 },
  y: { label: null, domain: lugares },
  color: { type: "sqrt", domain: [0, 250000], range: T.relleno, unknown: T.gris.rejilla, legend: true, label: "Personas" },
  marks: [
    Plot.cell(datos, { x: "destino", y: "origen", fill: "personas", inset: 1 }),
    Plot.cell(datos, Plot.pointer({ x: "destino", y: "origen", fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6 })),
    Plot.tip(datos, Plot.pointer({ x: "destino", y: "origen", ...GLOBO,
      title: (d) => \`\${d.origen} → \${d.destino}\\n\${d.personas == null ? "misma entidad" : \`\${poblacion(d.personas)} personas\`}\` })),
  ],
})`;
