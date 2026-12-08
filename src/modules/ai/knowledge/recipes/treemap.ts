// House recipe "treemap", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: grupo (texto), rubro (texto), valor (número); una fila por rubro
const W = Math.max(width, 560), H = 440
const col = gruposDeColor(new Set(datos.map((d) => d.grupo)), ["Alimentos", "Vivienda", "Transporte"])
const raiz = d3.hierarchy(d3.group(datos, (d) => col.clase(d.grupo))).sum((d) => d.valor ?? 0).sort((a, b) => b.value - a.value)
d3.treemap().size([W, H]).paddingInner(2).round(true)(raiz)
const hojas = raiz.leaves().map((h) => ({ ...h.data, x0: h.x0, x1: h.x1, y0: h.y0, y1: h.y1, clase: h.parent.data[0], pct: (100 * h.value) / raiz.value }))
// Recorta el rótulo al ancho del rectángulo (unos 6.4 px por letra a 11.5 px).
const cabe = (s, px) => (s.length * 6.4 <= px ? s : \`\${s.slice(0, Math.max(1, Math.floor(px / 6.4) - 1))}…\`)
return Plot.plot({
  title: titulo("En qué gastan los hogares"),
  subtitle: subtitulo("Gasto corriente monetario · 2024"),
  caption: pie("INEGI, ENIGH 2024 (datos de ejemplo). El área de cada rectángulo es su parte del gasto total."),
  style: ESTILO, width: W, height: H, margin: 0,
  x: { type: "identity", axis: null }, y: { type: "identity", axis: null },
  color: { domain: col.domain, range: col.range, legend: true },
  marks: [
    Plot.rect(hojas, { x1: "x0", x2: "x1", y1: "y0", y2: "y1", fill: "clase", fillOpacity: 0.92, tip: { ...GLOBO },
      title: (d) => \`\${d.clase}\\n\${d.rubro}\\n\${punto(d.pct, 1)} % del total\` }),
    Plot.text(hojas.filter((d) => d.x1 - d.x0 > 60 && d.y1 - d.y0 > 34), { x: (d) => d.x0 + 6, y: (d) => d.y0 + 6,
      textAnchor: "start", lineAnchor: "top", text: (d) => \`\${cabe(d.rubro, d.x1 - d.x0 - 12)}\\n\${punto(d.pct, 1)} %\`,
      fontSize: TIPO.etiqueta, fontWeight: 600, fill: T.gris.papel }),
  ],
})`;
