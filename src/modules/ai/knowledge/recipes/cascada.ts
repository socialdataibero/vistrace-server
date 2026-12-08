// House recipe "cascada", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: paso (texto, en orden), tipo ("total" o "paso"), inicio y fin (pesos; en un paso, dónde empieza y acaba la barra; en un total solo cuenta fin)
const SENTIDO = "alto" // más ingreso es mejor
// El eje sale de los datos y no empieza en cero: totales y pasos se dibujan desde la misma base, la del eje.
const bajo = d3.min(datos, (d) => (d.tipo === "total" ? d.fin : Math.min(d.inicio, d.fin)))
const alto = d3.max(datos, (d) => (d.tipo === "total" ? d.fin : Math.max(d.inicio, d.fin)))
const holgura = (alto - bajo) * 0.15 || alto * 0.05
const BASE = Math.max(0, bajo - holgura), TECHO = alto + holgura
const DEC = Math.max(0, Math.ceil(-Math.log10(d3.tickStep(BASE, TECHO, 6) / 1000))) // decimales que pide el paso del eje
return Plot.plot({
  title: titulo("De dónde salió el cambio en el ingreso de los hogares"),
  subtitle: subtitulo("Ingreso corriente mensual promedio · pesos de 2024"),
  caption: pie("INEGI, ENIGH (datos de ejemplo). Las barras grises son los totales; las demás, lo que suma o resta cada fuente. El eje no empieza en cero."),
  style: ESTILO, width: Math.max(width, 560), height: 340,
  marginTop: 24, marginRight: 12, marginBottom: 46, marginLeft: 70,
  x: { label: null, padding: 0.3, domain: datos.map((d) => d.paso) },
  y: { grid: true, label: "↑ Pesos", ticks: 6, tickFormat: (d) => \`$\${punto(d / 1000, DEC)} mil\`, domain: [BASE, TECHO] },
  marks: [
    Plot.barY(datos, { x: "paso", y1: (d) => (d.tipo === "total" ? BASE : d.inicio), y2: "fin",
      fill: (d) => (d.tipo === "total" ? T.gris.tinta : colorCambio(d.fin - d.inicio, SENTIDO)) }),
    Plot.link(datos.slice(0, -1), { x1: "paso", x2: (d, i) => datos[i + 1].paso, y1: "fin", y2: "fin",
      stroke: T.gris.trazo, strokeDasharray: "3 3" }),
    Plot.text(datos, { x: "paso", y: (d) => (d.tipo === "total" ? d.fin : Math.max(d.inicio, d.fin)), dy: -9, fontSize: TIPO.valor, fontWeight: 600,
      fill: "currentColor", ...HALO, text: (d) => (d.tipo === "total" ? formatear(d.fin, "pesos") : diferencia(d.fin - d.inicio, 0)) }),
  ],
})`;
