'use strict';

/**
 * FEAT-240 D1 — El ajuste de la web de las almas: a dónde sale `buscar-web:` (y quién lee `leer-link:`).
 *
 * - `almas_web`: `null` (DeepSeek, como antes), `"agy"` (búsqueda por `agy -p`, links en local) o `"apagada"`.
 * - `almas_web_tope`: lanzamientos de agy por día local, de 1 a 50; `null` es 20.
 * - `almas_web_apagada_por`: `{ fecha, motivo }`, de solo lectura: lo escribe el runtime cuando Google devuelve un aviso
 *   (D4.4) y lo borra el guardado que vuelve a `"agy"`.
 *
 * FEAT-242 D1 — Y el de las herramientas de las almas:
 * - `almas_herramientas`: `null` (el pedido en texto, una vez por turno) o `"nativas"` (encadenadas, con el motor y el modelo
 *   que las corren);
 * - `almas_herramientas_fuera`: las que no se ofrecen, en cualquiera de los dos modos (`herramientas.js`, `APAGABLES`).
 *
 * Solo de la config global (`~/.claude/antigravity.json`): un repo clonado no prende agy por nadie. Sin más dependencia que
 * `herramientas.js` (que no tiene ninguna), para que lo carguen la puerta de agy (`motores/antigravity/modo.js`), `lib/config.js`, Ajustes y `web-agy.js`.
 */

const { APAGABLES, normalizarFuera } = require('./herramientas.js');

const VALORES = Object.freeze(['agy', 'apagada']);
/** FEAT-240 S0 — Las URL que trae agy son redirecciones de Google: este host no dice de qué sitio es la página. */
const HOST_REDIRECCION = 'vertexaisearch.cloud.google.com';
const MODO_NATIVAS = 'nativas';
const TOPE_DEFECTO = 20;
const TOPE_MIN = 1;
const TOPE_MAX = 50;
const MAX_MOTIVO = 200;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** `null`, `'agy'` o `'apagada'`; `undefined` si el valor no es ninguno (se ignora con aviso). */
function normalizarAlmasWeb(v) {
  if (v === null || v === undefined) return null;
  return VALORES.includes(v) ? v : undefined;
}

/** `null` (en texto) o `'nativas'`; `undefined` si el valor no es ninguno. */
function normalizarHerramientas(v) {
  if (v === null || v === undefined) return null;
  return v === MODO_NATIVAS ? v : undefined;
}

const topeValido = (v) => Number.isInteger(v) && v >= TOPE_MIN && v <= TOPE_MAX;

/** `{ fecha, motivo }` con tipos y topes, o `null`. Nunca el objeto crudo del archivo (R2 N5). */
function normalizarApagadaPor(v) {
  if (!esObjeto(v) || typeof v.fecha !== 'string' || !v.fecha.trim()) return null;
  const fecha = v.fecha.trim().slice(0, 40);
  if (Number.isNaN(Date.parse(fecha))) return null;
  const motivo = typeof v.motivo === 'string' ? v.motivo.replace(/\s+/g, ' ').trim().slice(0, MAX_MOTIVO) : '';
  return { fecha, motivo };
}

/**
 * Lo que dice la config global ya parseada: `{ almasWeb, tope, apagadaPor, herramientas, fuera, avisos }`. Un valor inválido rige
 * su defecto (DeepSeek, 20, en texto, todas) con aviso. La nota solo cuenta con la web apagada (R3 F11).
 */
function desdeDatos(datos) {
  const avisos = [];
  const d = esObjeto(datos) ? datos : {};
  let almasWeb = normalizarAlmasWeb(d.almas_web);
  if (almasWeb === undefined) {
    avisos.push(`almas_web = ${JSON.stringify(d.almas_web)} se ignora (rige DeepSeek)`);
    almasWeb = null;
  }
  let tope = TOPE_DEFECTO;
  if (d.almas_web_tope !== undefined && d.almas_web_tope !== null) {
    if (topeValido(d.almas_web_tope)) tope = d.almas_web_tope;
    else avisos.push(`almas_web_tope = ${JSON.stringify(d.almas_web_tope)} se ignora (rige ${TOPE_DEFECTO}): tiene que ser un entero de ${TOPE_MIN} a ${TOPE_MAX}`);
  }
  const apagadaPor = almasWeb === 'apagada' ? normalizarApagadaPor(d.almas_web_apagada_por) : null;
  let herramientas = normalizarHerramientas(d.almas_herramientas);
  if (herramientas === undefined) {
    avisos.push(`almas_herramientas = ${JSON.stringify(d.almas_herramientas)} se ignora (rige el pedido en texto)`);
    herramientas = null;
  }
  let fuera = normalizarFuera(d.almas_herramientas_fuera);
  if (fuera === undefined) {
    // Lo que sí es un nombre se respeta: apagar una no puede prenderse sola por otra mal escrita.
    fuera = Array.isArray(d.almas_herramientas_fuera) ? APAGABLES.filter((n) => d.almas_herramientas_fuera.includes(n)) : [];
    avisos.push(`almas_herramientas_fuera = ${JSON.stringify(d.almas_herramientas_fuera).slice(0, 200)} se ignora en lo que no es ${APAGABLES.join(', ')}`);
  }
  return { almasWeb, tope, apagadaPor, herramientas, fuera, avisos };
}

module.exports = { VALORES, HOST_REDIRECCION, MODO_NATIVAS, APAGABLES, normalizarHerramientas, normalizarFuera, TOPE_DEFECTO, TOPE_MIN, TOPE_MAX, MAX_MOTIVO, normalizarAlmasWeb, topeValido, normalizarApagadaPor, desdeDatos };
