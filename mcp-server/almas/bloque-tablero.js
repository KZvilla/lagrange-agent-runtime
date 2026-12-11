/**
 * El bloque `<tablero>` (FEAT-058), en retiro (BE-192).
 *
 * Las almas ya no ven el tablero ni reciben su consigna. De acá quedan dos cosas:
 *   - `quitarTablero` y `limpiarSueltos`: un hilo de antes de 3.15.0 conserva la consigna en su historia y el modelo puede
 *     repetirla. Lo que escriba se quita de lo visible y no se aplica. Esto no se retira.
 *   - `extraerBloque` y `validarOperacion`: las usa la orquestación de la consola hasta que se vaya en 4.0.0.
 */

const escaneo = require('./escaneo.js');

const APERTURA = '<tablero>';
const CIERRE = '</tablero>';
const APERTURA_ALMA = '<alma>';
const MAX_PROPUESTAS = 2;
const MAX_OPERACIONES = 3;
const MAX_TITULO = 120;
const MAX_PEDIDO = 4096;
const MAX_NOTA = 1000;
const ID_TARJETA = /^t_[a-z0-9]{1,40}$/;

const SUB_BLOQUE = /<(propuesta|nota)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
const APERTURA_SUB = /<(propuesta|nota)\b/i;
const ATRIBUTO = /([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

// BE-192 — Las etiquetas, sin distinguir mayúsculas: medido en vivo, un `<Tablero>` quedaba a la vista.
const TABLERO_CERRADO = /<tablero>(?:(?!<tablero>)[\s\S])*?<\/tablero\s*>/gi;
const TABLERO_ABIERTO = /<tablero>(?:(?!<alma>)[\s\S])*/gi;
// Un sub-bloque fuera de su bloque: solo con la forma de la consigna, con su atributo. «nota» en la prosa no lo es.
const NOMBRE_SUELTO = 'nota(?=\\s+tarjeta\\s*=)|propuesta(?=\\s+(?:para|proyecto)\\s*=)';
const APERTURA_SUELTA = `<(?:${NOMBRE_SUELTO})`;
const SUELTO_CERRADO = new RegExp(`<(${NOMBRE_SUELTO})[^>]{0,200}>(?:(?!${APERTURA_SUELTA})[\\s\\S])*?</\\1\\s*>`, 'gi');
const SUELTO_ABIERTO = new RegExp(`${APERTURA_SUELTA}[^>]{0,200}>`, 'gi');
const HAY_SUELTO = new RegExp(APERTURA_SUELTA, 'i');

/** Lo único que se conserva de un `<tablero>` cerrado: el bloque de memoria que haya adentro, también sin cerrar. */
function soloMemoria(tablero) {
  const almas = tablero.match(/<alma>[\s\S]*?<\/alma>/g);
  if (almas) return `\n${almas.join('\n')}\n`;
  const i = tablero.indexOf(APERTURA_ALMA);
  return i === -1 ? '\n' : `\n${tablero.slice(i).replace(/<\/tablero\s*>$/i, '</alma>')}\n`;
}

/**
 * BE-192 — El texto sin ningún bloque `<tablero>`, sean cuantos sean. Uno sin cerrar llega hasta el `<alma>` que lo siga
 * (o hasta el final): nunca se lleva el bloque de memoria. Va antes de `bloque.extraerBloque`.
 */
function quitarTablero(textoCrudo) {
  const texto = String(textoCrudo || '');
  if (!/<\/?tablero\b/i.test(texto)) return texto;
  return texto.replace(TABLERO_CERRADO, soloMemoria).replace(TABLERO_ABIERTO, '\n').replace(/<\/tablero\s*>/gi, '').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * BE-192 — La prosa sin `<nota tarjeta="…">…</nota>` ni `<propuesta para="…">…</propuesta>` sueltos. Va **después** de
 * extraer `<alma>`: antes, un bloque de memoria metido dentro de una nota se perdería. Una etiqueta sin cerrar se quita
 * sola y el texto queda. `enVivo`: la que todavía no se cerró retiene desde ahí (el resto se publica cuando se cierre).
 */
function limpiarSueltos(textoCrudo, { enVivo = false } = {}) {
  const texto = String(textoCrudo || '');
  if (!HAY_SUELTO.test(texto)) return texto;
  // Uno adentro de otro: sale primero el de adentro. Con tope: más vueltas que eso no es una consigna repetida.
  let sinCerrados = texto;
  for (let i = 0, antes = null; i < 8 && sinCerrados !== antes; i++) {
    antes = sinCerrados;
    sinCerrados = antes.replace(SUELTO_CERRADO, '\n');
  }
  if (enVivo) {
    const i = sinCerrados.search(HAY_SUELTO);
    return (i === -1 ? sinCerrados : sinCerrados.slice(0, i)).replace(/\n{3,}/g, '\n\n');
  }
  return sinCerrados.replace(SUELTO_ABIERTO, '').replace(/\n{3,}/g, '\n\n').trim();
}

function atributos(crudo) {
  const salida = {};
  for (const m of String(crudo || '').matchAll(ATRIBUTO)) {
    salida[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return salida;
}

/**
 * Los marcadores de la plantilla no son contenido. BE-154 — Van entre corchetes
 * (los ángulos se confundían con etiquetas); los ángulos siguen valiendo para
 * los hilos que traen la plantilla vieja.
 */
const esPlantilla = (texto) => /^(?:<[^>]*>|\[[^\]]*\])$/.test(String(texto).trim());

/**
 * BE-154 — Un modelo que tomó el marcador por etiqueta y la cerró
 * (`<título corto>Contrato…</título>`): queda el contenido. En el título basta
 * una de las dos puntas; en el pedido, que puede ser cualquier texto, tienen
 * que estar las dos.
 */
const ABRE = /^<[^<>/][^<>]*>\s*/;
const CIERRA = /\s*<\/[^<>]+>$/;
function desenvolver(texto, { ambas = false } = {}) {
  const t = String(texto).trim();
  if (ambas && !(ABRE.test(t) && CIERRA.test(t))) return t;
  const adentro = t.replace(ABRE, '').replace(CIERRA, '').trim();
  return /[\p{L}\p{N}]/u.test(adentro) ? adentro : t;
}

/** FEAT-161 — `extras`: atributos que la orquestación conserva crudos (archivos, prueba); las almas no piden ninguno. */
function propuestaDe(attrs, cuerpo, extras = []) {
  const lineas = cuerpo.replace(/\r/g, '').split('\n');
  const i = lineas.findIndex((l) => l.trim());
  if (i === -1) return null;
  const titulo = desenvolver(lineas[i]).replace(/^#+\s*/, '').replace(/^\*\*(.*)\*\*$/, '$1').trim();
  const pedido = desenvolver(lineas.slice(i + 1).join('\n'), { ambas: true });
  // Un título sin una sola letra o dígito es un resto de etiqueta, no contenido.
  if (!titulo || esPlantilla(titulo) || !/[\p{L}\p{N}]/u.test(titulo)) return null;
  if (pedido && esPlantilla(pedido)) return null;
  return {
    tipo: 'proponer',
    titulo,
    pedido: pedido || titulo,
    para: attrs.para || null,
    proyecto: attrs.proyecto || null,
    ...(extras.some((k) => attrs[k]) ? { extras: Object.fromEntries(extras.filter((k) => attrs[k]).map((k) => [k, attrs[k]])) } : {})
  };
}

function notaDe(attrs, cuerpo) {
  const tarjeta = String(attrs.tarjeta || '');
  const texto = cuerpo.replace(/\r/g, '').trim();
  if (!ID_TARJETA.test(tarjeta) || !texto || esPlantilla(texto)) return null;
  return { tipo: 'nota', tarjeta, texto };
}

/**
 * Separa la respuesta visible del bloque. Igual que `bloque.js`, se toma el
 * último `<tablero>` y se conserva lo escrito después del cierre. Un bloque
 * sin cerrar llega hasta el `<alma>` que lo siga (si lo hay), para no llevarse
 * el bloque de memoria.
 *
 * `sobrantes`: las operaciones válidas que no entraron por los topes del turno.
 * FEAT-059 — La orquestación pide más propuestas y ninguna nota.
 */
function extraerBloque(textoCrudo, { maxPropuestas = MAX_PROPUESTAS, maxOperaciones = MAX_OPERACIONES, conNotas = true, extras = [] } = {}) {
  const texto = String(textoCrudo || '');
  const inicio = texto.lastIndexOf(APERTURA);
  if (inicio === -1) return { respuesta: texto, operaciones: [], sobrantes: 0 };

  const finCierre = texto.indexOf(CIERRE, inicio);
  let finCuerpo = finCierre;
  let reanudar = finCierre === -1 ? -1 : finCierre + CIERRE.length;
  if (finCierre === -1) {
    const alma = texto.indexOf(APERTURA_ALMA, inicio);
    finCuerpo = alma === -1 ? texto.length : alma;
    reanudar = alma === -1 ? texto.length : alma;
  }
  const cuerpo = texto.slice(inicio + APERTURA.length, finCuerpo);
  const respuesta = `${texto.slice(0, inicio)}\n${texto.slice(reanudar)}`.replace(/\n{3,}/g, '\n\n').trim();

  const operaciones = [];
  let sobrantes = 0;
  let propuestas = 0;
  for (const m of cuerpo.matchAll(SUB_BLOQUE)) {
    // Un sub-bloque que se tragó la apertura de otro estaba sin cerrar.
    if (APERTURA_SUB.test(m[3])) continue;
    const attrs = atributos(m[2]);
    const op = m[1].toLowerCase() === 'propuesta' ? propuestaDe(attrs, m[3], extras) : notaDe(attrs, m[3]);
    if (!op || (op.tipo === 'nota' && !conNotas)) continue;
    if (operaciones.length >= maxOperaciones || (op.tipo === 'proponer' && propuestas >= maxPropuestas)) {
      sobrantes++;
      continue;
    }
    if (op.tipo === 'proponer') propuestas++;
    operaciones.push(op);
  }
  return { respuesta, operaciones, sobrantes };
}

/**
 * El contenido de una operación, antes de tocar el tablero. `{ ok, op }` con
 * los textos limpios, o `{ ok: false, motivo }` sin el contenido.
 *
 * El pedido conserva sus saltos de línea: el escaneo mira la versión en una
 * línea, pero se guarda la original.
 *
 * FEAT-059 — `estricto`: también el pedido pasa por los patrones de orden
 * (una hija que un agente le asigna a un alma).
 */
function validarOperacion(op, { estricto = false } = {}) {
  if (op.tipo === 'proponer') {
    if (op.titulo.length > MAX_TITULO) return { ok: false, motivo: 'título demasiado largo' };
    if (op.pedido.length > MAX_PEDIDO) return { ok: false, motivo: 'pedido demasiado largo' };
    for (const texto of [op.titulo, op.pedido]) {
      const r = escaneo.escanear(texto, { sinOrden: !estricto });
      if (!r.ok) return { ok: false, motivo: r.motivo };
    }
    return { ok: true, op: { ...op, titulo: escaneo.normalizar(op.titulo), pedido: op.pedido.trim() } };
  }
  if (op.tipo === 'nota') {
    if (op.texto.length > MAX_NOTA) return { ok: false, motivo: 'nota demasiado larga' };
    // Completo: una nota de alma se le vuelve a mostrar a un alma.
    const r = escaneo.escanear(op.texto);
    if (!r.ok) return { ok: false, motivo: r.motivo };
    return { ok: true, op: { ...op, texto: op.texto.trim() } };
  }
  return { ok: false, motivo: 'operación desconocida' };
}

module.exports = {
  APERTURA, CIERRE, MAX_PROPUESTAS, MAX_OPERACIONES, MAX_TITULO, MAX_PEDIDO, MAX_NOTA,
  quitarTablero, limpiarSueltos, extraerBloque, validarOperacion
};
