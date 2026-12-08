// House recipe "dispersion", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: entidad (texto), region (texto), x (hogares con internet, %), y (años de escolaridad); una fila por entidad
const col = gruposDeColor(new Set(datos.map((d) => d.region)), ["Sur", "Centro", "Norte", "Occidente"])
const ELEGIDOS = ["Oaxaca", "Ciudad de México", "Nuevo León"]
return Plot.plot({
  title: titulo("Internet en el hogar y escolaridad"),
  subtitle: subtitulo("Cada entidad del país · 2020"),
  caption: pie("INEGI, Censo 2020 (datos de ejemplo). Cada punto es una entidad, coloreada por región."),
  style: ESTILO, width: Math.max(width, 560), height: 440,
  marginTop: 34, marginRight: 20, marginBottom: 52, marginLeft: 62,
  x: { grid: true, nice: true, label: "Hogares con internet (%) →" },
  y: { grid: true, nice: true, label: "↑ Años de escolaridad" },
  color: { domain: col.domain, range: col.range, legend: true },
  marks: [
    Plot.dot(datos, { x: "x", y: "y", fill: (d) => col.clase(d.region), r: 6.5, stroke: T.superficie, strokeWidth: 1 }),
    Plot.text(datos.filter((d) => ELEGIDOS.includes(d.entidad)), { x: "x", y: "y", text: "entidad", dy: -12,
      fontSize: TIPO.etiqueta, fontWeight: 600, fill: "currentColor", ...HALO, strokeWidth: 3.5 }),
    Plot.dot(datos, Plot.pointer({ x: "x", y: "y", r: 9, fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6 })),
    Plot.tip(datos, Plot.pointer({ x: "x", y: "y", ...GLOBO,
      title: (d) => \`\${d.entidad}\\n\${d.region}\\nInternet: \${formatear(d.x)}\\nEscolaridad: \${punto(d.y, 1)} años\` })),
  ],
})`;
