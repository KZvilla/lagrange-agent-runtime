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
const cuandoLib = require('./cuando.js');

const MAX_TEXTO = 300;
const MAX_NOTA = 200;
/** FEAT-251 D1 — La tarea de un aviso: lo que el alma hace a esa hora. El mismo tope que la de un encargo. */
const MAX_TAREA = 600;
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

/** FEAT-250 D1 — Falla cerrado: solo `interna` es interna; `local` (una carpeta de confianza) y lo desconocido, `externa`. */
const nivelValido = (n) => (n === 'interna' ? 'interna' : 'externa');
const fuenteValida = (f) => (Array.isArray(f) ? [...new Set(f.map(String))].slice(0, 8) : []);
const textoValido = (texto, max = MAX_TEXTO) => {
  const e = escanearPendiente(String(texto ?? '').slice(0, max * 2));
  if (!e.ok) return { ok: false, motivo: e.motivo === 'vacío' ? 'falta el texto' : `no se guardó: ${e.motivo}` };
  return { ok: true, texto: e.texto.slice(0, max).trim() };
};

/**
 * FEAT-251 D1 — La tarea: `null`/`undefined`/vacía → sin tarea; más larga que el tope se rechaza con el motivo (no se
 * corta: el alma la reescribe más corta). Pasa por el mismo escaneo que el texto.
 */
function tareaValida(tarea) {
  if (tarea === null || tarea === undefined || (typeof tarea === 'string' && !tarea.trim())) return { ok: true, tarea: null };
  if (typeof tarea !== 'string') return { ok: false, motivo: 'la tarea tiene que ser texto' };
  // impl R1 N3 — El motivo dice el largo real, aunque el escaneo mire solo el principio.
  if (tarea.trim().length > MAX_TAREA * 4) return { ok: false, motivo: `la tarea tiene ${tarea.trim().length} caracteres y el tope es ${MAX_TAREA}: escribila más corta` };
  const e = escanearPendiente(tarea);
  if (!e.ok) return e.motivo === 'vacío' ? { ok: true, tarea: null } : { ok: false, motivo: `la tarea no se guardó: ${e.motivo}` };
  const t = e.texto.trim();
  if (t.length > MAX_TAREA) return { ok: false, motivo: `la tarea tiene ${t.length} caracteres y el tope es ${MAX_TAREA}: escribila más corta` };
  return { ok: true, tarea: t };
}
/**
 * FEAT-251 D2/D4 (R2 F3) — La tarea corre si el aviso la tiene y es del usuario (la escribió él) o la casilla
 * `almas_avisos_tarea` está prendida (gobierna al alma, como `almas_avisos_repetidos`).
 */
const tareaVigente = (x, { conTarea = true } = {}) => Boolean(x && typeof x.tarea === 'string' && x.tarea && (x.por === 'usuario' || conTarea));
/** FEAT-251 D1 — Un aviso de solo texto no tiene turno: no puede tener tarea. */
const SIN_TAREA_EN_TEXTO = 'un aviso de solo texto no tiene turno, así que no puede tener tarea';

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

/** Los que cuentan para el tope: también el que está escribiendo ahora (impl R1 F5 de FEAT-245). */
const vivos = (lista) => lista.filter((x) => VIVOS.includes(x.estado));

const MODOS = Object.freeze(['alma', 'texto']);
/** FEAT-245 D4 — Los avisos de antes no tienen `por` ni `modo`: son del alma y los escribe ella. */
const porDe = (x) => (x && x.por === 'usuario' ? 'usuario' : 'alma');
const modoDe = (x) => (x && x.modo === 'texto' ? 'texto' : 'alma');

/**
 * D3 — Con contenido de afuera, `espera-ok`: no dispara hasta que el usuario lo apruebe. `cuando` es un `Date`.
 * FEAT-245 — `repite` (una regla de `cuando.js`, o `null`): la primera vez es `cuando` si la cumple, si no la que viene.
 * Uno del usuario (`por: 'usuario'`) nace `interna` y `activo`, y puede ser `modo: 'texto'` (sin turno); uno del alma es
 * siempre `modo: 'alma'`.
 */
function agendar(clave, { cuando, texto, hilo = null, fuente = [], nivel = 'interna', repite = null, por = 'alma', modo = 'alma', tarea = null } = {}, env = process.env, ahora = Date.now()) {
  const t = textoValido(texto);
  if (!t.ok) return error(400, t.motivo);
  const ta = tareaValida(tarea);
  if (!ta.ok) return error(400, ta.motivo);
  if (!(cuando instanceof Date) || !Number.isFinite(cuando.getTime())) return error(400, 'falta cuándo');
  const regla = repite === null || repite === undefined ? null : cuandoLib.normalizarRepite(repite);
  if (repite && !regla) return error(400, 'la regla de repetición no es válida');
  const primera = regla ? cuandoLib.primeraVez(regla, cuando) : cuando;
  if (!primera) return error(400, 'la regla de repetición no es válida');
  const delUsuario = por === 'usuario';
  if (delUsuario && !MODOS.includes(modo)) return error(400, `modo tiene que ser ${MODOS.join(' o ')}`);
  if (ta.tarea && delUsuario && modo === 'texto') return error(400, SIN_TAREA_EN_TEXTO);
  return cambiar(clave, 'avisos', (tabla) => {
    if (vivos(tabla.lista).length >= TOPE_AVISOS) return error(409, `hay ${TOPE_AVISOS} avisos agendados: hay que cancelar alguno antes`);
    const externa = !delUsuario && nivelValido(nivel) === 'externa';
    const item = {
      id: `a${tabla.proximo}`, texto: t.texto, cuando: primera.toISOString(), creado: ISO(ahora),
      hilo: typeof hilo === 'string' && hilo ? hilo : null, nivel: externa ? 'externa' : 'interna', fuente: delUsuario ? [] : fuenteValida(fuente),
      estado: externa ? 'espera-ok' : 'activo', turno: null, detalle: null, terminado: null,
      por: delUsuario ? 'usuario' : 'alma', modo: delUsuario && modo === 'texto' ? 'texto' : 'alma', repite: regla, veces: 0, ultima: null,
      // FEAT-251 D1 — Solo si tiene: los avisos sin tarea conservan la forma de antes.
      ...(ta.tarea ? { tarea: ta.tarea } : {})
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

/** Un aviso que está escribiendo ahora no se cancela ni se edita: espera a que termine esa vez. */
const noAgendado = (item) => (item.estado === 'disparando'
  ? error(409, `${item.id} está escribiendo ahora; probá en un momento`)
  : error(409, `${item.id} ya no está agendado (${item.estado})`));

/** El alma o el usuario lo cancelan: solo uno que todavía no disparó. FEAT-245 — Uno que se repite: la serie entera. */
function cancelarAviso(clave, id, { por = 'alma' } = {}, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'activo' && item.estado !== 'espera-ok') return noAgendado(item);
    terminar(item, 'cancelado', por === 'usuario' ? 'lo canceló el usuario' : 'lo canceló el alma', ahora);
    return null;
  }, env, ahora);
}

/**
 * R2 F12 — Aprobar uno vencido: con menos de 6 h de atraso dispara con «llega tarde»; con más, pasa a `tarde`.
 * FEAT-245 (R1 F3) — Uno que se repite, con más de 6 h, no termina: se reagenda para la próxima vez, sin mandar nada.
 */
function aprobarAviso(clave, id, env = process.env, ahora = Date.now()) {
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'espera-ok') return error(409, `${item.id} no espera aprobación (${item.estado})`);
    item.nivel = 'interna';
    if (ahora - Date.parse(item.cuando) <= TARDE_MS) { item.estado = 'activo'; return null; }
    if (!item.repite) { terminar(item, 'tarde', 'se aprobó pasada su hora', ahora); return null; }
    const proxima = cuandoLib.siguiente(item.repite, new Date(ahora));
    if (!proxima) { terminar(item, 'fallido', 'la regla de repetición no es válida', ahora); return null; }
    item.cuando = proxima.toISOString();
    item.estado = 'activo';
    return null;
  }, env, ahora);
}

/**
 * FEAT-245 D4 — Editar texto, `cuando` (un `Date` ya validado), `repite` (el objeto de la API sin armar, `null` para
 * sacarlo; `undefined` no lo toca) y `modo`. Solo uno `activo` o `espera-ok`, y no aprueba. Si cambia `cuando`, la hora
 * de la regla sale de ahí (R1 F4).
 */
function editarAviso(clave, id, { texto, cuando, repite, modo, tarea } = {}, env = process.env, ahora = Date.now()) {
  const t = texto === undefined ? null : textoValido(texto);
  if (t && !t.ok) return error(400, t.motivo);
  // FEAT-251 D1 — `tarea`: `undefined` no la toca; `null` (o vacía) la quita.
  const ta = tarea === undefined ? null : tareaValida(tarea);
  if (ta && !ta.ok) return error(400, ta.motivo);
  if (cuando !== undefined && (!(cuando instanceof Date) || !Number.isFinite(cuando.getTime()))) return error(400, 'falta cuándo');
  if (modo !== undefined && !MODOS.includes(modo)) return error(400, `modo tiene que ser ${MODOS.join(' o ')}`);
  return conAviso(clave, id, (item) => {
    if (item.estado !== 'activo' && item.estado !== 'espera-ok') return noAgendado(item);
    const fecha = cuando || new Date(item.cuando);
    let regla = item.repite ? cuandoLib.normalizarRepite(item.repite) : null;
    if (repite !== undefined) {
      const r = cuandoLib.repeticionDeApi(repite, fecha);
      if (!r.ok) return error(400, r.motivo);
      regla = r.repite;
    } else if (regla && cuando) {
      regla = { ...regla, hora: cuandoLib.horaDe(fecha) };
    }
    const primera = regla && (cuando || repite !== undefined) ? cuandoLib.primeraVez(regla, fecha) : fecha;
    if (!primera) return error(400, 'la regla de repetición no es válida');
    // FEAT-251 (R1 N3) — El estado que queda: uno de solo texto no puede tener tarea, se cambie el modo o la tarea.
    const modoFinal = modo !== undefined ? modo : modoDe(item);
    const tareaFinal = ta ? ta.tarea : (item.tarea || null);
    if (modoFinal === 'texto' && tareaFinal) return error(400, SIN_TAREA_EN_TEXTO);
    if (t) item.texto = t.texto;
    if (modo !== undefined) item.modo = modo;
    if (ta) { if (ta.tarea) item.tarea = ta.tarea; else delete item.tarea; }
    item.repite = regla;
    item.cuando = primera.toISOString();
    item.editado = ISO(ahora);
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

/**
 * FEAT-245 D2 — El final de **una vez**. Uno sin `repite` termina (`cerrarAviso`). Uno que se repite guarda la vez en
 * `ultima`, suma `veces` y vuelve a `activo` con la próxima vez **futura** (las perdidas no se acumulan). Una regla que no
 * se entiende (un archivo editado a mano, R2 F4) termina el aviso como `fallido`: nunca queda un `cuando` vacío.
 */
function cerrarVez(clave, id, { estado, detalle = null } = {}, env = process.env, ahora = Date.now()) {
  if (!['hecho', 'fallido', 'cancelado', 'tarde'].includes(estado)) return error(400, `estado inválido: ${estado}`);
  return conAviso(clave, id, (item) => {
    if (!VIVOS.includes(item.estado)) return error(409, `${item.id} ya terminó (${item.estado})`);
    if (!item.repite) { terminar(item, estado, detalle, ahora); return null; }
    const desde = Math.max(Date.parse(item.cuando) || 0, ahora);
    const proxima = cuandoLib.siguiente(item.repite, new Date(desde));
    if (!proxima) { terminar(item, 'fallido', 'la regla de repetición no es válida', ahora); return null; }
    item.ultima = { en: ISO(ahora), cuando: item.cuando, estado, detalle: detalle ? String(detalle).slice(0, 300) : null };
    item.veces = (Number.isInteger(item.veces) && item.veces >= 0 ? item.veces : 0) + 1;
    item.cuando = proxima.toISOString();
    item.estado = 'activo';
    item.detalle = null;
    return null;
  }, env, ahora);
}

/** El final de un aviso: `hecho`, `fallido`, `cancelado` o `tarde`. Solo desde un estado vivo. */
/** FEAT-245 (impl R2 F5) — Es `cerrarVez`: así un llamador futuro no corta una serie sin querer. */
function cerrarAviso(clave, id, opciones = {}, env = process.env, ahora = Date.now()) {
  return cerrarVez(clave, id, opciones, env, ahora);
}

/** Todo junto, para el panel, `/pendientes` y la API: los pendientes y los avisos. Lanza si algo no se puede leer. */
function listar(clave, env = process.env) {
  return { pendientes: leer(clave, 'pendientes', env).lista, avisos: leer(clave, 'avisos', env).lista };
}

module.exports = {
  MAX_TEXTO, MAX_NOTA, MAX_TAREA, tareaValida, tareaVigente, SIN_TAREA_EN_TEXTO, TOPE_ABIERTOS, TOPE_AVISOS, PODA_MS, TARDE_MS, VIVOS, ESTADOS, RE_PENDIENTE, RE_AVISO,
  alCambiar, leer, listar,
  anotar, editar, cerrar, reabrir, revisar, borrar,
  agendar, cancelarAviso, aprobarAviso, descartarAviso, marcarDisparando, anotarTurno, cerrarAviso,
  MODOS, porDe, modoDe, editarAviso, cerrarVez
};
