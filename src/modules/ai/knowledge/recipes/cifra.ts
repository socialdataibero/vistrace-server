// House recipe "cifra", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: anio (número), valor (porcentaje); una fila por año
const TONO = T.serie ?? T.rojo
const serie = [...datos].sort((a, b) => a.anio - b.anio)
const ultimo = serie.at(-1), previo = serie.at(-2)
const cambio = ultimo.valor - previo.valor
const caja = document.createElement("div")
caja.style.cssText = \`font-family:\${FUENTE};color:\${T.tinta};background:\${T.superficie};padding:6px 2px\`
caja.append(
  bloque("div", \`font:600 12px/1.4 \${FUENTE};letter-spacing:.06em;text-transform:uppercase;color:\${T.tintaSuave}\`, "Tasa de desocupación · 2024"),
  bloque("div", \`font:800 46px/1.1 \${FUENTE};color:\${T.rojo};font-variant-numeric:tabular-nums;margin:4px 0\`, formatear(ultimo.valor)),
  // "bajo": aquí bajar es lo favorable.
  bloque("div", \`font:600 13px/1.4 \${FUENTE};color:\${colorCambio(cambio, "bajo")}\`, \`\${diferencia(cambio)} puntos respecto a \${previo.anio}\`),
  Plot.plot({
    width: Math.min(width, 360), height: 64, margin: 6, axis: null, style: ESTILO,
    marks: [
      Plot.lineY(serie, { x: "anio", y: "valor", stroke: T.gris.trazo, strokeWidth: 1.5, curve: "monotone-x" }),
      Plot.dot(serie, Plot.selectLast({ x: "anio", y: "valor", fill: TONO, r: 3.5 })),
    ],
  }),
  bloque("p", \`margin:.4rem 0 0;font:12.5px/1.5 \${FUENTE};color:\${T.tintaSuave}\`, "INEGI, ENOE (datos de ejemplo). La línea va de 2005 a 2024.")
)
return caja`;
