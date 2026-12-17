/**
 * FEAT-237 D7 — La cuarentena de un alma: lo que quiso guardar en un hilo contaminado, retenido hasta que el usuario lo
 * revise.
 *
 * Un hilo que trajo contenido de afuera (FEAT-172) no escribe memoria: una inyección puede actuar en cualquier turno
 * siguiente. Antes, las operaciones del bloque `<alma>` de ese hilo y la nota de su cierre se tiraban. Ahora se retienen
 * acá, y el usuario las aprueba o las descarta en el Panel del Alma de Desktop o con `/alma` en Telegram. Hasta entonces
 * nada entra a `memoria.md`, a `usuario.md`, al archivo ni a `traspaso.json`.
 *
 *   <dir del alma>/cuarentena.json
 *   { "entradas": [ { id, creada, origen, hilo, motor, fuente, nivel, procedencia,
 *                     operaciones: [ { tipo, prefijo, id?, texto?, tema?, antes? } ],
 *                     nota?: { texto, motivo, creado }, promoviendo? } ] }
 *
 * Copia la forma de SEC-021 (`agents/cuarentena.js`) sin compartirla: el lock y la escritura atómica de `archivos.js`, la
 * procedencia, la marca `promoviendo` y falla cerrado. No se reusa aquel almacén: no mira `LAGRANGE_ALMAS_DIR`, promueve
 * contra mcp-memory y mezclaría los dominios de agentes y almas (`decision-souls-post-v0.26.0.md`).
 *
 * - **`escanear()` dos veces:** al retener (lo que no pasa no se guarda: queda como rechazo) y al promover (una regla nueva
 *   del escaneo vale también para lo que esperaba).
 * - **El texto que la operación toca (`antes`):** un `reemplazar`, `archivar` u `olvidar` guarda el texto que tenía ese id
 *   al retenerse. Al promover, si ese id ya no dice lo mismo, la operación se rechaza («cambió mientras esperaba»): el
 *   alma decidió sobre un texto que ya no existe. Un `olvidar` muestra lo que se borra.
 * - **La nota:** no pisa una nota limpia más nueva, y si venció (`traspaso.VIGENCIA_MS`) se descarta.
 * - **Falla cerrado:** si `retener` no puede escribir, quien llama no aplica nada (lo de ese hilo se pierde antes que
 *   pasar sin revisar).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const rutas = require('./rutas.js');
const recuerdos = require('./recuerdos.js');
const archivo = require('./archivo.js');
const traspaso = require('./traspaso.js');
const diario = require('./diario.js');
const { escanear } = require('./escaneo.js');
const { conLock, escribirAtomico, leerTexto } = require('./archivos.js');

/** Las entradas que se guardan por alma; pasado el tope se cae la más vieja que no se esté promoviendo. */
const TOPE = 100;
const ID_VALIDO = /^qa_[a-z0-9]{6,40}$/;
/** Una promoción a medias (el proceso se cayó) se puede reintentar pasado esto. */
const PROMOCION_VENCE_MS = 2 * 60 * 1000;
const ORIGENES = new Set(['turno', 'cierre']);
const TIPOS = new Set(['agregar', 'reemplazar', 'archivar', 'olvidar']);
const MOTIVO_CAMBIO = 'cambió mientras esperaba';

function ruta(clave, env = process.env) {
  return path.join(rutas.rutasDe(clave, env).dir, 'cuarentena.json');
}

function leerTabla(destino) {
  const crudo = leerTexto(destino).trim();
  if (!crudo) return { entradas: [] };
  const datos = JSON.parse(crudo);
  return { entradas: datos && Array.isArray(datos.entradas) ? datos.entradas : [] };
}

function guardarTabla(destino, tabla) {
  escribirAtomico(destino, `${JSON.stringify(tabla, null, 2)}\n`);
}

function promoviendoVigente(entrada, ahora) {
  const marca = Date.parse(entrada.promoviendo || '');
  return Number.isFinite(marca) && ahora - marca < PROMOCION_VENCE_MS;
}

/**
 * El texto que tiene hoy un id (`m3`, `u2`, `tm…`, `tu…`), o `null` si no existe. Lanza si no se puede leer: quien
 * llama falla cerrado.
 */
function textoActual(clave, id, env) {
  const i = String(id || '').toLowerCase();
  if (/^t[mu]/.test(i)) {
    const e = archivo.leer(clave, { compartido: archivo.esCompartido(i), env }).find((x) => x.id === i);
    return e ? e.texto : null;
  }
  const compartido = i.startsWith('u');
  const ruta = compartido ? rutas.rutaUsuario(env) : rutas.rutasDe(clave, env).memoria;
  if (!fs.existsSync(ruta)) return null;
  const e = recuerdos.entradas(recuerdos.leer(ruta, compartido ? 'u' : 'm')).find((x) => x.id === i);
  return e ? e.texto : null;
}

/** Una operación del bloque, solo con sus campos (`cortado` lo recalcula `aplicar`). */
function limpiarOp(op) {
  return {
    tipo: op.tipo, prefijo: op.prefijo,
    ...(op.id ? { id: String(op.id).toLowerCase() } : {}),
    ...(typeof op.texto === 'string' ? { texto: op.texto } : {}),
    ...(op.tema ? { tema: op.tema } : {})
  };
}

/**
 * Retiene lo que el alma quiso guardar en un hilo contaminado.
 *
 *   { operaciones, nota?: { texto, motivo }, origen: 'turno'|'cierre', hilo, motor, fuente: [..], nivel, procedencia }
 *
 * Devuelve `{ ok: true, id, retenidas, rechazadas, notaRetenida, expulsada }` (`id` es `null` si no quedó nada que
 * retener) o `{ ok: false, motivo }`. `rechazadas` tiene la forma de `aplicarOperaciones` (`{ op, motivo }`): lo que no
 * pasó el escaneo o apunta a un id que no existe. Nunca lanza.
 */
function retener(clave, { operaciones = [], nota = null, origen = 'turno', hilo = null, motor = null, fuente = [], nivel = 'externa', procedencia = {} } = {}, env = process.env, ahora = new Date()) {
  try {
    rutas.validarClave(clave);
    if (!ORIGENES.has(origen)) return { ok: false, motivo: 'origen inválido' };
    const retenidas = [];
    const rechazadas = [];
    for (const op of operaciones || []) {
      const ref = { tipo: op && op.tipo, prefijo: op && op.prefijo, ...(op && op.id ? { id: op.id } : {}) };
      if (!op || !TIPOS.has(op.tipo)) { rechazadas.push({ op: ref, motivo: 'operación desconocida' }); continue; }
      if (op.tipo === 'agregar' || op.tipo === 'reemplazar') {
        const e = escanear(op.texto);
        if (!e.ok) { rechazadas.push({ op: ref, motivo: e.motivo }); continue; }
      }
      const limpia = limpiarOp(op);
      if (limpia.id) {
        const antes = textoActual(clave, limpia.id, env);
        if (antes === null) { rechazadas.push({ op: ref, motivo: 'id inexistente' }); continue; }
        limpia.antes = antes;
      }
      retenidas.push(limpia);
    }
    let notaRetenida = null;
    let notaRechazada = null;
    if (nota && typeof nota.texto === 'string' && nota.texto.trim()) {
      const e = escanear(nota.texto);
      if (e.ok) notaRetenida = { texto: nota.texto.trim(), motivo: nota.motivo || 'pedido', creado: ahora.toISOString() };
      else notaRechazada = e.motivo;
    }
    if (!retenidas.length && !notaRetenida) return { ok: true, id: null, retenidas: [], rechazadas, notaRetenida: false, ...(notaRechazada ? { notaRechazada } : {}), expulsada: null };

    const id = `qa_${ahora.getTime().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const destino = ruta(clave, env);
    let expulsada = null;
    conLock(destino, () => {
      const tabla = leerTabla(destino);
      tabla.entradas.push({
        id, creada: ahora.toISOString(), origen, hilo: hilo || null, motor: motor || null,
        fuente: [...new Set((fuente || []).map(String))], nivel: nivel === 'interna' ? 'interna' : 'externa',
        procedencia: procedencia || {},
        operaciones: retenidas,
        ...(notaRetenida ? { nota: notaRetenida } : {})
      });
      if (tabla.entradas.length > TOPE) {
        const i = tabla.entradas.findIndex((e) => !promoviendoVigente(e, ahora.getTime()));
        if (i >= 0) expulsada = tabla.entradas.splice(i, 1)[0];
      }
      guardarTabla(destino, tabla);
    });
    if (expulsada) anotar(clave, { tipo: 'cuarentena:expulsada', cuarentena: expulsada.id, hilo: expulsada.hilo || null }, env);
    anotar(clave, {
      tipo: 'cuarentena:retenida', cuarentena: id, origen, hilo: hilo || null, fuente: [...new Set((fuente || []).map(String))],
      operaciones: retenidas.length, nota: Boolean(notaRetenida), ...(rechazadas.length ? { rechazos: rechazadas.length } : {})
    }, env);
    return { ok: true, id, retenidas, rechazadas, notaRetenida: Boolean(notaRetenida), ...(notaRechazada ? { notaRechazada } : {}), expulsada };
  } catch (err) {
    return { ok: false, motivo: err && err.message ? err.message : String(err) };
  }
}

/** El estado de la nota retenida al momento de mirarla: `vigente`, `vencida` o `pisada` (hay una limpia más nueva). */
function estadoNota(clave, nota, env, ahora) {
  const creada = Date.parse(nota.creado || '');
  if (!Number.isFinite(creada) || ahora - creada > traspaso.VIGENCIA_MS) return 'vencida';
  const guardada = traspaso.leer(clave, env);
  if (guardada && Date.parse(guardada.creado || '') > creada) return 'pisada';
  return 'vigente';
}

/**
 * Las entradas del alma, más nuevas primero, con lo que hay que ver para decidir: en cada operación con id, `ahora` (el
 * texto de hoy, `null` si ya no está) y `cambio`; en la nota, `estado`. Un archivo ilegible es una lista vacía con
 * motivo.
 */
function listar(clave, env = process.env, ahora = Date.now()) {
  try {
    rutas.validarClave(clave);
    const { entradas } = leerTabla(ruta(clave, env));
    return {
      ok: true,
      entradas: entradas.slice().reverse().map((e) => ({
        ...e,
        operaciones: (e.operaciones || []).map((op) => {
          if (!op.id) return op;
          let actual = null;
          try { actual = textoActual(clave, op.id, env); } catch { actual = null; }
          return { ...op, ahora: actual, cambio: actual !== op.antes };
        }),
        ...(e.nota ? { nota: { ...e.nota, estado: estadoNota(clave, e.nota, env, ahora) } } : {}),
        promoviendo: promoviendoVigente(e, ahora) ? e.promoviendo : undefined
      }))
    };
  } catch (err) {
    return { ok: false, entradas: [], motivo: err.message };
  }
}

function anotar(clave, entrada, env) {
  try {
    diario.anotar(clave, { superficie: 'cuarentena', ...entrada }, env);
  } catch (err) {
    process.stderr.write(`[almas] No se pudo anotar la cuarentena de ${clave}: ${err.message}\n`);
  }
}

/** Quita la entrada `id` de la tabla. Lanza si no se puede escribir. */
function quitar(destino, id) {
  conLock(destino, () => {
    const tabla = leerTabla(destino);
    const i = tabla.entradas.findIndex((e) => e.id === id);
    if (i < 0) return;
    tabla.entradas.splice(i, 1);
    guardarTabla(destino, tabla);
  });
}

/**
 * Aprueba la entrada `id`: aplica las operaciones que todavía valen y guarda la nota si corresponde. Devuelve
 * `{ ok: true, aplicadas, rechazadas, nota }` (`nota`: `guardada`, `vencida`, `pisada`, `rechazada` o `null`) o
 * `{ ok: false, motivo }`.
 *
 * Bajo el lock se marca `promoviendo` (una segunda aprobación de la misma entrada se rechaza mientras dure), se aplica y,
 * otra vez bajo el lock, se quita. Si el proceso se cae en el medio, reintentar no duplica: un `agregar` repetido es
 * `duplicado` y lo que ya se aplicó no coincide con su `antes`.
 *
 * `aplicar` es `charla.aplicarOperaciones` (lo pasa quien llama: `charla.js` carga este módulo y no puede haber ciclo).
 */
function promover(clave, id, { aplicar: aplicarOperaciones, env = process.env, ahora = () => Date.now(), superficie = 'panel' } = {}) {
  if (!ID_VALIDO.test(String(id || ''))) return { ok: false, motivo: 'id inválido' };
  if (typeof aplicarOperaciones !== 'function') return { ok: false, motivo: 'sin aplicar' };
  let destino;
  let entrada = null;
  let motivo = null;
  try {
    rutas.validarClave(clave);
    destino = ruta(clave, env);
    conLock(destino, () => {
      const tabla = leerTabla(destino);
      const e = tabla.entradas.find((x) => x.id === id);
      if (!e) { motivo = 'no está en cuarentena'; return; }
      if (promoviendoVigente(e, ahora())) { motivo = 'ya se está aprobando'; return; }
      e.promoviendo = new Date(ahora()).toISOString();
      guardarTabla(destino, tabla);
      entrada = e;
    });
  } catch (err) {
    return { ok: false, motivo: err.message };
  }
  if (!entrada) return { ok: false, motivo };

  // Lo que todavía vale: pasa el escaneo de hoy y su id dice lo mismo que cuando se retuvo. Una operación sobre un id que
  // otra de la misma entrada ya cambió tampoco coincide (se aplican juntas: su `antes` es el texto de antes de la otra).
  const aplicar = [];
  const rechazadas = [];
  const tocados = new Set();
  for (const op of entrada.operaciones || []) {
    const ref = { tipo: op.tipo, prefijo: op.prefijo, ...(op.id ? { id: op.id } : {}) };
    if (op.texto !== undefined) {
      const e = escanear(op.texto);
      if (!e.ok) { rechazadas.push({ op: ref, motivo: e.motivo }); continue; }
    }
    if (op.id) {
      let actual;
      try { actual = textoActual(clave, op.id, env); } catch (err) { rechazadas.push({ op: ref, motivo: err.message }); continue; }
      if (actual !== op.antes || tocados.has(op.id)) { rechazadas.push({ op: ref, motivo: actual === null ? 'id inexistente' : MOTIVO_CAMBIO }); continue; }
      tocados.add(op.id);
    }
    aplicar.push({ tipo: op.tipo, prefijo: op.prefijo, ...(op.id ? { id: op.id } : {}), ...(op.texto !== undefined ? { texto: op.texto } : {}), ...(op.tema ? { tema: op.tema } : {}) });
  }
  const r = aplicar.length ? aplicarOperaciones(clave, aplicar, env) : { aplicadas: [], rechazadas: [] };
  rechazadas.push(...r.rechazadas);

  let nota = null;
  if (entrada.nota) {
    const estado = estadoNota(clave, entrada.nota, env, ahora());
    if (estado !== 'vigente') nota = estado;
    else if (!escanear(entrada.nota.texto).ok) nota = 'rechazada';
    else {
      try {
        traspaso.guardar(clave, { hilo: entrada.hilo, motivo: entrada.nota.motivo, creado: entrada.nota.creado, texto: entrada.nota.texto, deCuarentena: entrada.id }, env);
        nota = 'guardada';
      } catch (err) {
        nota = 'rechazada';
        process.stderr.write(`[almas] No se pudo guardar la nota de la cuarentena de ${clave}: ${err.message}\n`);
      }
    }
  }

  const quien = { hilo: entrada.hilo || null, cuarentena: entrada.id };
  for (const a of r.aplicadas) {
    anotar(clave, { tipo: `memoria:${a.tipo}`, id: a.id, resumen: a.texto, ...(a.superadoSinArchivar ? { superado_sin_archivar: true } : {}), ...quien }, env);
  }
  for (const x of rechazadas) {
    const op = x && x.op ? x.op : {};
    anotar(clave, { tipo: 'rechazo', motivo: x.motivo, ...(op.tipo ? { op: String(op.tipo) } : {}), ...(op.id ? { id: String(op.id) } : {}), origen: 'cuarentena' }, env);
  }
  anotar(clave, { tipo: 'cuarentena:promovida', cuarentena: entrada.id, por: superficie, operaciones: r.aplicadas.length, ...(rechazadas.length ? { rechazos: rechazadas.length } : {}), ...(nota ? { nota } : {}) }, env);
  try { quitar(destino, entrada.id); } catch (err) {
    // Ya está aplicada; la marca frena una segunda aprobación un rato, y después los `antes` ya no coinciden.
    return { ok: true, aplicadas: r.aplicadas, rechazadas, nota, aviso: `quedó aplicada pero no se pudo quitar de la cuarentena: ${err.message}` };
  }
  return { ok: true, aplicadas: r.aplicadas, rechazadas, nota };
}

/**
 * Quita la entrada sin guardar nada. `{ ok: true, entrada }` o `{ ok: false, motivo }`. Validar y quitar van en el MISMO
 * lock: una aprobación que marca la entrada entre el chequeo y el borrado terminaría aplicada y «descartada».
 */
function descartar(clave, id, { env = process.env, ahora = () => Date.now(), superficie = 'panel' } = {}) {
  if (!ID_VALIDO.test(String(id || ''))) return { ok: false, motivo: 'id inválido' };
  let quitada = null;
  let motivo = null;
  try {
    rutas.validarClave(clave);
    const destino = ruta(clave, env);
    conLock(destino, () => {
      const tabla = leerTabla(destino);
      const i = tabla.entradas.findIndex((e) => e.id === id);
      const e = tabla.entradas[i];
      if (!e) { motivo = 'no está en cuarentena'; return; }
      if (promoviendoVigente(e, ahora())) { motivo = 'se está aprobando'; return; }
      quitada = tabla.entradas.splice(i, 1)[0];
      guardarTabla(destino, tabla);
    });
  } catch (err) {
    return { ok: false, motivo: err.message };
  }
  if (!quitada) return { ok: false, motivo };
  anotar(clave, { tipo: 'cuarentena:descartada', cuarentena: quitada.id, por: superficie, hilo: quitada.hilo || null }, env);
  return { ok: true, entrada: quitada };
}

/** Cuántas entradas esperan entre todas las almas, sin leer sus memorias. Una ilegible cuenta cero. Nunca lanza. */
function contarTodas(env = process.env) {
  let claves = [];
  try { claves = rutas.listarClaves(env); } catch { return 0; }
  return claves.reduce((n, clave) => {
    try { return n + leerTabla(ruta(clave, env)).entradas.length; } catch { return n; }
  }, 0);
}

/** FEAT-263 — Las entradas de cada alma: `[{ nombre, cantidad }]`. Un alma ilegible cuenta cero. */
function contarPorAlma(env = process.env) {
  let claves = [];
  try { claves = rutas.listarClaves(env); } catch { return []; }
  return claves.map((clave) => {
    try { return { nombre: clave, cantidad: leerTabla(ruta(clave, env)).entradas.length }; } catch { return { nombre: clave, cantidad: 0 }; }
  });
}

module.exports = {
  contarTodas, contarPorAlma, TOPE, ID_VALIDO, PROMOCION_VENCE_MS, MOTIVO_CAMBIO, ruta, retener, listar, promover, descartar, textoActual };
