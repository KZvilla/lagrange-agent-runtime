'use strict';

/**
 * FEAT-249 D8 — Los encargos de un alma: `<alma>/encargos.json`.
 *
 * El patrón de `pendientes.js`: el lock y la escritura atómica de `archivos.js`, y falla cerrado (un archivo que no se lee
 * no se pisa). Los ids (`e1`…) no se reusan. Lo que cambia se avisa a quien se suscriba con `alCambiar` (la API v2 lo
 * publica como `encargos.cambio`).
 *
 * Estados: `espera-ok` (pedido con contenido de afuera a la vista: espera al usuario, D6), `en-cola`, `corriendo`,
 * `hecho`, `fallido` y `cancelado`. Al arrancar el daemon, un `corriendo` pasa a `fallido` y no se relanza solo: un
 * pedido a Go no se repite sin que alguien lo pida.
 */

const path = require('node:path');
const rutas = require('./rutas.js');
const { conLock, escribirAtomico, leerTexto } = require('./archivos.js');
const { escanearPendiente, redactarSecretos, sanearParaInyeccion } = require('./escaneo.js');

const MAX_TAREA = 600;
const MAX_CARPETA = 40;
/** D7 — El resultado entero, hasta acá; G10 — pasados 7 días, solo el principio. */
const MAX_RESULTADO = 64 * 1024;
const RECORTE_VIEJO = 4096;
const RECORTE_MS = 7 * 86400000;
/** D8 — Lo terminado se borra a los 30 días. */
const PODA_MS = 30 * 86400000;
const DIA_MS = 86400000;
/** D5 — Abiertos a la vez por alma. */
const TOPE_ABIERTOS = 3;
const ABIERTOS = Object.freeze(['espera-ok', 'en-cola', 'corriendo']);
const ESTADOS = Object.freeze([...ABIERTOS, 'hecho', 'fallido', 'cancelado']);
const RE_ENCARGO = /^e[1-9]\d{0,5}$/;

const escuchas = new Set();
/** `fn(clave)` cada vez que cambian los encargos de un alma. Devuelve cómo dejar de escuchar. */
function alCambiar(fn) {
  escuchas.add(fn);
  return () => escuchas.delete(fn);
}
function avisarCambio(clave) {
  for (const fn of escuchas) { try { fn(clave); } catch {} }
}

const rutaDe = (clave, env) => path.join(rutas.rutasDe(clave, env).dir, 'encargos.json');
const ISO = (ms) => new Date(ms).toISOString();
const error = (codigo, motivo) => ({ ok: false, codigo, motivo });

function leerArchivo(destino) {
  const crudo = leerTexto(destino).trim();
  if (!crudo) return { version: 1, proximo: 1, lista: [] };
  const datos = JSON.parse(crudo);
  if (!datos || typeof datos !== 'object' || !Array.isArray(datos.lista)) throw new Error('el archivo no tiene la forma esperada');
  const lista = datos.lista.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && RE_ENCARGO.test(x.id));
  const mayor = lista.reduce((m, x) => Math.max(m, Number(x.id.slice(1))), 0);
  const guardado = Number.isInteger(datos.proximo) && datos.proximo > 0 ? datos.proximo : 1;
  return { version: 1, proximo: Math.max(guardado, mayor + 1), lista };
}

/** Lee sin lock (la escritura es atómica). Lanza si no se puede leer. */
function leer(clave, env = process.env) {
  return leerArchivo(rutaDe(clave, env));
}

/** G10 y D8 — Pasados 7 días, el resultado se recorta; a los 30, el encargo terminado se borra. */
function podar(lista, ahora) {
  return lista.filter((x) => {
    const fin = Date.parse(x.fin || '');
    // FEAT-252 D7 — Un cambio con la rama sin decidir no se poda: la rama sigue en el repo.
    if (x.tipo === 'cambio' && x.rama && x.rama.estado === 'pendiente') return true;
    return ABIERTOS.includes(x.estado) || !Number.isFinite(fin) || ahora - fin <= PODA_MS;
  }).map((x) => {
    const fin = Date.parse(x.fin || '');
    if (typeof x.resultado === 'string' && x.resultado.length > RECORTE_VIEJO && Number.isFinite(fin) && ahora - fin > RECORTE_MS) {
      return { ...x, resultado: `${x.resultado.slice(0, RECORTE_VIEJO)}\n[…recortado a los 7 días]`, recortado: true };
    }
    return x;
  });
}

/** El ciclo leer-cambiar-escribir bajo el lock. `fn(tabla)` devuelve el resultado; con `ok: false` no se escribe. */
function cambiar(clave, fn, { env = process.env, esperaMs, ahora = Date.now() } = {}) {
  const destino = rutaDe(clave, env);
  try {
    const r = conLock(destino, () => {
      let tabla;
      try { tabla = leerArchivo(destino); } catch (err) { return error(500, `no pude leer los encargos: ${err.message}`); }
      const salida = fn(tabla);
      if (!salida || salida.ok === false) return salida;
      tabla.lista = podar(tabla.lista, ahora);
      escribirAtomico(destino, `${JSON.stringify(tabla, null, 2)}\n`);
      return salida;
    }, esperaMs === undefined ? {} : { esperaMs });
    if (r && r.ok) avisarCambio(clave);
    return r;
  } catch (err) {
    return error(503, `los encargos están ocupados: ${err.message}`);
  }
}

/** El resultado como se guarda y como lo lee el alma: sin secretos y sin marcas que se hagan pasar por el sistema (C13). */
function limpiarResultado(texto) {
  const t = sanearParaInyeccion(redactarSecretos(String(texto ?? '')).texto);
  return t.length > MAX_RESULTADO ? `${t.slice(0, MAX_RESULTADO)}\n[…cortado a 64 KB]` : t;
}

/** FEAT-250 D1 — `interna`, `local` (desde un hilo con la entrega de una carpeta de confianza) o `externa`; lo demás, `externa`. */
const nivelValido = (n) => (n === 'interna' || n === 'local' ? n : 'externa');
const fuenteValida = (f) => (Array.isArray(f) ? [...new Set(f.map(String))].slice(0, 8) : []);
/**
 * Un fallido que dice que no mandó ningún pedido (`uso.pedidos === 0`: sin cupo, carpeta quitada, encargos apagados) no
 * gastó nada. Sin `uso` no se sabe (el reinicio cortó uno que corría, una excepción): cuenta.
 */
const fallidoSinPedidos = (x) => x.estado === 'fallido' && Boolean(x.uso) && Number(x.uso.pedidos) === 0;
/**
 * Los que cuentan para el tope por día: los de las últimas 24 h, salvo los descartados sin correr y (F5) los fallidos
 * sin pedidos.
 */
const cuentaDelDia = (x, ahora) => ahora - Date.parse(x.creado || '') < DIA_MS && !(x.estado === 'cancelado' && !x.inicio) && !fallidoSinPedidos(x);

/**
 * D1, D5, D6 — Un encargo nuevo. `porDia`: el tope de las últimas 24 h. Con `nivel: 'externa'` queda `espera-ok`.
 * FEAT-250 D1 — Con `local` nace `en-cola`, pero guarda su nivel y su fuente: `ver_pendientes` lo sigue contando como de afuera.
 * Devuelve `{ ok, item }` o `{ ok: false, codigo, motivo }`; el motivo de un tope dice cuándo se libera.
 */
function crear(clave, { tarea, carpeta, nivel = 'interna', fuente = [], porDia = 5, por = 'alma' } = {}, env = process.env, ahora = Date.now()) {
  const e = escanearPendiente(String(tarea ?? '').slice(0, MAX_TAREA * 2));
  if (!e.ok) return error(400, e.motivo === 'vacío' ? 'falta la tarea' : `no se guardó: ${e.motivo}`);
  const nombre = String(carpeta ?? '').trim().slice(0, MAX_CARPETA);
  if (!nombre) return error(400, 'falta la carpeta');
  return cambiar(clave, (tabla) => {
    if (tabla.lista.filter((x) => ABIERTOS.includes(x.estado)).length >= TOPE_ABIERTOS) {
      return error(409, `ya hay ${TOPE_ABIERTOS} encargos abiertos: hay que esperar a que termine uno o cancelarlo`);
    }
    // El tope vive acá, donde está la cuenta: un valor que no sea entero ≥ 1 vale el de fábrica.
    const tope = Number.isInteger(porDia) && porDia >= 1 ? porDia : 5;
    const delDia = tabla.lista.filter((x) => cuentaDelDia(x, ahora)).sort((a, b) => Date.parse(a.creado) - Date.parse(b.creado));
    if (delDia.length >= tope) {
      const libre = Date.parse(delDia[delDia.length - tope].creado) + DIA_MS;
      return error(429, `ya se usaron los ${tope} encargos de las últimas 24 h; se libera uno el ${ISO(libre)}`);
    }
    const n = por === 'usuario' ? 'interna' : nivelValido(nivel);
    const item = {
      id: `e${tabla.proximo}`, tarea: e.texto.slice(0, MAX_TAREA).trim(), carpeta: nombre,
      estado: n === 'externa' ? 'espera-ok' : 'en-cola', nivel: n, fuente: n === 'interna' ? [] : fuenteValida(fuente), por,
      creado: ISO(ahora), inicio: null, fin: null, motor: null, modelo: null, uso: null, resultado: null, error: null, entrega: null
    };
    tabla.proximo += 1;
    tabla.lista.push(item);
    return { ok: true, item };
  }, { env, ahora });
}

/**
 * FEAT-252 D1, D3 — Un encargo de cambio. `plan`: `{ titulo, contexto, tareas: [{ titulo, detalle, listo?, archivos? }],
 * preparado?, nota?, base?, revision? }`, ya validado (la herramienta o `preparados.tomar`). `esperaOk`: un preparado de
 * una carpeta sin confianza espera el OK cualquiera sea el hilo. El resto, la regla de siempre: `externa` → `espera-ok`.
 * Comparte los topes con las lecturas. `tarea` guarda el título (R1 F11): la vista, el contrato y `/pendientes` la leen.
 */
function crearCambio(clave, { plan, carpeta, nivel = 'interna', fuente = [], porDia = 5, por = 'alma', esperaOk = false } = {}, env = process.env, ahora = Date.now()) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.tareas) || !plan.tareas.length) return error(400, 'faltan las tareas');
  const e = escanearPendiente(String(plan.titulo ?? '').slice(0, 200));
  if (!e.ok) return error(400, e.motivo === 'vacío' ? 'falta el título' : `no se guardó: ${e.motivo}`);
  // Las tareas del alma pasan por el escáner de una línea; las de un preparado ya pasaron por el de documentos.
  if (!plan.preparado) {
    for (const [i, t] of plan.tareas.entries()) {
      for (const campo of ['titulo', 'detalle', 'listo']) {
        if (!t[campo]) continue;
        const r = escanearPendiente(String(t[campo]));
        if (!r.ok) return error(400, `tarea ${i + 1} (${campo}): no se guardó: ${r.motivo}`);
      }
    }
  }
  if (plan.nota) {
    const r = escanearPendiente(String(plan.nota));
    if (!r.ok) return error(400, `la nota: no se guardó: ${r.motivo}`);
  }
  const nombre = String(carpeta ?? '').trim().slice(0, MAX_CARPETA);
  if (!nombre) return error(400, 'falta la carpeta');
  return cambiar(clave, (tabla) => {
    if (tabla.lista.filter((x) => ABIERTOS.includes(x.estado)).length >= TOPE_ABIERTOS) {
      return error(409, `ya hay ${TOPE_ABIERTOS} encargos abiertos: hay que esperar a que termine uno o cancelarlo`);
    }
    const tope = Number.isInteger(porDia) && porDia >= 1 ? porDia : 5;
    const delDia = tabla.lista.filter((x) => cuentaDelDia(x, ahora)).sort((a, b) => Date.parse(a.creado) - Date.parse(b.creado));
    if (delDia.length >= tope) {
      const libre = Date.parse(delDia[delDia.length - tope].creado) + DIA_MS;
      return error(429, `ya se usaron los ${tope} encargos de las últimas 24 h; se libera uno el ${ISO(libre)}`);
    }
    const n = por === 'usuario' ? 'interna' : nivelValido(nivel);
    const titulo = e.texto.slice(0, 80).trim();
    const item = {
      id: `e${tabla.proximo}`, tipo: 'cambio', tarea: titulo, titulo, carpeta: nombre,
      estado: por !== 'usuario' && (n === 'externa' || esperaOk) ? 'espera-ok' : 'en-cola', nivel: n, fuente: n === 'interna' ? [] : fuenteValida(fuente), por,
      creado: ISO(ahora), inicio: null, fin: null, motor: null, modelo: null, uso: null, resultado: null, error: null, entrega: null,
      plan: {
        contexto: String(plan.contexto || '').slice(0, 2000),
        tareas: plan.tareas.map((t) => ({ titulo: String(t.titulo), detalle: String(t.detalle), ...(t.listo ? { listo: String(t.listo) } : {}), ...(t.archivos ? { archivos: String(t.archivos) } : {}) })),
        ...(plan.preparado ? { preparado: String(plan.preparado) } : {}), ...(plan.nota ? { nota: String(plan.nota) } : {}),
        ...(plan.base ? { base: String(plan.base) } : {}), ...(typeof plan.revision === 'boolean' ? { revision: plan.revision } : {})
      },
      base: null, rama: null,
      tareas: plan.tareas.map((t) => ({ titulo: String(t.titulo), estado: 'pendiente' })),
      revision: null
    };
    tabla.proximo += 1;
    tabla.lista.push(item);
    return { ok: true, item };
  }, { env, ahora });
}

/**
 * FEAT-252 D4 — Quien corre un cambio anota lo que va pasando: `base`, `rama`, el estado de cada tarea, la revisión.
 * `parche` se mezcla por campo (`tareas` va entera). Vale también con el encargo ya terminado (la rama se decide
 * después).
 */
const CAMPOS_CAMBIO = Object.freeze(['base', 'rama', 'tareas', 'revision']);
function anotarCambio(clave, id, parche, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (item.tipo !== 'cambio') return error(409, `${id} no es un encargo de cambio`);
    for (const k of CAMPOS_CAMBIO) if (parche && Object.hasOwn(parche, k)) item[k] = parche[k];
    return { ok: true, item };
  }, env, ahora);
}

function conEncargo(clave, id, fn, env, ahora) {
  if (!RE_ENCARGO.test(String(id))) return error(400, `«${String(id).slice(0, 20)}» no es un encargo (e1, e2…)`);
  return cambiar(clave, (tabla) => {
    const item = tabla.lista.find((x) => x.id === id);
    if (!item) return error(404, `no hay un encargo ${id}`);
    return fn(item, tabla);
  }, { env, ahora });
}

/** D6 — El usuario aprueba uno que esperaba: pasa a la cola. */
function aprobar(clave, id, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (item.estado !== 'espera-ok') return error(409, `${id} no espera aprobación (está ${item.estado})`);
    item.estado = 'en-cola';
    item.aprobado = ISO(ahora);
    return { ok: true, item };
  }, env, ahora);
}

/** D6 — El usuario descarta uno que esperaba. */
function descartar(clave, id, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (item.estado !== 'espera-ok') return error(409, `${id} no espera aprobación (está ${item.estado})`);
    item.estado = 'cancelado';
    item.fin = ISO(ahora);
    item.error = 'descartado por el usuario';
    return { ok: true, item };
  }, env, ahora);
}

/** D5 — Cancelar uno abierto. `corriendo: true` si estaba corriendo (quien lo corre tiene que abortarlo). */
function cancelar(clave, id, { por = 'alma' } = {}, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (!ABIERTOS.includes(item.estado)) return error(409, `${id} ya terminó (está ${item.estado})`);
    const corriendo = item.estado === 'corriendo';
    item.estado = 'cancelado';
    item.fin = ISO(ahora);
    item.error = por === 'usuario' ? 'cancelado por el usuario' : 'cancelado por el alma';
    return { ok: true, item, corriendo };
  }, env, ahora);
}

/** E7 — Quien corre los encargos toma uno de la cola. Si ya no está `en-cola` (lo cancelaron), `409`. */
function marcarCorriendo(clave, id, { motor = null, modelo = null } = {}, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (item.estado !== 'en-cola') return error(409, `${id} ya no está en la cola (está ${item.estado})`);
    item.estado = 'corriendo';
    item.inicio = ISO(ahora);
    item.motor = motor;
    item.modelo = modelo;
    return { ok: true, item };
  }, env, ahora);
}

/**
 * Cierra una corrida: `hecho` con el resultado limpio, o `fallido` con el error. Uno que se canceló mientras corría
 * queda `cancelado` (no se le pisa el estado), con el uso que llegó a gastar.
 */
function terminar(clave, id, { ok, resultado = null, error: motivo = null, motor = null, modelo = null, uso = null } = {}, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    if (motor) item.motor = motor;
    if (modelo) item.modelo = modelo;
    if (uso) item.uso = uso;
    if (item.estado === 'cancelado') return { ok: true, item, cancelado: true };
    if (item.estado !== 'corriendo') return error(409, `${id} no está corriendo (está ${item.estado})`);
    item.estado = ok ? 'hecho' : 'fallido';
    item.fin = ISO(ahora);
    item.resultado = ok ? limpiarResultado(resultado) : null;
    item.error = ok ? null : String(motivo || 'falló sin motivo').slice(0, 400);
    return { ok: true, item };
  }, env, ahora);
}

/** G9 — Cómo salió la entrega del resultado al alma: `ok`, `fallida`, `sin-turno` (casilla apagada) o `texto`. */
function marcarEntrega(clave, id, entrega, env = process.env, ahora = Date.now()) {
  return conEncargo(clave, id, (item) => {
    item.entrega = String(entrega).slice(0, 20);
    return { ok: true, item };
  }, env, ahora);
}

/** D8 — Al arrancar el daemon: un `corriendo` lo cortó el reinicio. No se relanza solo. */
function alArrancar(clave, env = process.env, ahora = Date.now()) {
  let leido;
  try { leido = leer(clave, env); } catch { return { ok: false, cortados: [] }; }
  if (!leido.lista.some((x) => x.estado === 'corriendo')) return { ok: true, cortados: [] };
  const cortados = [];
  const r = cambiar(clave, (tabla) => {
    for (const x of tabla.lista) {
      if (x.estado !== 'corriendo') continue;
      x.estado = 'fallido';
      x.fin = ISO(ahora);
      x.error = 'el reinicio del daemon lo cortó (no se relanza solo)';
      cortados.push(x.id);
    }
    return { ok: true };
  }, { env, ahora });
  return { ok: Boolean(r && r.ok), cortados };
}

/** FEAT-252 D5 — Los pasos de un cambio: `<alma>/encargos/<id>/pasos.jsonl` (los escribe la cola, ya redactados). */
const MAX_PASOS_GUARDADOS = 2000;
function rutaPasos(clave, id, env = process.env) {
  if (!RE_ENCARGO.test(String(id))) throw new Error(`«${String(id).slice(0, 20)}» no es un encargo`);
  return path.join(rutas.rutasDe(clave, env).dir, 'encargos', id, 'pasos.jsonl');
}
/** Los pasos guardados de un cambio, del más viejo al más nuevo (`[]` si no hay). */
function leerPasos(clave, id, env = process.env) {
  let crudo = '';
  try { crudo = leerTexto(rutaPasos(clave, id, env)); } catch { return []; }
  const out = [];
  for (const l of crudo.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out.slice(-MAX_PASOS_GUARDADOS);
}

/** La lista de un alma, o `{ ok: false }` si no se puede leer. */
function listar(clave, env = process.env) {
  try { return { ok: true, lista: leer(clave, env).lista }; } catch (err) { return error(500, `no pude leer los encargos: ${err.message}`); }
}

module.exports = {
  MAX_TAREA, MAX_RESULTADO, RECORTE_VIEJO, TOPE_ABIERTOS, ABIERTOS, ESTADOS, RE_ENCARGO, PODA_MS, RECORTE_MS,
  alCambiar, rutaDe, leer, crear, crearCambio, anotarCambio, CAMPOS_CAMBIO, rutaPasos, leerPasos, MAX_PASOS_GUARDADOS, cuentaDelDia, aprobar, descartar, cancelar, marcarCorriendo, terminar, marcarEntrega, alArrancar, listar, limpiarResultado
};
