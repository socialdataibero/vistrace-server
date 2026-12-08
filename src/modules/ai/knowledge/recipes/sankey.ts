// House recipe "sankey", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: origen (texto), destino (texto), personas (número); una fila por flujo
// Nodos y enlaces para d3.sankey: orígenes en el orden de la tabla, destinos en orden alfabético.
// El id lleva el lado ("o:" o "d:"): un mismo nombre puede estar en los dos lados sin formar un ciclo.
const origenes = [...new Set(datos.map((d) => d.origen))]
const destinos = [...new Set(datos.map((d) => d.destino))].sort((a, b) => a.localeCompare(b, "es"))
const nodos = [...origenes.map((n) => ({ id: "o:" + n, nombre: n })), ...destinos.map((n) => ({ id: "d:" + n, nombre: n }))]
const enlaces = datos.map((d) => ({ source: "o:" + d.origen, target: "d:" + d.destino, value: +d.personas }))
const ELEGIDO = "Ninguna"
const W = Math.max(width, 560), H = 360, MARGEN_X = 130
const g = d3.sankey().nodeId((d) => d.id).nodeWidth(14).nodePadding(16).nodeSort(null)
  .extent([[MARGEN_X, 12], [W - MARGEN_X, H - 12]])({ nodes: nodos, links: enlaces })
const total = d3.sum(g.nodes.filter((d) => d.depth === 0), (d) => d.value)
const rotulo = (d) => \`\${d.nombre}\\n\${punto((100 * d.value) / total, 1)} %\`
return Plot.plot({
  title: titulo("Qué hacían y qué hacen tres años después"),
  subtitle: subtitulo("Jóvenes de 18 a 24 años · en rojo, quienes no estudiaban ni trabajaban"),
  caption: pie("INEGI, ENOE panel (datos de ejemplo). El grosor de cada flujo es proporcional a las personas."),
  style: ESTILO, width: W, height: H, margin: 0,
  x: { type: "identity", axis: null }, y: { type: "identity", axis: null },
  marks: [
    Plot.link(g.links, { x1: (d) => d.source.x1, y1: (d) => d.y0, x2: (d) => d.target.x0, y2: (d) => d.y1, curve: "bump-x",
      strokeWidth: (d) => Math.max(1, d.width), strokeOpacity: 0.45, stroke: (d) => (d.source.nombre === ELEGIDO ? T.rojo : T.gris.fondo),
      tip: { ...GLOBO }, title: (d) => \`\${d.source.nombre} → \${d.target.nombre}\\n\${poblacion(d.value)} personas\` }),
    Plot.rect(g.nodes, { x1: "x0", x2: "x1", y1: "y0", y2: "y1", fill: T.gris.tinta }),
    Plot.text(g.nodes.filter((d) => d.x0 < W / 2), { x: (d) => d.x0 - 8, y: (d) => (d.y0 + d.y1) / 2, textAnchor: "end",
      fontSize: TIPO.etiqueta, fill: "currentColor", ...HALO, text: rotulo }),
    Plot.text(g.nodes.filter((d) => d.x0 >= W / 2), { x: (d) => d.x1 + 8, y: (d) => (d.y0 + d.y1) / 2, textAnchor: "start",
      fontSize: TIPO.etiqueta, fill: "currentColor", ...HALO, text: rotulo }),
  ],
})`;
