// House recipe "coropleta", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: id (clave de la entidad), nombre (texto), valor (porcentaje o null), geometry (GeoJSON como texto); una fila por entidad
// La columna geometry llega como texto: se arma la colección con JSON.parse.
const zonas = {
  type: "FeatureCollection",
  features: datos.map(({ geometry, ...d }) => ({ type: "Feature", id: d.id, properties: d, geometry: JSON.parse(geometry) })),
}
// d3-geo pide anillos en sentido horario; el GeoJSON estándar los trae al revés y el polígono cubriría el globo.
for (const { geometry: g } of zonas.features)
  for (const p of g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [])
    if (d3.geoArea({ type: "Polygon", coordinates: p }) > 2 * Math.PI) p.forEach((anillo) => anillo.reverse())
const ancho = Math.max(width, 560)
return Plot.plot({
  title: titulo("Hogares con internet"),
  subtitle: subtitulo("2024 · escala fija de 0 a 100"),
  caption: pie("INEGI, ENDUTIH 2024 (datos de ejemplo). Cada entidad se pinta con su porcentaje; en gris, sin dato."),
  style: ESTILO, width: ancho, height: Math.round(ancho * 0.66),
  projection: { type: "mercator", domain: zonas },
  color: { type: "linear", domain: [0, 100], range: T.relleno, unknown: T.gris.rejilla, legend: true, label: "%", ticks: [0, 25, 50, 75, 100] },
  marks: [
    Plot.geo(zonas, { fill: (f) => f.properties.valor, stroke: "none" }),
    Plot.geo(zonas, Plot.pointer(Plot.centroid({ stroke: T.gris.tinta, strokeWidth: 2.5, fill: "none" }))),
    Plot.tip(zonas.features, Plot.pointer(Plot.centroid({ ...GLOBO,
      title: (f) => \`\${f.properties.nombre}\\n\${f.properties.valor == null ? "sin dato" : formatear(f.properties.valor)}\` }))),
  ],
})`;
