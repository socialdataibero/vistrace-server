// House recipe "puntos-intervalo", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: nombre (entidad), valor (porcentaje estimado), ee (error estándar, en puntos), num (población)
const TONO = T.serie ?? T.rojo
const NACIONAL = 41.3
// Intervalo de 95 %; precisión baja cuando el error pasa del 15 % del valor.
const filas = datos.map((d) => ({ ...d, lo: d.valor - 1.96 * d.ee, hi: d.valor + 1.96 * d.ee, baja: d.ee / d.valor >= 0.15 }))
const orden = [...filas].sort((a, b) => b.valor - a.valor).map((d) => d.nombre)
return Plot.plot({
  title: titulo("Asistencia escolar de 18 a 24 años"),
  subtitle: subtitulo(\`2024 · raya: intervalo de 95 % · línea punteada: nacional, \${formatear(NACIONAL)}\`),
  caption: pie("INEGI, ENIGH 2024 (datos de ejemplo). Cada punto es la estimación de la entidad y la raya su intervalo; punto hueco y * indican precisión baja."),
  style: ESTILO, width: Math.max(width, 560), height: filas.length * 30 + 70,
  marginTop: 34, marginRight: 64, marginBottom: 10, marginLeft: 140,
  x: { axis: "top", grid: true, domain: [0, 70], label: "% →" },
  y: { label: null, domain: orden },
  marks: [
    Plot.ruleX([NACIONAL], { stroke: T.gris.tinta, strokeDasharray: "4 3", strokeWidth: 1.2 }),
    Plot.ruleY(filas, { y: "nombre", x1: "lo", x2: "hi", stroke: TONO, strokeOpacity: 0.4, strokeWidth: 6, strokeLinecap: "round" }),
    Plot.dot(filas, { y: "nombre", x: "valor", r: 5, fill: (d) => (d.baja ? T.superficie : TONO), stroke: TONO, strokeWidth: 1.8 }),
    Plot.text(filas, { y: "nombre", x: "hi", dx: 8, textAnchor: "start", fontSize: TIPO.etiqueta, fontWeight: 600, fill: "currentColor", ...HALO,
      text: (d) => formatear(d.valor) + (d.baja ? " *" : "") }),
    Plot.dot(filas, Plot.pointerY({ y: "nombre", x: "valor", r: 9, fill: "none", stroke: T.gris.tinta, strokeWidth: 1.6, maxRadius: Infinity })),
    Plot.tip(filas, Plot.pointerY({ y: "nombre", x: "valor", maxRadius: Infinity, ...GLOBO,
      title: (d) => \`\${d.nombre} · 2024\\n18 a 24 años que asisten\\n\${formatear(d.valor)}\\nPoblación: \${poblacion(d.num)}\${d.baja ? " · pocos casos" : ""}\` })),
  ],
})`;
