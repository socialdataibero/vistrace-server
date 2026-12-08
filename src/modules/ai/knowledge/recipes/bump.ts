// House recipe "bump", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: entidad (texto), anio (número), lugar (1 = primer lugar); una fila por entidad y año
// SQL: SELECT entidad, anio, rank() OVER (PARTITION BY anio ORDER BY valor DESC) AS lugar FROM input ORDER BY entidad, anio
const ELEGIDAS = ["Oaxaca", "Chiapas", "Guerrero"]
const n = new Set(datos.map((d) => d.entidad)).size
const fondo = datos.filter((d) => !ELEGIDAS.includes(d.entidad)), elegidas = datos.filter((d) => ELEGIDAS.includes(d.entidad))
return Plot.plot({
  title: titulo("Lugar en rezago educativo de seis estados"),
  subtitle: subtitulo("2016 - 2024 · 1 = mayor rezago"),
  caption: pie("CONEVAL (datos de ejemplo). Cada círculo es el lugar de la entidad en esa edición."),
  style: ESTILO, width: Math.max(width, 560), height: n * 34 + 90,
  marginTop: 34, marginRight: 110, marginBottom: 20, marginLeft: 110,
  x: { type: "point", padding: 0.1, label: null, tickFormat: String, axis: "top" },
  y: { axis: null, reverse: true },
  color: { domain: ELEGIDAS, range: T.categorica },
  marks: [
    // Un canal de color no mezcla nombres y colores literales: fondo y elegidas van en marcas separadas.
    Plot.lineY(fondo, { x: "anio", y: "lugar", z: "entidad", curve: "bump-x", strokeWidth: 2.4, stroke: T.gris.fondo }),
    Plot.lineY(elegidas, { x: "anio", y: "lugar", z: "entidad", curve: "bump-x", strokeWidth: 2.4, stroke: "entidad" }),
    Plot.dot(fondo, { x: "anio", y: "lugar", r: 10, fill: T.gris.fondo, stroke: T.superficie, strokeWidth: 1 }),
    Plot.dot(elegidas, { x: "anio", y: "lugar", r: 10, fill: "entidad", stroke: T.superficie, strokeWidth: 1 }),
    Plot.text(datos, { x: "anio", y: "lugar", text: "lugar", fontSize: 10.5, fontWeight: 700,
      fill: (d) => (ELEGIDAS.includes(d.entidad) ? T.gris.papel : T.tinta) }),
    Plot.text(datos, Plot.selectFirst({ x: "anio", y: "lugar", z: "entidad", text: "entidad", textAnchor: "end", dx: -16,
      fontSize: TIPO.etiqueta, fill: "currentColor" })),
    Plot.text(datos, Plot.selectLast({ x: "anio", y: "lugar", z: "entidad", text: "entidad", textAnchor: "start", dx: 16,
      fontSize: TIPO.etiqueta, fontWeight: 600, fill: "currentColor" })),
    Plot.tip(datos, Plot.pointer({ x: "anio", y: "lugar", ...GLOBO, title: (d) => \`\${d.entidad}\\n\${d.anio}\\nLugar \${d.lugar}\` })),
  ],
})`;
