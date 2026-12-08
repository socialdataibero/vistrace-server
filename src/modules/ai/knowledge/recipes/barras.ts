// House recipe "barras", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: grupo (texto, en el orden en que se dibuja), valor (número), num (población), fragil (verdadero si el dato es poco preciso)
const TONO = T.serie ?? T.rojo
const techo = d3.max(datos, (d) => d.valor) * 1.12
// Para porcentajes: usa formatear(v) en las etiquetas y limita el eje a 100 con Math.min(…, 100).
const cifra = (v) => punto(v, Number.isInteger(v) ? 0 : 1)
return Plot.plot({
  title: titulo("Asistencia escolar por grupo de edad"),
  subtitle: subtitulo("Mujeres · 2024 · Nacional"),
  caption: pie("INEGI, ENIGH 2024 (datos de ejemplo). Cada barra es el porcentaje del grupo que asiste a la escuela."),
  style: ESTILO, width: Math.max(width, 560), height: 300,
  marginTop: 28, marginRight: 12, marginBottom: 46, marginLeft: 58,
  x: { label: "Edad (años)", domain: datos.map((d) => d.grupo) }, // orden de los datos: Plot ordenaría el texto («12 a 14» antes que «3 a 5»)
  y: { domain: [0, techo], grid: true, label: "Porcentaje", labelAnchor: "top", labelArrow: "none" },
  marks: [
    Plot.ruleY([0], { stroke: T.gris.regla }),
    Plot.barY(datos, { x: "grupo", y: "valor", fill: TONO, fillOpacity: 0.9, insetLeft: 6, insetRight: 6 }),
    Plot.text(datos, { x: "grupo", y: "valor", dy: -9, fontSize: TIPO.valor, fontWeight: 600, fill: "currentColor", ...HALO,
      text: (d) => cifra(d.valor) + (d.fragil ? " *" : "") }),
    Plot.barY(datos, Plot.pointerX({ x: "grupo", y: "valor", fill: "none", stroke: T.gris.tinta, strokeWidth: 1.8,
      insetLeft: 6, insetRight: 6, maxRadius: Infinity })),
    Plot.tip(datos, Plot.pointerX({ x: "grupo", y: "valor", maxRadius: Infinity, ...GLOBO,
      title: (d) => \`Edad: \${d.grupo} años\\n\${cifra(d.valor)}\\nPoblación: \${poblacion(d.num)}\` })),
  ],
})`;
