// House recipe "heatmap", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: entidad (texto), anio (número), valor (porcentaje o null si no hay dato); una fila por entidad y año
return Plot.plot({
  title: titulo("Hogares con internet por entidad y edición"),
  subtitle: subtitulo("2016 - 2024 · escala fija de 0 a 100"),
  caption: pie("INEGI, ENDUTIH (datos de ejemplo). Cada celda es el porcentaje de hogares; en gris, sin dato."),
  style: ESTILO, width: Math.max(width, 560), height: Math.max(340, 8 * 30 + 124),
  marginTop: 64, marginRight: 22, marginBottom: 34, marginLeft: 120,
  x: { axis: "top", label: null, padding: 0.06, tickFormat: String },
  y: { label: null },
  color: { type: "linear", domain: [0, 100], range: T.relleno, unknown: T.gris.rejilla, legend: true, label: "%", ticks: [0, 25, 50, 75, 100] },
  marks: [
    Plot.cell(datos, { x: "anio", y: "entidad", fill: "valor", inset: 1.5 }),
    // Texto claro sobre celdas oscuras.
    Plot.text(datos, { x: "anio", y: "entidad", fontSize: TIPO.valor, fontWeight: 600,
      fill: (d) => (d.valor == null ? T.tintaSuave : d.valor >= 55 ? T.gris.papel : T.tinta),
      text: (d) => (d.valor == null ? "sin dato" : punto(d.valor)) }),
    Plot.cell(datos, Plot.pointer({ x: "anio", y: "entidad", fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6 })),
    Plot.tip(datos, Plot.pointer({ x: "anio", y: "entidad", ...GLOBO, title: (d) => \`\${d.entidad}\\n\${d.anio}\\n\${formatear(d.valor)}\` })),
  ],
})`;
