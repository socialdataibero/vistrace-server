// House recipe "pendiente", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: anio (número; dos ediciones), serie (texto: Mujeres u Hombres), valor (porcentaje); una fila por serie y año
const SERIES = ["Mujeres", "Hombres"]
return Plot.plot({
  title: titulo("Participación laboral"),
  subtitle: subtitulo("Población de 15 años y más · 2020 - 2024"),
  caption: pie("INEGI, ENOE (datos de ejemplo). Cada punto es el porcentaje en una edición; la línea une las ediciones."),
  style: ESTILO, width: Math.max(width, 560), height: 420,
  marginTop: 24, marginRight: 150, marginBottom: 46, marginLeft: 60,
  x: { type: "point", padding: 0.25, label: "Edición", tickFormat: String },
  y: { grid: true, domain: [0, 100], label: "↑ %" },
  color: { domain: SERIES, range: [T.parSexo.mujeres, T.parSexo.hombres], legend: true },
  marks: [
    Plot.lineY(datos, { x: "anio", y: "valor", z: "serie", stroke: "serie", strokeWidth: 2.6 }),
    Plot.dot(datos, { x: "anio", y: "valor", fill: "serie", r: 5, stroke: T.superficie, strokeWidth: 1 }),
    Plot.text(datos, Plot.selectFirst({ x: "anio", y: "valor", z: "serie", textAnchor: "end", dx: -10, fontSize: TIPO.etiqueta,
      fill: "currentColor", ...HALO, text: (d) => formatear(d.valor) })),
    Plot.text(datos, Plot.selectLast({ x: "anio", y: "valor", z: "serie", textAnchor: "start", dx: 10, fontSize: TIPO.etiqueta,
      fontWeight: 600, fill: "serie", ...HALO, text: (d) => \`\${d.serie}: \${formatear(d.valor)}\` })),
    Plot.tip(datos, Plot.pointer({ x: "anio", y: "valor", ...GLOBO, title: (d) => \`\${d.anio}\\n\${d.serie}\\n\${formatear(d.valor)}\` })),
  ],
})`;
