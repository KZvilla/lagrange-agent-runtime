/**
 * El bloque `<tablero>` (FEAT-058), retirado (BE-192).
 *
 * Las almas ya no ven el tablero ni reciben su consigna, y el tablero se retiró en 4.0.0. Queda `quitarTablero` y
 * `limpiarSueltos`: un hilo de antes de 3.15.0 conserva la consigna en su historia y el modelo puede repetirla. Lo que
 * escriba se quita de lo visible y no se aplica. Esto no se retira.
 */

const APERTURA_ALMA = '<alma>';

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

module.exports = { quitarTablero, limpiarSueltos };
