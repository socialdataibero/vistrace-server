// House recipe "caja", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: grupo (texto), min, q1, mediana, q3, max (horas); una fila por grupo
// SQL: SELECT grupo, min(valor) AS min, quantile_cont(valor, 0.25) AS q1, median(valor) AS mediana, quantile_cont(valor, 0.75) AS q3, max(valor) AS max FROM input GROUP BY grupo ORDER BY grupo
const TONO = T.serie ?? T.rojo
return Plot.plot({
  title: titulo("Horas trabajadas a la semana por sector"),
  subtitle: subtitulo("2024 · la caja es la mitad central de las personas"),
  caption: pie("INEGI, ENOE 2024 (datos de ejemplo). La línea roja es la mediana; la raya va del valor más bajo al más alto."),
  style: ESTILO, width: Math.max(width, 560), height: datos.length * 44 + 90,
  marginTop: 34, marginRight: 40, marginBottom: 46, marginLeft: 150,
  x: { grid: true, label: "Horas →" },
  y: { label: null },
  marks: [
    Plot.ruleY(datos, { y: "grupo", x1: "min", x2: "max", stroke: T.gris.tinta }),
    Plot.barX(datos, { y: "grupo", x1: "q1", x2: "q3", fill: T.gris.rejilla }),
    Plot.tickX(datos, { x: "mediana", y: "grupo", stroke: TONO, strokeWidth: 3 }),
    Plot.text(datos, { x: "mediana", y: "grupo", dy: -16, fontSize: TIPO.etiqueta, fontWeight: 600, fill: "currentColor", ...HALO,
      text: (d) => \`mediana \${punto(d.mediana)} h\` }),
    Plot.tip(datos, Plot.pointerY({ y: "grupo", x: "mediana", maxRadius: Infinity, ...GLOBO,
      title: (d) => \`\${d.grupo}\\nMínimo: \${punto(d.min)} h\\nCuartiles: \${punto(d.q1)} a \${punto(d.q3)} h\\nMediana: \${punto(d.mediana)} h\\nMáximo: \${punto(d.max)} h\` })),
  ],
})`;
