'use strict';

/**
 * FEAT-284 — Turbo para Qwen-Image 2.1 v0.2: un LoRA y su receta (pocos pasos, CFG 1), que van siempre juntos.
 *
 * - `turboDe` decide si va y con qué archivo. Da `null` o `{ archivo, fuerza, pasos, cfg }`, que viaja al lado del perfil
 *   (como `huecos` o `resuelto`) y no se guarda.
 * - `ponerTurbo` es lo único que escribe la receta en los datos de un grafo, y escribe también el LoRA: 8 pasos sin el
 *   LoRA dan una imagen rota, y el LoRA a 35 pasos no sirve.
 */

const perfiles = require('./perfiles.js');

const RECETA = Object.freeze({
  archivo: 'chatrlabs-omni-turbo-v0.2-8step-fp32.safetensors', fuerza: 1, pasos: 8, cfg: 1,
  /** `reparar` es «Reparar defectos» del taller, que no es un caso de `perfiles.CASOS`. */
  casos: Object.freeze(['nueva', 'edicion', 'retoque', 'reparar'])
});
/** El LoRA se entrenó para esta versión: otro Qwen sigue con los números de su perfil. */
const RE_MODELO = /omni-v0[._]2(?!\d)/i;
const AVISO_SIN_LORA = 'Falta el LoRA Turbo: va con los pasos del perfil';

const nombreDe = (archivo) => String(archivo || '').trim().replace(/^.*[\\/]/, '').toLowerCase();
/** ¿Es el archivo de la receta, en la carpeta que sea? */
const esLoraTurbo = (archivo) => nombreDe(archivo) === RECETA.archivo;
const admiteModelo = (modelo) => RE_MODELO.test(nombreDe(modelo));

/** Prendido de fábrica: solo `comfyui.qwen_turbo === false` lo apaga. */
const turboPrendido = (imagenes) => !(imagenes && imagenes.comfyui && imagenes.comfyui.qwen_turbo === false);

/** ¿El perfil pone un negativo por su cuenta? Con CFG 1 no tendría efecto: así, sin Turbo. */
function dependeDelNegativo(imagenes, perfil) {
  const q = perfil.prompt || {};
  if (q.negativo === 'no') return false;
  return Boolean(q.negativoFijo) || (perfiles.seguroActivo(imagenes, perfil) && Boolean(q.seguro && q.seguro.negativo));
}

/** ¿El flujo lo admite? Uno propio o elegido es un grafo del usuario, con sus pasos. */
const flujoAdmite = (resuelto) => Boolean(resuelto && resuelto.ok && !resuelto.propio && !resuelto.elegido && resuelto.huecos.length);

/**
 * ¿Le toca Turbo, sin mirar si el LoRA está? `resuelto: null`: quien llama todavía no resolvió el flujo (lo mira
 * `armarPedido`). `prendido` reemplaza al interruptor (abrir una imagen usa lo que dice su índice).
 */
function corresponde({ imagenes, perfil, modelo, caso, resuelto = null, prendido = turboPrendido(imagenes) }) {
  if (!prendido || !perfil || perfil.plantillas !== 'qwen-image' || !RECETA.casos.includes(caso) || !admiteModelo(modelo)) return false;
  return !dependeDelNegativo(imagenes, perfil) && (resuelto === null || flujoAdmite(resuelto));
}

/** El LoRA como lo lista el catálogo (también en una subcarpeta), o `null`. */
function loraEn(catalogo) {
  const l = catalogo && Array.isArray(catalogo.loras) ? catalogo.loras.find((x) => x && esLoraTurbo(x.valor)) : null;
  return l ? l.valor : null;
}

/** La receta con su LoRA, o `null`. Sin catálogo, `null`: a 35 pasos es lento, pero no falla. */
function turboDe({ catalogo = null, ...pedido }) {
  const archivo = corresponde(pedido) ? loraEn(catalogo) : null;
  return archivo ? { archivo, fuerza: RECETA.fuerza, pasos: RECETA.pasos, cfg: RECETA.cfg } : null;
}

/** ¿Le tocaba Turbo y el catálogo no tiene el LoRA? Sin catálogo no se sabe: `false`. */
const faltaLora = ({ catalogo = null, ...pedido }) => Boolean(catalogo) && !loraEn(catalogo) && corresponde(pedido);

/** El `turbo` ya decidido, mirado otra vez al armar: `null` si el flujo no lo admite o el catálogo de ahora no lo trae. */
function vigente(turbo, resuelto, catalogo = null) {
  if (!turbo || !flujoAdmite(resuelto)) return null;
  if (!catalogo) return turbo;
  const archivo = loraEn(catalogo);
  return archivo ? { ...turbo, archivo } : null;
}

/** Pone en `datos` (los cambia) el LoRA en el primer hueco, los pasos y el CFG, y saca el negativo. Sin `turbo`, nada. */
function ponerTurbo(datos, turbo) {
  if (turbo) Object.assign(datos, { lora_1: turbo.archivo, lora_1_fuerza: turbo.fuerza, pasos: turbo.pasos, cfg: turbo.cfg, negativo: '' });
  return datos;
}

module.exports = { RECETA, AVISO_SIN_LORA, esLoraTurbo, admiteModelo, turboPrendido, corresponde, turboDe, faltaLora, vigente, ponerTurbo };
