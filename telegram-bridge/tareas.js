/**
 * FEAT-053 — Registro de tareas del bridge.
 *
 * Cada charla o trabajo que pasa por la cola deja una entrada con su
 * estado, sus tiempos y (para las charlas) el pedido y el resultado. La
 * cola vive en memoria y no sobrevive a un reinicio; este registro es lo que
 * la API v2 usa para mostrar historia y estados.
 *
 * Un solo escritor: el daemon (es el único que encola). Por eso alcanza con
 * una copia en memoria y una escritura atómica síncrona en cada cambio. No se
 * agrupan escrituras: un `taskkill` no dispara `exit`, y lo último que pasó
 * sería justo lo que se pierde.
 *
 * Sensibilidad: `redactSecrets` solo quita tokens de Telegram. Este archivo es
 * tan sensible como las conversaciones que ya guarda agy: vive en el
 * directorio de datos del usuario y nunca sale de la máquina.
 *
 * Importarlo no toca el disco: la ruta se resuelve en el primer uso, junto a
 * `state.json` (así los tests, que apuntan el estado a un temporal, quedan
 * aislados sin más).
 *
 * `version` solo sirve para detectar un archivo de una versión MAYOR, que se lee
 * sin escribir.
 *
 * BE-192 — El tablero (tarjetas en Por hacer, notas, propuestas, metas, archivar)
 * se retiró en 4.0.0. Las tarjetas que haya pasan a `tablero-retirado.json`
 * (`retirarTablero`); hasta que eso salga bien siguen acá, y ninguna lectura las
 * ve. Los campos del tablero de las tareas viejas quedan como están.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getStateFilePath } from './state.js';
import { redactSecrets } from './policy.js';

const require = createRequire(import.meta.url);
const { leerJson, guardarJson } = require('../mcp-server/lib/almacen.js');
const { archivar } = require('../mcp-server/lib/historia.js');

export const TOPE_TAREAS = 200;
export const TOPE_TEXTO = 16 * 1024;
export const TOPE_EXTRACTO_TRABAJO = 80;
export const TOPE_ACTIVIDAD = 40;
export const TOPE_TEXTO_ACTIVIDAD = 120;
export const ESTADOS = Object.freeze(['en_cola', 'en_curso', 'ok', 'error', 'cancelada', 'interrumpida']);
export const ESTADOS_ABIERTOS = Object.freeze(['en_cola', 'en_curso']);
// FEAT-057 — Una tarjeta del tablero, retirado en 4.0.0 (BE-192): ver `retirarTablero`.
const POR_HACER = 'por_hacer';
export const ARCHIVO_TABLERO_RETIRADO = 'tablero-retirado.json';
export const VERSION = 2;

// FEAT-076 — `motor`, `modelo` y `esfuerzo` del turno, para la Actividad reciente.
// FEAT-228 — `hilo`: el turno abrió un hilo (por qué, y la nota de traspaso que entró o por qué no hubo).
const CAMPOS_ACTUALIZABLES = new Set(['estado', 'iniciada', 'terminada', 'resultado', 'error', 'memoria', 'proyecto', 'motor', 'modelo', 'esfuerzo', 'imagenes', 'hilo']);

// FEAT-210 — Las imágenes de un turno: solo campos públicos (lo privado vive en el índice del alma), hasta 4.
export const TOPE_IMAGENES_TURNO = 4;
export const ESTADOS_IMAGEN = Object.freeze(['generando', 'lista', 'error', 'borrada']);
const CAMPOS_IMAGEN = Object.freeze(['n', 'estado', 'pedido', 'prompt', 'negativo', 'desdeFoto', 'fotoIgnorada', 'intento', 'ancho', 'alto', 'tipo', 'proveedor', 'modelo', 'semilla', 'codigo', 'mensaje', 'creada', 'terminada', 'caso', 'casoPedido', 'zona', 'instruccion', 'loras', 'perfil', 'sinChequeoZona', 'cambio', 'fuerza',
  // FEAT-215 — Su número, de dónde salió y si es de la que se parte.
  'num', 'origen', 'deNum', 'baseNum', 'elegida',
  // FEAT-218 — Si el modelo lo eligió el refinador.
  'modeloAuto',
  // FEAT-221 — Y el flujo: cuál, si lo eligió, por qué no y si quedó sin la segunda pasada del plugin.
  'flujoNombre', 'flujoAuto', 'flujoMotivo', 'sinHires']);
const TOPES_IMAGEN = Object.freeze({ pedido: 900, prompt: 2000, negativo: 500, mensaje: 200, tipo: 32, proveedor: 32, modelo: 200, codigo: 40, zona: 120, instruccion: 2000, perfil: 40, flujoNombre: 80, flujoMotivo: 120 });
// FEAT-212 — Los casos de una imagen y sus LoRAs.
const CASOS_IMAGEN = Object.freeze(['nueva', 'variacion', 'retoque', 'edicion']);
// FEAT-213 — Cuánto cambia una variación.
const CAMBIOS_IMAGEN = Object.freeze(['leve', 'medio', 'fuerte']);
export const TOPE_LORAS_IMAGEN = 4;
const lorasDe = (v) => (Array.isArray(v) ? v : [])
  .filter((l) => l && typeof l === 'object' && typeof l.clave === 'string' && l.clave && Number.isFinite(l.fuerza) && l.fuerza >= 0 && l.fuerza <= 2)
  .slice(0, TOPE_LORAS_IMAGEN).map((l) => ({ clave: l.clave.slice(0, 30), fuerza: l.fuerza }));

/** Una entrada de `imagenes`, con sus campos públicos y sus topes. `null` si no es una imagen. */
export function normalizarImagen(e) {
  if (!e || typeof e !== 'object' || !Number.isInteger(e.n) || e.n < 1 || !ESTADOS_IMAGEN.includes(e.estado)) return null;
  const salida = {};
  for (const k of CAMPOS_IMAGEN) {
    const v = e[k];
    if (v === undefined) continue;
    if (TOPES_IMAGEN[k]) salida[k] = typeof v === 'string' ? v.slice(0, TOPES_IMAGEN[k]) : null;
    else if (['desdeFoto', 'fotoIgnorada', 'sinChequeoZona', 'elegida', 'modeloAuto', 'flujoAuto', 'sinHires'].includes(k)) salida[k] = Boolean(v);
    else if (k === 'caso' || k === 'casoPedido') { if (CASOS_IMAGEN.includes(v)) salida[k] = v; } else if (k === 'loras') { const l = lorasDe(v); if (l.length) salida.loras = l; }
    else if (k === 'cambio') { if (CAMBIOS_IMAGEN.includes(v)) salida.cambio = v; } else if (k === 'fuerza') { if (Number.isFinite(v) && v >= 0 && v <= 1) salida.fuerza = v; }
    else if (k === 'origen') { if (['alma', 'version', 'variante'].includes(v)) salida.origen = v; } else if (['num', 'deNum', 'baseNum'].includes(k)) { if (Number.isInteger(v) && v > 0) salida[k] = v; }
    else if (['n', 'intento', 'ancho', 'alto'].includes(k)) salida[k] = Number.isInteger(v) && v > 0 ? v : null;
    else if (k === 'semilla') salida[k] = Number.isInteger(v) ? v : null;
    else salida[k] = v;
  }
  return salida;
}
/** ¿Tiene una imagen en la cola o en curso? (no se expulsa por `TOPE_TAREAS` hasta que cierre). */
export const conImagenAbierta = (t) => Array.isArray(t.imagenes) && t.imagenes.some((i) => i && i.estado === 'generando');
export const RECORTE = '\n\n… [recortado]';

let cache = null;
let rutaCache = null;
const suscriptores = new Set();

const cerrada = (t) => !ESTADOS_ABIERTOS.includes(t.estado) && t.estado !== POR_HACER;
const nuevoId = (prefijo) => `${prefijo}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;

export function rutaTareas() {
  return path.join(path.dirname(getStateFilePath()), 'tareas.json');
}

function recortar(texto, tope) {
  const limpio = redactSecrets(texto ?? '');
  return limpio.length > tope ? limpio.slice(0, tope) + RECORTE : limpio;
}

export function claveSujeto(sujeto) {
  if (!sujeto) return null;
  if (sujeto.tipo === 'alma') return `alma:${sujeto.clave}`;
  if (sujeto.tipo === 'agente') return `agente:${sujeto.nombre}`;
  if (sujeto.tipo === 'trabajo') return 'trabajo';
  return null;
}

/** Completa lo que falta, campo por campo. Nunca pisa un valor que ya está. */
function migrar(t) {
  t.actualizada ??= t.terminada || t.iniciada || t.creada || null;
  return t;
}

/** Las tareas que se ven: nunca una tarjeta del tablero que todavía no se pudo mudar. */
const visibles = () => cargar().tareas.filter((t) => t.estado !== POR_HACER);

function cargar() {
  const ruta = rutaTareas();
  if (cache && rutaCache === ruta) return cache;
  const { datos, ilegible } = leerJson(ruta);
  const tareas = datos && Array.isArray(datos.tareas)
    ? datos.tareas.filter((t) => t && typeof t.id === 'string').map(migrar)
    : [];
  const version = Number(datos?.version) || 1;
  const soloLectura = version > VERSION;
  if (soloLectura) {
    console.error(`[tareas] ${ruta} es de la versión ${version} y este daemon conoce hasta la ${VERSION}: se lee sin escribir.`);
  }
  cache = { tareas, ilegible, soloLectura };
  rutaCache = ruta;
  return cache;
}

function guardar() {
  const estado = cargar();
  // Un archivo de una versión futura no se pisa: los cambios quedan en memoria.
  if (estado.soloLectura) return;
  const cerradas = estado.tareas.filter(cerrada).length;
  if (cerradas > TOPE_TAREAS) {
    // Se descartan las cerradas más viejas. Nunca una abierta (su cierre
    // llegaría a un id que ya no existe) ni una tarjeta sin mudar.
    let sobran = cerradas - TOPE_TAREAS;
    const expulsadas = [];
    estado.tareas = estado.tareas.filter((t) => {
      // FEAT-210 — Una tarea con una imagen abierta espera a que cierre: si no, su estado se perdería.
      if (sobran > 0 && cerrada(t) && !conImagenAbierta(t)) { sobran--; expulsadas.push(t); return false; }
      return true;
    });
    // BE-028 — Antes de que desaparezcan. La tarea va entera: el `resultado`
    // completo es justamente lo que se perdía. Si el archivo falla, se avisa
    // adentro y el guardado sigue: el registro no se cae por la historia.
    archivar(path.dirname(rutaCache), expulsadas, (t) => t.terminada || t.actualizada || t.creada);
  }
  try {
    guardarJson(rutaCache, { version: VERSION, tareas: estado.tareas }, { ilegible: estado.ilegible });
    estado.ilegible = false;
  } catch (err) {
    // El registro es una vista: si el disco falla, la cola sigue igual.
    console.error(`[tareas] No se pudo guardar ${rutaCache}: ${redactSecrets(err.message)}`);
  }
}

function avisar(tarea, info = {}) {
  for (const fn of suscriptores) {
    try {
      fn(tarea, info);
    } catch (err) {
      console.error(`[tareas] Un suscriptor falló: ${err.message}`);
    }
  }
}

export function suscribir(fn) {
  suscriptores.add(fn);
  return () => suscriptores.delete(fn);
}

/** FEAT-244 — El aviso de un turno que arrancó el reloj: `{ id, texto, cuando }`, recortado; si no, `null`. */
export function avisoDe(a) {
  if (!a || typeof a !== 'object' || !/^a[1-9]\d{0,5}$/.test(String(a.id || ''))) return null;
  const cuando = Date.parse(a.cuando || '');
  return { id: String(a.id), texto: String(a.texto || '').slice(0, 300), cuando: Number.isFinite(cuando) ? new Date(cuando).toISOString() : null };
}

export function crear({ carril, origen, sujeto, pedido, motivo = 'mensaje', proyecto = null, aviso = null }) {
  const estado = cargar();
  const ahora = new Date().toISOString();
  const tarea = {
    id: nuevoId('t'),
    carril,
    origen,
    sujeto,
    pedido: recortar(pedido, carril === 'principal' ? TOPE_EXTRACTO_TRABAJO : TOPE_TEXTO),
    motivo,
    proyecto: proyecto ? String(proyecto) : null,
    estado: 'en_cola',
    creada: ahora,
    actualizada: ahora,
    iniciada: null,
    terminada: null,
    resultado: null,
    error: null,
    memoria: null,
    actividad: [],
    // FEAT-244 (R1 F3) — Se guarda al crear: no cambia después (no pasa por CAMPOS_ACTUALIZABLES).
    ...(avisoDe(aviso) ? { aviso: avisoDe(aviso) } : {})
  };
  estado.tareas.push(tarea);
  guardar();
  // FEAT-201 F0 S3 — El alta, dicha: el productor v2 publica turno.inicio solo con esto.
  avisar(tarea, { alta: true });
  return tarea;
}

/** FEAT-228 — Los motivos y las razones sin nota que se guardan; lo demás se descarta. */
export const MOTIVOS_HILO = Object.freeze(['pedido', 'ventana', 'tope', 'motor', 'primero']);
export const SIN_NOTA = Object.freeze(['apagado', 'contaminado', 'corto', 'nada', 'fallo', 'respaldo']);
const TOPE_NOTA_HILO = 1500;

/** `{ nuevo: true, motivo, nota? | sinNota? }`, o `null` si no abrió un hilo o no valida. */
export function normalizarHilo(h) {
  if (!h || typeof h !== 'object' || h.nuevo !== true || !MOTIVOS_HILO.includes(h.motivo)) return null;
  const nota = typeof h.nota === 'string' && h.nota.trim() ? h.nota.trim().slice(0, TOPE_NOTA_HILO) : null;
  return { nuevo: true, motivo: h.motivo, ...(nota ? { nota } : SIN_NOTA.includes(h.sinNota) ? { sinNota: h.sinNota } : {}) };
}

export function actualizar(id, cambios = {}) {
  const tarea = obtener(id);
  if (!tarea) return null;
  const estadoPrevio = tarea.estado;
  let cambioImagen = false;
  for (const [campo, valor] of Object.entries(cambios)) {
    if (!CAMPOS_ACTUALIZABLES.has(campo)) continue;
    if (campo === 'estado' && !ESTADOS.includes(valor)) continue;
    if (campo === 'imagenes') {
      // FEAT-210 — Normalizada, por `n`, hasta el tope.
      const lista = (Array.isArray(valor) ? valor : []).map(normalizarImagen).filter(Boolean).slice(0, TOPE_IMAGENES_TURNO);
      const nueva = lista.length ? lista : undefined;
      if (JSON.stringify(nueva) !== JSON.stringify(tarea.imagenes)) cambioImagen = true;
      if (nueva) tarea.imagenes = nueva; else delete tarea.imagenes;
      continue;
    }
    if (campo === 'hilo') {
      const h = normalizarHilo(valor);
      if (h) tarea.hilo = h; else delete tarea.hilo;
      continue;
    }
    if (campo === 'resultado') {
      tarea.resultado = valor ? recortar(valor, TOPE_TEXTO) : null;
    } else if (campo === 'error') {
      tarea.error = valor ? recortar(valor, TOPE_TEXTO) : null;
    } else {
      tarea[campo] = valor;
    }
  }
  // Un cierre sin fecha la recibe acá: los llamadores no tienen que acordarse.
  if (!ESTADOS_ABIERTOS.includes(tarea.estado) && !tarea.terminada) tarea.terminada = new Date().toISOString();
  if (tarea.estado === 'en_curso' && !tarea.iniciada) tarea.iniciada = new Date().toISOString();
  tarea.actualizada = new Date().toISOString();
  guardar();
  // FEAT-201 F0 S3 — Si cambió el estado: el productor v2 no publica por un actualizar sin cambio.
  avisar(tarea, { estadoPrevio, cambioEstado: tarea.estado !== estadoPrevio, ...(cambioImagen ? { cambioImagen: true } : {}) });
  return tarea;
}

/**
 * FEAT-210 — El barrido de imágenes al arrancar: recorre TODAS las tareas (la imagen se hace después de cerrar el
 * turno), y cada entrada en `generando` pasa a `error` con `interrumpida`. Cada tarea tocada pasa por `avisar`.
 * `mensaje` es el texto fijo de ese código. Devuelve cuántas entradas tocó.
 */
export function barrerImagenesAlArrancar(mensaje = 'Se interrumpió (el daemon se reinició).') {
  const ahora = new Date().toISOString();
  let n = 0;
  // Por `actualizar`, como `transicionImagen`: normaliza, guarda y avisa con `cambioImagen`.
  const abiertas = cargar().tareas.filter(conImagenAbierta).map((t) => ({ id: t.id, imagenes: t.imagenes }));
  for (const { id, imagenes } of abiertas) {
    actualizar(id, { imagenes: imagenes.map((i) => (i.estado === 'generando' ? (n++, { ...i, estado: 'error', codigo: 'interrumpida', mensaje, terminada: ahora }) : i)) });
  }
  return n;
}

/**
 * FEAT-054 — Una herramienta que el agente acaba de abrir. Se guarda en
 * memoria y se avisa, pero NO se escribe a disco: un turno emite decenas de
 * estas y cada escritura reescribe el archivo entero. Queda persistida en la
 * próxima escritura (a más tardar, al cerrar la tarea).
 */
export function agregarActividad(id, texto) {
  const tarea = cargar().tareas.find((t) => t.id === id);
  if (!tarea || !ESTADOS_ABIERTOS.includes(tarea.estado)) return null;
  const limpio = redactSecrets(String(texto ?? '')).replace(/\s+/g, ' ').trim();
  if (!limpio) return null;
  const recortado = limpio.length > TOPE_TEXTO_ACTIVIDAD ? `${limpio.slice(0, TOPE_TEXTO_ACTIVIDAD - 1)}…` : limpio;
  if (!Array.isArray(tarea.actividad)) tarea.actividad = [];
  tarea.actividad.push({ t: new Date().toISOString(), texto: recortado });
  if (tarea.actividad.length > TOPE_ACTIVIDAD) tarea.actividad.splice(0, tarea.actividad.length - TOPE_ACTIVIDAD);
  avisar(tarea, { actividad: true });
  return tarea;
}

export function obtener(id) {
  return visibles().find((t) => t.id === id) || null;
}

/** De la más vieja a la más nueva. `sujeto` es la clave (`alma:alya`) o nada. */
export function listar({ sujeto = null } = {}) {
  const tareas = visibles();
  return sujeto ? tareas.filter((t) => claveSujeto(t.sujeto) === sujeto) : tareas;
}

/**
 * BE-192 — Las tarjetas del tablero pasan enteras a `tablero-retirado.json`, junto a `tareas.json`. Va al arrancar,
 * antes que `recuperarAlArrancar`. Solo salen del registro después de releer ese archivo y ver que están todas; si algo
 * falla siguen donde estaban y se reintenta en el próximo arranque. Si el archivo ya existe, se suman sin repetir.
 * `{ ok, mudadas, motivo? }`.
 */
export function retirarTablero() {
  const estado = cargar();
  const tarjetas = estado.tareas.filter((t) => t.estado === POR_HACER);
  if (!tarjetas.length || estado.soloLectura) return { ok: true, mudadas: 0 };
  const ruta = path.join(path.dirname(rutaCache), ARCHIVO_TABLERO_RETIRADO);
  const guardadas = () => {
    const { datos, ilegible } = leerJson(ruta);
    if (ilegible || (datos && !Array.isArray(datos.tarjetas))) return null;
    return datos ? datos.tarjetas : [];
  };
  try {
    const previas = guardadas();
    if (!previas) return { ok: false, mudadas: 0, motivo: `${ARCHIVO_TABLERO_RETIRADO} no se entiende` };
    const ya = new Set(previas.map((t) => t.id));
    const nuevas = tarjetas.filter((t) => !ya.has(t.id));
    // Directo, no por `guardar()`, que se traga el error del disco.
    if (nuevas.length) guardarJson(ruta, { retirado: '4.0.0', tarjetas: [...previas, ...nuevas] });
    const ids = new Set((guardadas() || []).map((t) => t.id));
    if (!tarjetas.every((t) => ids.has(t.id))) return { ok: false, mudadas: 0, motivo: 'no quedaron todas en el archivo' };
  } catch (err) {
    return { ok: false, mudadas: 0, motivo: redactSecrets(err.message) };
  }
  estado.tareas = estado.tareas.filter((t) => t.estado !== POR_HACER);
  guardar();
  return { ok: true, mudadas: tarjetas.length };
}

/**
 * La cola no sobrevive a un reinicio: lo que quedó abierto no va a terminar.
 * Se llama una vez al arrancar el daemon.
 */
export function recuperarAlArrancar() {
  const estado = cargar();
  const ahora = new Date().toISOString();
  let n = 0;
  for (const t of estado.tareas) {
    if (!ESTADOS_ABIERTOS.includes(t.estado)) continue;
    t.estado = 'interrumpida';
    t.terminada = ahora;
    t.error = t.error || 'El daemon se reinició antes de que terminara.';
    t.actualizada = ahora;
    n++;
  }
  if (n > 0) guardar();
  return n;
}

/** Solo para los tests: olvida la copia en memoria y los suscriptores. */
export function reiniciarParaTests() {
  cache = null;
  rutaCache = null;
  suscriptores.clear();
}
