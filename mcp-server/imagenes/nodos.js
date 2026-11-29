'use strict';

/**
 * FEAT-221 §2 — Las clases de nodos de ComfyUI que el plugin reconoce en un grafo (formato API) y cómo se recorren.
 *
 * Lo usan `flujos.js` (una propia como flujo elegido), `ajustes-imagenes.js` (`RE_NODO`) y el taller (`cargadoresDe` y
 * `semillaDe`, que vivían en `taller.js`). No importa nada del plugin: así no se arma un ciclo de `require`.
 */

/** El id de un nodo del flujo. */
const RE_NODO = /^[A-Za-z0-9_:.-]{1,40}$/;

/** Los nodos de texto cuyo `inputs.text` se puede reemplazar entero (S0: los grafos reales solo usan este). */
const NODOS_DE_TEXTO = Object.freeze(['CLIPTextEncode']);
/** Los latentes vacíos con `width`/`height`: los de las plantillas sdxl y flux. */
const LATENTES = Object.freeze(['EmptyLatentImage', 'EmptySD3LatentImage']);
/** Cuántos nodos intermedios sube `ramaDeTexto` como mucho. */
const TOPE_RAMA = 8;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const esEnlace = (v) => Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && Number.isInteger(v[1]);

/** ¿Es un sampler? Una clase de `/KSampler/` con `seed` o `noise_seed` (la regla de `semillaDe`). */
function esSampler(n) {
  return esObjeto(n) && /KSampler/.test(String(n.class_type)) && esObjeto(n.inputs) && (Object.hasOwn(n.inputs, 'seed') || Object.hasOwn(n.inputs, 'noise_seed'));
}

/** ¿Carga una imagen? Toda clase de `/LoadImage/` con `inputs.image`, literal o enlazado: es para rechazar, más amplia que `cargadoresDe`. */
function esCargadorDeImagen(n) {
  return esObjeto(n) && /LoadImage/.test(String(n.class_type)) && esObjeto(n.inputs) && Object.hasOwn(n.inputs, 'image');
}

/** Los nodos que cargan una imagen de `input`, con el nombre que usan: `[[id, nombre]]`. */
function cargadoresDe(grafo) {
  const salida = [];
  for (const [id, n] of Object.entries(esObjeto(grafo) ? grafo : {})) {
    if (!esObjeto(n) || typeof n.class_type !== 'string' || !/LoadImage/.test(n.class_type) || !esObjeto(n.inputs)) continue;
    if (typeof n.inputs.image === 'string' && n.inputs.image) salida.push([id, n.inputs.image]);
  }
  return salida;
}

/** La semilla si hay una sola (en los samplers del grafo), o `null`. */
function semillaDe(grafo) {
  const semillas = new Set();
  for (const n of Object.values(esObjeto(grafo) ? grafo : {})) {
    if (!esObjeto(n) || !/KSampler/.test(String(n.class_type)) || !esObjeto(n.inputs)) continue;
    for (const k of ['seed', 'noise_seed']) if (Number.isInteger(n.inputs[k])) semillas.add(n.inputs[k]);
  }
  return semillas.size === 1 ? [...semillas][0] : null;
}

/** ¿Es un nodo intermedio de `conditioning`? Un único input que es un enlace, y se llama `conditioning` (FluxGuidance, ConditioningZeroOut). */
function intermedio(n) {
  if (!esObjeto(n) || !esObjeto(n.inputs)) return null;
  const enlaces = Object.entries(n.inputs).filter(([, v]) => esEnlace(v));
  return enlaces.length === 1 && enlaces[0][0] === 'conditioning' ? enlaces[0][1] : null;
}

/**
 * Desde `inputs.positive` o `inputs.negative` de un sampler, sube por los intermedios hasta un nodo de texto (8 como mucho).
 * `{ nodo, ceroDe }`: `nodo`, el de texto al que llega; con un `ConditioningZeroOut` en el camino, `nodo: null` y `ceroDe`, el
 * de texto que hay debajo (en Flux, el negativo es eso: cuenta como «sin negativo»). `null` si no llega a un nodo de texto.
 */
function ramaDeTexto(grafo, sampler, entrada) {
  const s = esObjeto(grafo) && Object.hasOwn(grafo, sampler) ? grafo[sampler] : null;
  let e = esObjeto(s) && esObjeto(s.inputs) ? s.inputs[entrada] : null;
  let cero = false;
  for (let i = 0; i <= TOPE_RAMA && esEnlace(e); i++) {
    const id = String(e[0]);
    const n = Object.hasOwn(grafo, id) ? grafo[id] : null;
    if (!esObjeto(n)) return null;
    if (NODOS_DE_TEXTO.includes(n.class_type)) return cero ? { nodo: null, ceroDe: id } : { nodo: id, ceroDe: null };
    if (n.class_type === 'ConditioningZeroOut') cero = true;
    e = intermedio(n);
  }
  return null;
}

module.exports = { RE_NODO, NODOS_DE_TEXTO, LATENTES, TOPE_RAMA, esSampler, esCargadorDeImagen, cargadoresDe, semillaDe, ramaDeTexto, esEnlace };
