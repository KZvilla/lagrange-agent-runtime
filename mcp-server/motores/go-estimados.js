'use strict';

/**
 * Lo que rinde cada modelo de OpenCode Go: los pedidos estimados cada 5 h en el plan Go, según la Console
 * (https://opencode.ai/console/go). La Console no tiene API: estos números los pasa el usuario (FEAT-247: capturas del
 * 2026-12-13, transcriptas en `lagrange-desktop/docs/future-implementations/feat-247-s0/console-2026-12-13.md`).
 *
 * El cupo de Go es una sola asignación mensual, y cada modelo la gasta en proporción a su tope mensual en US$ («$1.50
 * of usage on a model with a $15 limit uses 10% of your monthly allowance»); la ventana de 5 h es el 20 % del mes.
 *
 * FEAT-247 (D8) — Los topes cambian con las promociones, y el catálogo (`GET /models`) los trae en vivo
 * (`go.monthly_usage.go`). Los pedidos son proporcionales al tope, así que cada estimación guarda el tope y el precio del
 * día en que se leyó: `estimadoDe` reescala con el tope de hoy (GLM-5.3: 6600 × 200/500 = 2640, comprobado) y avisa si el
 * precio por token cambió (eso no se puede reescalar: hace falta que el usuario pase la Console de nuevo).
 *
 * Es una hoja (sin dependencias). Al poner los números al día, cambiar también `FECHA`.
 */

const FECHA = '2026-12-13';
const FUENTE = 'https://opencode.ai/console/go';

/**
 * `id` → `{ nombre, pedidos5h, tope, precio: [entrada, salida] }` del día de `FECHA`. `gratis: true` (con `pedidos5h` y
 * `tope` en `null`) es sin tope.
 */
const ESTIMADOS = Object.freeze({
  'kimi-k3': { nombre: 'Kimi K3', pedidos5h: 98, tope: 15, precio: [3, 15] },
  'gemini-4-argon': { nombre: 'Gemini 4 Argon', pedidos5h: 142, tope: 15, precio: [4, 20] },
  'qwen3.8-max': { nombre: 'Qwen3.8 Max', pedidos5h: 162, tope: 15, precio: [2, 6] },
  'grok-4.7': { nombre: 'Grok 4.7', pedidos5h: 169, tope: 15, precio: [2, 6] },
  'glm-5.4': { nombre: 'GLM-5.4', pedidos5h: 198, tope: 15, precio: [1.4, 4.4] },
  'qwen4-max': { nombre: 'Qwen4 Max', pedidos5h: 463, tope: 15, precio: [1.5, 4.5] },
  'kimi-k3.1-pro': { nombre: 'Kimi K3.1 Pro', pedidos5h: 588, tope: 60, precio: [2, 10] },
  'minimax-m4': { nombre: 'MiniMax M4', pedidos5h: 790, tope: 15, precio: [0.8, 3.1] },
  'deepseek-v4-pro': { nombre: 'DeepSeek V4 Pro', pedidos5h: 1040, tope: 15, precio: [0.66, 1.98] },
  'step-5': { nombre: 'Step 5', pedidos5h: 1700, tope: 60, precio: [1, 2.7] },
  'gpt-5.6-luna': { nombre: 'GPT-5.6 Luna', pedidos5h: 2050, tope: 15, precio: [0.2, 1.2] },
  'glm-5.3': { nombre: 'GLM-5.3', pedidos5h: 2640, tope: 200, precio: [1.4, 4.4] },
  hy4: { nombre: 'Hy4', pedidos5h: 2710, tope: 60, precio: [0.834, 2.501] },
  'minimax-m3': { nombre: 'MiniMax-M3', pedidos5h: 3210, tope: 60, precio: [0.3, 1.2] },
  'mimo-v2.6-pro': { nombre: 'MiMo-V2.6-Pro', pedidos5h: 3260, tope: 15, precio: [0.435, 0.87] },
  'claude-haiku-5-5': { nombre: 'Claude Haiku 5.5', pedidos5h: 3850, tope: 15, precio: [0.1, 0.5] },
  'minimax-m3.1-flash': { nombre: 'MiniMax M3.1 Flash', pedidos5h: 3880, tope: 20, precio: [0.15, 0.6] },
  'gpt-6-luna': { nombre: 'GPT-6 Luna', pedidos5h: 4230, tope: 15, precio: [0.1, 0.5] },
  'qwen3.7-plus': { nombre: 'Qwen3.7 Plus', pedidos5h: 4310, tope: 60, precio: [0.4, 1.6] },
  'qwen3.8-flash': { nombre: 'Qwen3.8 Flash', pedidos5h: 5400, tope: 30, precio: [0.15, 0.47] },
  'glm-5.3-flash': { nombre: 'GLM-5.3-Flash', pedidos5h: 6320, tope: 60, precio: [0.15, 0.5] },
  'longcat-2.5': { nombre: 'LongCat-2.5', pedidos5h: 11400, tope: 60, precio: [0.3, 1.2] },
  'mimo-v2.6-flash': { nombre: 'MiMo-V2.6-Flash', pedidos5h: 30100, tope: 60, precio: [0.14, 0.28] },
  'deepseek-v4.1-flash': { nombre: 'DeepSeek V4.1 Flash 1017', pedidos5h: 43300, tope: 100, precio: [0.15, 0.6] },
  'muse-spark-1.2-contributor': { nombre: 'Muse Spark 1.2 Contributor', pedidos5h: 45300, tope: 60, precio: [0.1, 0.2] },
  'muse-spark-1.3-contributor': { nombre: 'Muse Spark 1.3 Contributor', pedidos5h: 45300, tope: 60, precio: [0.1, 0.2] },
  'hy4-flash': { nombre: 'Hy4 flash', pedidos5h: 60700, tope: 100, precio: [0.07, 0.281] },
  'beam-contributor': { nombre: 'Beam Contributor', pedidos5h: null, tope: null, precio: [0, 0], gratis: true },
  'iceman-contributor-free': { nombre: 'Iceman Contributor Free', pedidos5h: null, tope: null, precio: [0, 0], gratis: true },
  'muse-ember-1.1-free': { nombre: 'Muse Ember 1.1 Free', pedidos5h: null, tope: null, precio: [0, 0], gratis: true },
  'subq-savant-1.4-free': { nombre: 'SubQ Savant 1.4 Free', pedidos5h: null, tope: null, precio: [0, 0], gratis: true }
});

/** FEAT-247 (D8) — Los grupos por lo que gasta, en orden de evaluación: Gratis primero (R3 F5). */
const GRUPOS = Object.freeze(['gratis', 'rinde-mucho', 'medio', 'caro', 'sin-estimacion']);
const RINDE_MUCHO = 3000;
const MEDIO = 500;
/** FEAT-247 (D10) — Lo barato: lo único que se sondea solo. */
const BARATOS = Object.freeze(['gratis', 'rinde-mucho']);

const numero = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const mismoPrecio = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === 2 && b.length === 2 && a[0] === b[0] && a[1] === b[1];

/**
 * `{ id, nombre, pedidos5h, gratis, grupo, notas }` de un id. `vivo`: lo que trae hoy el catálogo (`{ tope, precio:
 * { entrada, salida } }`), o nada. Con un tope distinto del de la estimación, `pedidos5h` se reescala y `notas` lo dice;
 * con otro precio, solo se avisa. Sin estimación, `nombre` y `pedidos5h` en `null`.
 */
function estimadoDe(id, vivo = null) {
  const e = Object.prototype.hasOwnProperty.call(ESTIMADOS, id) ? ESTIMADOS[id] : null;
  const notas = [];
  const precioVivo = vivo && vivo.precio ? [numero(vivo.precio.entrada), numero(vivo.precio.salida)] : null;
  const gratisVivo = Boolean(precioVivo && precioVivo[0] === 0 && precioVivo[1] === 0);
  const gratis = Boolean((e && e.gratis) || gratisVivo);
  let pedidos5h = e ? e.pedidos5h : null;
  const topeVivo = vivo ? numero(vivo.tope) : null;
  if (e && !e.gratis && pedidos5h !== null && e.tope && topeVivo && topeVivo !== e.tope) {
    pedidos5h = Math.round(pedidos5h * topeVivo / e.tope);
    notas.push(`el tope cambió: ${e.tope} → ${topeVivo} US$ (estimado del ${FECHA})`);
  }
  if (e && !e.gratis && precioVivo && precioVivo.every((p) => p !== null) && e.precio && !mismoPrecio(e.precio, precioVivo)) {
    notas.push(`el precio cambió desde la estimación del ${FECHA}`);
  }
  return { id, nombre: e ? e.nombre : null, pedidos5h, gratis, grupo: grupoDe({ gratis, pedidos5h }), notas };
}

/** El grupo de D8: Gratis primero; después por los pedidos de hoy; sin ellos, Sin estimación. */
function grupoDe({ gratis, pedidos5h }) {
  if (gratis) return 'gratis';
  if (pedidos5h === null || pedidos5h === undefined) return 'sin-estimacion';
  if (pedidos5h >= RINDE_MUCHO) return 'rinde-mucho';
  if (pedidos5h >= MEDIO) return 'medio';
  return 'caro';
}

/** FEAT-247 (D10) — ¿Se puede sondear solo? Gratis o Rinde mucho; Sin estimación cuenta como caro. */
function esBarato(grupo) {
  return BARATOS.includes(grupo);
}

/** Los gratis primero; después, de más a menos pedidos; los sin estimación al final, por id. */
function ordenar(a, b) {
  if (a.gratis !== b.gratis) return a.gratis ? -1 : 1;
  const pa = a.pedidos5h === null ? -1 : a.pedidos5h;
  const pb = b.pedidos5h === null ? -1 : b.pedidos5h;
  return pb - pa || a.id.localeCompare(b.id);
}

/**
 * Los modelos de Go que no se ofrecen. `catalogo`: las fichas del catálogo vivo (`catalogo-go.js`) o, sin él, `null`
 * (entonces, los ids de `ESTIMADOS`). FEAT-247 (D2) — Solo los de chat (R3 F7: `decision` y `embedding`, a ningún
 * lado), cada uno con su `motivo` (`motivos`: `id → texto`), su estimación y en orden. Acepta también una lista de ids
 * (la forma de antes).
 */
function otrosModelos(catalogo, ofrecidos, { motivos = {} } = {}) {
  const fuera = new Set(ofrecidos);
  const fichas = Array.isArray(catalogo)
    ? catalogo.map((f) => (typeof f === 'string' ? { id: f, tipo: 'chat' } : f)).filter((f) => f && typeof f.id === 'string' && f.tipo === 'chat')
    : Object.keys(ESTIMADOS).map((id) => ({ id, tipo: 'chat' }));
  const vistos = new Set();
  const salida = [];
  for (const f of fichas) {
    if (fuera.has(f.id) || vistos.has(f.id)) continue;
    vistos.add(f.id);
    const e = estimadoDe(f.id, f.tope !== undefined || f.precio ? { tope: f.tope, precio: f.precio } : null);
    salida.push({ ...e, nombre: e.nombre || (typeof f.nombre === 'string' ? f.nombre : null), motivo: typeof motivos[f.id] === 'string' ? motivos[f.id] : null });
  }
  return salida.sort(ordenar);
}

module.exports = { FECHA, FUENTE, ESTIMADOS, GRUPOS, BARATOS, RINDE_MUCHO, MEDIO, estimadoDe, grupoDe, esBarato, otrosModelos };
