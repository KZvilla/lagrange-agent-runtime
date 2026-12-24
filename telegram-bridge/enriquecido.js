/**
 * FEAT-269 S4 — De Markdown al HTML de `sendRichMessage`: títulos y tablas de verdad en Telegram.
 *
 * Como en `formatter.js`, el texto se escapa siempre y las etiquetas las pone este módulo. No se usa el Markdown que
 * acepta Telegram: leería como fórmula un `$`, como formato las etiquetas que escriba el modelo, y bajaría una imagen
 * por enlace. Acá una imagen queda como texto y nada se descarga.
 *
 * No mira los topes de Telegram (32.768 caracteres, 500 bloques, 20 columnas): si se pasa, Telegram lo rechaza y quien
 * envía vuelve a los trozos de siempre.
 */
import { escapeHtml, emphasisToHtml } from './formatter.js';

const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const TITULO = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LINEA = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SEPARADOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(\S.*)$/;
const CITA = /^ {0,3}>\s?(.*)$/;
const ESPACIO = '&#160;';

const atributo = (texto) => escapeHtml(texto).replace(/"/g, '&quot;');

/** La puntuación del final de una frase no es parte del enlace; un `)` sí, si adentro está su `(`. */
function cortarUrl(url) {
  let deMas = url.split(')').length - url.split('(').length;
  let fin = url.length;
  while (/[.,;:!?*_~]/.test(url[fin - 1]) || (url[fin - 1] === ')' && deMas > 0)) {
    if (url[fin - 1] === ')') deMas -= 1;
    fin -= 1;
  }
  return url.slice(0, fin);
}

/**
 * Una línea o un párrafo: código, imágenes y enlaces se apartan tras un centinela antes del énfasis, así un `_` de una
 * dirección no se lee como cursiva.
 */
function enLinea(texto) {
  const piezas = [];
  const apartar = (html) => `\u0000${piezas.push(html) - 1}\u0000`;
  // Una pieza puede traer otra adentro: una imagen con código en su texto.
  const reponer = (html) => html.replace(/\u0000(\d+)\u0000/g, (_, i) => reponer(piezas[Number(i)]));
  const enlace = (url) => `<a href="${atributo(url)}">`;
  // Un rótulo que ya es una dirección no se vuelve a marcar: quedaría un enlace dentro de otro.
  const sinMarcar = (rotulo) => rotulo.replace(/https?:\/\/[^\s\u0000]+/gi, (url) => apartar(escapeHtml(url)));
  const marcado = texto
    .replace(/\u0000/g, '')
    .replace(/(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, (_, _marca, codigo) => apartar(`<code>${escapeHtml(codigo)}</code>`))
    .replace(/!\[[^[\]\n]*\]\([^)\n]*\)/g, (imagen) => apartar(escapeHtml(imagen)))
    .replace(/\[([^[\]\n]+)\]\((https?:\/\/(?:[^\s()<>\u0000]|\([^\s()<>\u0000]*\))+)(?:\s+"[^"\n]*")?\)/gi, (_, rotulo, url) => apartar(enlace(url)) + sinMarcar(rotulo) + apartar('</a>'))
    .replace(/https?:\/\/[^\s<>"'`|\]\u0000]+/gi, (entera) => {
      const url = cortarUrl(entera);
      return /^https?:\/\/./i.test(url) ? apartar(`${enlace(url)}${escapeHtml(url)}</a>`) + entera.slice(url.length) : entera;
    });
  return reponer(emphasisToHtml(escapeHtml(marcado))
    .replace(/\t/g, '    ')
    // Telegram junta los espacios seguidos: los de adelante y los dobles se conservan.
    .replace(/^ +| {2,}/gm, (e) => ESPACIO.repeat(e.length)))
    .replace(/\n/g, '<br>');
}

/** Parte una fila en celdas. Una barra dentro de código, o escrita `\|`, no corta. */
function celdasDe(linea) {
  const texto = linea.trim();
  const celdas = [];
  let actual = '';
  let i = texto.startsWith('|') ? 1 : 0;
  while (i < texto.length) {
    const c = texto[i];
    if (c === '\\' && texto[i + 1] === '|') { actual += '|'; i += 2; continue; }
    if (c === '`') {
      const marca = /^`+/.exec(texto.slice(i))[0];
      const cierre = new RegExp(`(?<!\`)${marca}(?!\`)`).exec(texto.slice(i + marca.length));
      const largo = cierre ? marca.length * 2 + cierre.index : marca.length;
      actual += texto.slice(i, i + largo).replace(/\\\|/g, '|');
      i += largo;
      continue;
    }
    if (c === '|') { celdas.push(actual.trim()); actual = ''; i += 1; continue; }
    actual += c;
    i += 1;
  }
  if (actual.trim() || !texto.endsWith('|')) celdas.push(actual.trim());
  return celdas;
}

const alineacionDe = (marca) => {
  if (/^:-+:$/.test(marca)) return 'center';
  return /^-+:$/.test(marca) ? 'right' : 'left';
};

const abreTabla = (lineas, i) => lineas[i].includes('|') && i + 1 < lineas.length
  && lineas[i + 1].includes('|') && SEPARADOR.test(lineas[i + 1]);

/** La tabla que empieza en `i`. Lo que sobra de una fila va en la última celda: no se pierde nada. */
function tablaDesde(lineas, i) {
  const encabezado = celdasDe(lineas[i]);
  const alineacion = celdasDe(lineas[i + 1]).map(alineacionDe);
  const columnas = Math.max(encabezado.length, alineacion.length);
  const fila = (celdas, etiqueta) => {
    const justas = celdas.length > columnas ? [...celdas.slice(0, columnas - 1), celdas.slice(columnas - 1).join(' | ')] : celdas;
    return `<tr>${Array.from({ length: columnas }, (_, k) => `<${etiqueta} align="${alineacion[k] || 'left'}">${enLinea(justas[k] || '')}</${etiqueta}>`).join('')}</tr>`;
  };
  let html = `<table bordered striped>${fila(encabezado, 'th')}`;
  let fin = i + 2;
  while (fin < lineas.length && lineas[fin].includes('|') && !FENCE.test(lineas[fin]) && !TITULO.test(lineas[fin]) && !CITA.test(lineas[fin])) {
    html += fila(celdasDe(lineas[fin]), 'td');
    fin += 1;
  }
  return { html: `${html}</table>`, fin };
}

/** El bloque de código que abre en `i`. Sin cierre, llega hasta el final, como en `formatter.js`. */
function codigoDesde(lineas, i) {
  const [, marca, info] = FENCE.exec(lineas[i]);
  const sangria = /^\s*/.exec(lineas[i])[0].length;
  const cierra = (l) => { const t = l.trim(); return t.length >= marca.length && [...t].every((c) => c === marca[0]); };
  const cuerpo = [];
  let fin = i + 1;
  while (fin < lineas.length && !cierra(lineas[fin])) {
    const propia = /^\s*/.exec(lineas[fin])[0].length;
    cuerpo.push(lineas[fin].slice(Math.min(sangria, propia)));
    fin += 1;
  }
  const codigo = escapeHtml(cuerpo.join('\n').replace(/\u0000/g, ''));
  const lenguaje = info.trim(); // entero, como en `formatter.js`: si no era un lenguaje, tampoco se pierde
  const html = lenguaje ? `<pre><code class="language-${atributo(lenguaje)}">${codigo}</code></pre>` : `<pre>${codigo}</pre>`;
  return { html, fin: fin + 1 };
}

/**
 * El HTML para `sendRichMessage`, o `null` si el texto no trae ni un título ni una tabla: ése sale como siempre.
 */
export function htmlEnriquecido(markdown) {
  const lineas = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const bloques = [];
  let amerita = false;
  let parrafo = []; // renglones ya convertidos
  let sueltas = []; // renglones de texto común, que se convierten juntos: una negrita puede seguir en el siguiente
  let niveles = []; // la sangría de cada nivel de la lista abierta

  const soltar = () => { if (sueltas.length) parrafo.push(enLinea(sueltas.join('\n'))); sueltas = []; };
  const cerrar = () => {
    soltar();
    if (parrafo.length) bloques.push(`<p>${parrafo.join('<br>')}</p>`);
    parrafo = [];
  };
  const bloque = (html) => { cerrar(); niveles = []; bloques.push(html); };

  let i = 0;
  while (i < lineas.length) {
    const linea = lineas[i];
    let m;
    if (FENCE.test(linea)) {
      const { html, fin } = codigoDesde(lineas, i);
      bloque(html);
      i = fin;
      continue;
    }
    if (abreTabla(lineas, i)) {
      const { html, fin } = tablaDesde(lineas, i);
      bloque(html);
      amerita = true;
      i = fin;
      continue;
    }
    if (!linea.trim()) cerrar(); // la lista sigue abierta: sus puntos pueden venir separados
    else if ((m = TITULO.exec(linea)) && m[2]) {
      bloque(`<h${m[1].length}>${enLinea(m[2])}</h${m[1].length}>`);
      amerita = true;
    } else if (LINEA.test(linea)) bloque('<hr>');
    else if (CITA.test(linea)) {
      const dentro = [];
      while (i < lineas.length && (m = CITA.exec(lineas[i]))) { dentro.push(m[1]); i += 1; }
      bloque(`<blockquote>${enLinea(dentro.join('\n'))}</blockquote>`);
      continue;
    } else if ((m = ITEM.exec(linea))) {
      soltar();
      const sangria = m[1].replace(/\t/g, '    ').length;
      while (niveles.length && niveles.at(-1) > sangria) niveles.pop();
      if (niveles.at(-1) !== sangria) niveles.push(sangria);
      const marca = /\d/.test(m[2]) ? m[2] : '•';
      parrafo.push(`${ESPACIO.repeat(3 * (niveles.length - 1))}${marca} ${enLinea(m[3])}`);
    } else if (niveles.length && /^\s/.test(linea)) {
      soltar();
      parrafo.push(`${ESPACIO.repeat(3 * niveles.length)}${enLinea(linea.trim())}`);
    } else {
      niveles = [];
      sueltas.push(linea.trimEnd());
    }
    i += 1;
  }
  cerrar();
  return amerita ? bloques.join('\n') : null;
}
