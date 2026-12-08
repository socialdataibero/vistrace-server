// House recipe "tabla-barras", prepared for the chart frame of the app. Edit it here: this file is the source.
// Inside the template literal, backslashes, backticks and ${ are escaped.
export const code = `// Filas: nombre (entidad), valor (porcentaje), num (población); una fila por entidad
// Todo se arma con elementos y textContent: ningún valor de las filas se lee como HTML.
const TONO = T.serie ?? T.rojo
const NACIONAL = 74.9, ESCALA = 0.76 // 100 % ocupa el 76 % de la celda; el resto es para la cifra
const filas = [...datos].sort((a, b) => b.valor - a.valor)
const el = (tag, css, texto) => {
  const e = document.createElement(tag)
  e.style.cssText = css
  if (texto != null) e.textContent = texto
  return e
}
const celda = \`padding:6px 8px;border-bottom:1px solid \${T.gris.rejilla};font:400 \${TIPO.valor + 1}px/1.35 \${FUENTE};
  color:\${T.tinta};text-align:left;vertical-align:middle;white-space:normal;letter-spacing:0;text-transform:none\`
const cabeza = \`\${celda};font-weight:600;font-size:\${TIPO.etiqueta + 1}px;color:\${T.tintaSuave};border-bottom-color:\${T.gris.fondo}\`
const tabla = el("table", "border-collapse:collapse;width:100%;min-width:0;font-variant-numeric:tabular-nums;background:transparent")
const thead = el("thead", ""), tbody = el("tbody", ""), encabezado = el("tr", "")
const asiste = el("th", \`\${cabeza};width:55%\`, "Asiste a la escuela ")
asiste.append(el("span", "font-weight:400", "(raya: nacional)"))
encabezado.append(el("th", cabeza, "Entidad"), asiste, el("th", \`\${cabeza};text-align:right\`, "Personas"))
for (const th of encabezado.children) th.scope = "col"
thead.append(encabezado)
for (const d of filas) {
  const ancho = +d.valor * ESCALA
  const tr = el("tr", "")
  tr.title = \`\${d.nombre} · 2024\\n15 a 17 años que asisten a la escuela\\n\${formatear(d.valor)}\\nPoblación: \${poblacion(d.num)}\`
  tr.onpointerenter = () => (tr.style.cssText = \`outline:1.8px solid \${T.gris.tinta};outline-offset:-2px\`)
  tr.onpointerleave = () => (tr.style.cssText = "")
  const nombre = el("th", \`\${celda};font-weight:600\`, d.nombre)
  nombre.scope = "row"
  const barra = el("div", "position:relative;height:20px")
  barra.append(
    el("div", \`position:absolute;left:0;top:4px;height:12px;width:\${ancho}%;background:\${TONO};border-radius:2px\`),
    el("div", \`position:absolute;left:\${NACIONAL * ESCALA}%;top:-6px;bottom:-6px;border-left:1.5px dashed \${T.gris.tinta}\`),
    el("span", \`position:absolute;left:calc(\${ancho}% + 6px);top:0;padding:0 3px;font-weight:600;background:\${T.superficie}\`, formatear(d.valor)))
  const td = el("td", celda)
  td.append(barra)
  tr.append(nombre, td, el("td", \`\${celda};text-align:right\`, poblacion(d.num)))
  tbody.append(tr)
}
tabla.append(thead, tbody)
const figura = el("figure", "margin:0")
figura.append(
  titulo("Asistencia escolar de 15 a 17 años"),
  subtitulo(\`2024 · ordenada de mayor a menor · nacional: \${formatear(NACIONAL)}\`),
  tabla,
  pie("INEGI, ENIGH 2024 (datos de ejemplo). Cada barra es el porcentaje de la población de 15 a 17 años de la entidad que asiste a la escuela."))
return figura`;
