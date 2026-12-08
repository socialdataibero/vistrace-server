// House recipe "waffle", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: grupo (texto), valor (porcentaje del grupo); una fila por grupo
const TONO = T.serie ?? T.rojo
return Plot.plot({
  title: titulo("Jóvenes que no estudian ni trabajan"),
  subtitle: subtitulo("15 a 24 años · 2024"),
  caption: pie("INEGI, ENOE 2024 (datos de ejemplo). Cada cuadro es una de cada 100 personas jóvenes."),
  style: ESTILO, width: Math.max(width, 560), height: 280,
  marginTop: 30, marginBottom: 20, marginLeft: 20, marginRight: 20,
  fx: { label: null, padding: 0.15 },
  x: { axis: null }, y: { axis: null },
  marks: [
    // Fondo de 100 cuadros grises y encima los del valor.
    Plot.waffleY(datos, { fx: "grupo", y: 100, multiple: 10, fill: T.gris.rejilla }),
    Plot.waffleY(datos, { fx: "grupo", y: (d) => Math.round(d.valor), multiple: 10, fill: TONO }),
    Plot.text(datos, { fx: "grupo", frameAnchor: "top", dy: -22, fontSize: TIPO.valor, fontWeight: 600, fill: "currentColor",
      text: (d) => (d.valor < 1 ? "Menos de 1 de cada 100" : \`\${punto(Math.round(d.valor))} de cada 100\`) }),
  ],
})`;
