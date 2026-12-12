'use strict';

/**
 * FEAT-244 D2 y D3 — Los pendientes y los avisos de un alma: `<alma>/pendientes.json` y `<alma>/avisos.json`.
 *
 * Mismo patrón que `cuarentena.json`: el lock y la escritura atómica de `archivos.js`, y falla cerrado (un archivo que no
 * se lee no se pisa: la operación devuelve el error). Los ids no se reusan: `proximo` solo sube.
 *
 * Nadie más escribe estos archivos. Lo que cambia se avisa a quien se suscriba con `alCambiar` (la API v2 lo publica
 * como `pendientes.cambio`).
 */

const path = require('node:path');
const rutas = require('./rutas.js');
const { conLock, escribirAtomico, leerTexto } = require('./archivos.js');
const { escanearPendiente } = require('./escaneo.js');

const MAX_TEXTO = 300;
const MAX_NOTA = 200;
const TOPE_ABIERTOS = 50;
const TOPE_AVISOS = 20;
/** Lo cerrado o terminado se poda al escribir, pasado esto. */
const PODA_MS = 90 * 86400000;
/** Un aviso aprobado o encontrado tarde: hasta acá dispara con «llega tarde»; después pasa a `tarde` sin turno. */
const TARDE_MS = 6 * 3600000;
const VIVOS = Object.freeze(['activo', 'espera-ok', 'disparando']);
const ESTADOS = Object.freeze([...VIVOS, 'hecho', 'tarde', 'fallido', 'cancelado']);
const RE_PENDIENTE = /^p[1-9]\d{0,5}$/;
const RE_AVISO = /^a[1-9]\d{0,5}$/;

const escuchas = new Set();
/** `fn(clave)` cada vez que cambian los pendientes o los avisos de un alma. Devuelve cómo dejar de escuchar. */
function alCambiar(fn) {
  escuchas.add(fn);
  return () => escuchas.delete(fn);
}
function avisarCambio(clave) {
  for (const fn of escuchas) { try { fn(clave); } catch {} }
}

const rutaDe = (clave, cual, env) => path.join(rutas.rutasDe(clave, env).dir, `${cual}.json`);
const ISO = (ms) => new Date(ms).toISOString();
const error = (codigo, motivo) => ({ ok: false, codigo, motivo });

function leerArchivo(destino) {
  const crudo = leerTexto(destino).trim();
  if (!crudo) return { version: 1, proximo: 1, lista: [] };
  const datos = JSON.parse(crudo);
  if (!datos || typeof datos !== 'object' || !Array.isArray(datos.lista)) throw new Error('el archivo no tiene la forma esperada');
  const lista = datos.lista.filter((x) => x && typeof x === 'object' && typeof x.id === 'string');
  // Los ids no se reusan aunque `proximo` falte o venga atrasado (un archivo editado a mano): manda el mayor id visto.
  const mayor = lista.reduce((m, x) => { const k = /^[pa](\d{1,6})$/.exec(x.id); return k ? Math.max(m, Number(k[1])) : m; }, 0);
  const guardado = Number.isInteger(datos.proximo) && datos.proximo > 0 ? datos.proximo : 1;
  return { version: 1, proximo: Math.max(guardado, mayor + 1), lista };
}

/** Lee sin lock: la escritura es atómica. Lanza si no se puede leer. */
function leer(clave, cual, env = process.env) {
  return leerArchivo(rutaDe(clave, cual, env));
}

/**
 * El ciclo leer-cambiar-escribir bajo el lock. `fn(tabla)` devuelve el resultado; si trae `ok: false` no se escribe.
 * Un archivo ilegible no se pisa: el error vuelve como `{ ok: false, codigo: 500 }`.
 */
function cambiar(clave, cual, fn, { env = process.env, esperaMs, ahora = Date.now() } = {}) {
  const destino = rutaDe(clave, cual, env);
  try {
    const r = conLock(destino, () => {
      let tabla;
      try { tabla = leerArchivo(destino); } catch (err) { return error(500, `no pude leer ${cual === 'avisos' ? 'los avisos' : 'los pendientes'}: ${err.message}`); }
      const salida = fn(tabla);
      if (!salida || salida.ok === false) return salida;
      tabla.lista = tabla.lista.filter((x) => !vencido(x, ahora));
      escribirAtomico(destino, `${JSON.stringify(tabla, null, 2)}\n`);
      return salida;
    }, esperaMs === undefined ? {} : { esperaMs });
    if (r && r.ok) avisarCambio(clave);
    return r;
  } catch (err) {
    return error(503, `${cual === 'avisos' ? 'los avisos' : 'los pendientes'} están ocupados: ${err.message}`);
  }
}

/** Lo que se poda: un pendiente cerrado o un aviso terminado hace más de 90 días. */
function vencido(x, ahora) {
  const marca = x.cerrado ? Date.parse(x.cerrado.en || '') : !VIVOS.includes(x.estado) && x.terminado ? Date.parse(x.terminado) : NaN;
  return Number.isFinite(marca) && ahora - marca > PODA_MS;
}

const nivelValido = (n) => (n === 'externa' ? 'externa' : 'interna');
const fuenteValida = (f) => (Array.isArray(f) ? [...new Set(f.map(String))].slice(0, 8) : []);
const textoValido = (texto, max = MAX_TEXTO) => {
  const e = escanearPendiente(String(texto ?? '').slice(0, max * 2));
  if (!e.ok) return { ok: false, motivo: e.motivo === 'vacío' ? 'falta el texto' : `no se guardó: ${e.motivo}` };
  return { ok: true, texto: e.texto.slice(0, max).trim() };
};

// ── Pendientes ────────────────────────────────────────────────────────────────────────────────────────────────────

const abiertos = (lista) => lista.filter((x) => !x.cerrado);

function anotar(clave, { texto, por = 'alma', hilo = null, fuente = [], nivel = 'interna' } = {}, env = process.env, ahora = Date.now()) {
  const t = textoValido(texto);
  if (!t.ok) return error(400, t.motivo);
  return cambiar(clave, 'pendientes', (tabla) => {
    if (abiertos(tabla.lista).length >= TOPE_ABIERTOS) return error(409, `hay ${TOPE_ABIERTOS} pendientes abiertos: hay que cerrar alguno antes`);
    const item = {
      id: `p${tabla.proximo}`, texto: t.texto, creado: ISO(ahora), por: por === 'usuario' ? 'usuario' : 'alma',
      hilo: typeof hilo === 'string' && hilo ? hilo : null,
      nivel: por === 'usuario' ? 'interna' : nivelValido(nivel), fuente: por === 'usuario' ? [] : fuenteValida(fuente), cerrado: null
    };
    tabla.proximo += 1;
    tabla.lista.push(item);
    return { ok: true, item };
  }, { env, ahora });
}

/** Cambia un pendiente que existe. `fn(item)` devuelve `null` si está bien o un error. */
function conPendiente(clave, id, fn, env, ahora) {
  const i = String(id || '').toLowerCase();
  if (!RE_PENDIENTE.test(i)) return error(404, `no hay un pendiente ${id}`);
  return cambiar(clave, 'pendientes', (tabla) => {
    const item = tabla.lista.find((x) => x.id === i);
    if (!item) return error(404, `no hay un pendiente ${i}`);
    const e = fn(item, tabla);
    return e || { ok: true, item };
  }, { env, ahora });
}

/** R1 F8 — Editar no cambia el nivel: una edición no es una aprobación. */
function editar(clave, id, texto, env = process.env, ahora = Date.now()) {
  const t = textoValido(texto);
  if (!t.ok) return error(400, t.motivo);
  return conPendiente(clave, id, (item) => { item.texto = t.texto; item.editado = ISO(ahora); return null; }, env, ahora);
}

function cerrar(clave, id, { por = 'alma', nota = null } = {}, env = process.env, ahora = Date.now()) {
  const n = nota ? textoValido(nota, MAX_NOTA) : null;
  // Una nota que no pasa el escaneo no se descarta en silencio: el cierre no se hace y se dice por qué.
  if (n && !n.ok) return error(400, `la nota ${n.motivo}`);
  return conPendiente(clave, id, (item) => {
    if (item.cerrado) return error(409, `${item.id} ya estaba cerrado`);
    item.cerrado = { en: ISO(ahora), por: por === 'usuario' ? 'usuario' : 'alma', ...(n && n.ok ? { nota: n.texto } : {}) };
    return null;
  }, env, ahora);
}

function reabrir(clave, id, env = process.env, ahora = Date.now()) {
  return conPendiente(clave, id, (item, tabla) => {
    if (!item.cerrado) return error(409, `${item.id} está abierto`);
    if (abiertos(tabla.lista).length >= TOPE_ABIERTOS) return error(409, `hay ${TOPE_ABIERTOS} pendientes abiertos`);
    item.cerrado = null;
    return null;
  }, env, ahora);
}

/** R1 F8 — «Marcar como revisado»: el usuario lo mira y lo da por propio. */
function revisar(clave, id, env = process.env, ahora = Date.now()) {
  return conPendiente(clave, id, (item) => {
    if (item.nivel !== 'externa') return error(409, `${item.id} no tiene contenido de afuera`);
    item.nivel = 'interna';
    item.revisado = ISO(ahora);
    return null;
  }, env, ahora);
}

function borrar(clave, id, env = process.env, ahora = Date.now()) {
  const i = String(id || '').toLowerCase();
  if (!RE_PENDIENTE.test(i)) return error(404, `no hay un pendiente ${id}`);
  return cambiar(clave, 'pendientes', (tabla) => {
    const item = tabla.lista.find((x) => x.id === i);
    if (!item) return error(404, `no hay un pendiente ${i}`);
    tabla.lista = tabla.lista.filter((x) => x.id !== i);
    return { ok: true, item };
  }, { env, ahora });
}

// ── Avisos ────────────────────────────────────────────────────────────────────────────────────────────────────────

const vivos = (lista) => lista.filter((x) => x.estado === 'activo' || x.estado === 'espera-ok');

/** D3 — Con contenido de afuera, `espera-ok`: no dispara hasta que el usuario lo apruebe. `cuando` es un `Date`. */
function agendar(clave, { cuando, texto, hilo = null, fuente = [], nivel = 'interna' } = {}, env = process.env, ahora = Date.now()) {
  const t = textoValido(texto);
  if (!t.ok) return error(400, t.motivo);
  if (!(cuando instanceof Date) || !Number.isFinite(cuando.getTime())) return error(400, 'falta cuándo');
  return cambiar(clave, 'avisos', (tabla) => {
    if (vivos(tabla.lista).length >= TOPE_AVISOS) return error(409, `hay ${TOPE_AVISOS} avisos agendados: hay que cancelar alguno antes`);
    const externa = nivelValido(nivel) === 'externa';
    const item = {
      id: `a${tabla.proximo}`, texto: t.texto, cuando: cuando.toISOString(), creado: ISO(ahora),
      hilo: typeof hilo === 'string' && hilo ? hilo : null, nivel: externa ? 'externa' : 'interna', fuente: fuenteValida(fuente),
      estado: externa ? 'espera-ok' : 'activo', turno: null, detalle: null, terminado: null
    };
    tabla.proximo += 1;
    tabla.lista.push(item);
    return { ok: true, item };
  }, { env, ahora });
}

function conAviso(clave, id, fn, env, ahora, opciones = {}) {
  const i = String(id || '').toLowerCase();
  if (!RE_AVISO.test(i)) return error(404, `no hay un aviso ${id}`);
  return cambiar(clave, 'avisos', (tabla) => {
    const item = tabla.lista.find((x) => x.id === i);
    if (!item) return error(404, `no hay un aviso ${i}`);
    const e = fn(item);
    return e || { ok: true, item };
  }, { env, ahora, ...opciones });
}

const terminar = (item, estado, detalle, ahora) => {
  item.estado = estado;
  item.detalle = detalle ? String(detalle).slice(0, 300) : null;
  item.terminado = ISO(ahora);
};

/** El alma o el usuario lo cancelan: solo uno que todavía no disparó. */
function cancelarAviso(clave, id, { por = 'alma' } = {}, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'activo' && item.estado !== 'espera-ok') return error(409, `${item.id} ya no está agendado (${item.estado})`);
    terminar(item, 'cancelado', por === 'usuario' ? 'lo canceló el usuario' : 'lo canceló el alma', ahora);
    return null;
  }, env, ahora);
}

/** R2 F12 — Aprobar uno vencido: con menos de 6 h de atraso dispara con «llega tarde»; con más, pasa a `tarde`. */
function aprobarAviso(clave, id, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'espera-ok') return error(409, `${item.id} no espera aprobación (${item.estado})`);
    item.nivel = 'interna';
    if (ahora - Date.parse(item.cuando) > TARDE_MS) terminar(item, 'tarde', 'se aprobó pasada su hora', ahora);
    else item.estado = 'activo';
    return null;
  }, env, ahora);
}

function descartarAviso(clave, id, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'espera-ok') return error(409, `${item.id} no espera aprobación (${item.estado})`);
    terminar(item, 'cancelado', 'lo descartó el usuario', ahora);
    return null;
  }, env, ahora);
}

/**
 * D3 (R1 F6) — Pasa un `activo` vencido a `disparando`, con el lock sin espera: si está tomado, `{ ok: false, codigo: 503 }`
 * y el reloj lo intenta en la pasada siguiente. `turno` se completa después con `anotarTurno`.
 */
function marcarDisparando(clave, id, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'activo') return error(409, `${item.id} no está activo (${item.estado})`);
    if (Date.parse(item.cuando) > ahora) return error(409, `${item.id} todavía no venció`);
    item.estado = 'disparando';
    item.disparado = ISO(ahora);
    return null;
  }, env, ahora, { esperaMs: 0 });
}

function anotarTurno(clave, id, turno, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => { item.turno = turno ? String(turno) : null; return null; }, env, ahora);
}

/** El final de un aviso: `hecho`, `fallido`, `cancelado` o `tarde`. Solo desde un estado vivo. */
function cerrarAviso(clave, id, { estado, detalle = null } = {}, env = process.env, ahora = Date.now()) {
  if (!['hecho', 'fallido', 'cancelado', 'tarde'].includes(estado)) return error(400, `estado inválido: ${estado}`);
  return conAviso(clave, id, (item) => {
    if (!VIVOS.includes(item.estado)) return error(409, `${item.id} ya terminó (${item.estado})`);
    terminar(item, estado, detalle, ahora);
    return null;
  }, env, ahora);
}

/** Todo junto, para el panel, `/pendientes` y la API: los pendientes y los avisos. Lanza si algo no se puede leer. */
function listar(clave, env = process.env) {
  return { pendientes: leer(clave, 'pendientes', env).lista, avisos: leer(clave, 'avisos', env).lista };
}

module.exports = {
  MAX_TEXTO, MAX_NOTA, TOPE_ABIERTOS, TOPE_AVISOS, PODA_MS, TARDE_MS, VIVOS, ESTADOS, RE_PENDIENTE, RE_AVISO,
  alCambiar, leer, listar,
  anotar, editar, cerrar, reabrir, revisar, borrar,
  agendar, cancelarAviso, aprobarAviso, descartarAviso, marcarDisparando, anotarTurno, cerrarAviso
};
