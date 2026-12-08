// House recipe "lineas", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: anio (número), serie (texto: Mujeres u Hombres), valor (porcentaje); una fila por serie y año
const SERIES = ["Mujeres", "Hombres"]
return Plot.plot({
  title: titulo("Tasa de desocupación"),
  subtitle: subtitulo("2005 - 2024 · promedio anual"),
  caption: pie("INEGI, ENOE (datos de ejemplo). Cada línea es el porcentaje de la población activa sin trabajo."),
  style: ESTILO, width: Math.max(width, 560), height: 320,
  marginTop: 24, marginRight: 128, marginBottom: 46, marginLeft: 58,
  x: { label: null, tickFormat: String },
  y: { grid: true, label: "↑ %", domain: [0, 7] },
  color: { domain: SERIES, range: [T.parSexo.mujeres, T.parSexo.hombres] },
  marks: [
    Plot.ruleY([0], { stroke: T.gris.regla }),
    Plot.lineY(datos, { x: "anio", y: "valor", stroke: "serie", strokeWidth: 2.6, curve: "monotone-x" }),
    // Etiqueta al final de cada línea en lugar de leyenda.
    Plot.text(datos, Plot.selectLast({ x: "anio", y: "valor", z: "serie", textAnchor: "start", dx: 10, fontSize: TIPO.etiqueta,
      fontWeight: 600, fill: "serie", ...HALO, text: (d) => \`\${d.serie}: \${formatear(d.valor)}\` })),
    Plot.ruleX(datos, Plot.pointerX({ x: "anio", stroke: T.gris.trazo, strokeDasharray: "3 3" })),
    Plot.tip(datos, Plot.pointerX({ x: "anio", y: "valor", z: "serie", ...GLOBO,
      title: (d) => \`\${d.anio}\\n\${d.serie}\\n\${formatear(d.valor)}\` })),
  ],
})`;
