/**
 * FEAT-053 — Registro de tareas del bridge.
 *
 * Cada charla, cast o trabajo que pasa por la cola deja una entrada con su
 * estado, sus tiempos y (para charlas y casts) el pedido y el resultado. La
 * cola vive en memoria y no sobrevive a un reinicio; este registro es lo que
 * la consola web usa para mostrar historia, estados y, más adelante, el
 * tablero.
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
 * FEAT-057 — Formato 2: tarjetas en Por hacer, notas, eventos y `madre`. La
 * migración completa cada tarea campo por campo en cada carga y nunca pisa lo
 * que ya está: un daemon anterior que reescriba el archivo como versión 1
 * conserva los campos nuevos, y al volver no se pierde nada. `version` solo
 * sirve para detectar un archivo de una versión MAYOR, que se lee sin escribir.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getStateFilePath } from './state.js';
import { redactSecrets } from './policy.js';
import { markdownToTelegramHtml } from './formatter.js';

const require = createRequire(import.meta.url);
const { leerJson, guardarJson } = require('../mcp-server/agents/almacen.js');
const { archivar } = require('../mcp-server/lib/historia.js');

export const TOPE_TAREAS = 200;
export const TOPE_TEXTO = 16 * 1024;
export const TOPE_EXTRACTO_TRABAJO = 80;
export const TOPE_ACTIVIDAD = 40;
export const TOPE_TEXTO_ACTIVIDAD = 120;
export const TOPE_PEDIDO_RESUMEN = 200;
export const ESTADOS = Object.freeze(['en_cola', 'en_curso', 'ok', 'error', 'cancelada', 'interrumpida']);
export const ESTADOS_ABIERTOS = Object.freeze(['en_cola', 'en_curso']);
// FEAT-057 — Una tarjeta que espera a que el usuario la lance. No es abierta:
// `recuperarAlArrancar` no la toca y `actualizar` no la mueve.
export const POR_HACER = 'por_hacer';
export const VERSION = 2;
export const TOPE_POR_HACER = 100;
export const TOPE_TITULO = 120;
export const TOPE_NOTA = 1000;
export const TOPE_NOTAS = 30;
export const TOPE_EVENTOS = 30;
export const TOPE_BUSQUEDA = 200;
export const ESTADOS_DEVOLVIBLES = Object.freeze(['error', 'cancelada', 'interrumpida']);

// FEAT-076 — `motor`, `modelo` y `esfuerzo` del turno, para la Actividad reciente.
const CAMPOS_ACTUALIZABLES = new Set(['estado', 'iniciada', 'terminada', 'resultado', 'error', 'memoria', 'proyecto', 'motor', 'modelo', 'esfuerzo', 'imagenes']);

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
const TOPES_IMAGEN = Object.freeze({ pedido: 600, prompt: 2000, negativo: 500, mensaje: 200, tipo: 32, proveedor: 32, modelo: 200, codigo: 40, zona: 120, instruccion: 2000, perfil: 40, flujoNombre: 80, flujoMotivo: 120 });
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
const reservasLote = new Set();

const cerrada = (t) => !ESTADOS_ABIERTOS.includes(t.estado) && t.estado !== POR_HACER;
const nuevoId = (prefijo) => `${prefijo}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const fallo = (codigo, error) => ({ ok: false, codigo, error });

export function rutaTareas() {
  return path.join(path.dirname(getStateFilePath()), 'tareas.json');
}

function recortar(texto, tope) {
  const limpio = redactSecrets(texto ?? '');
  return limpio.length > tope ? limpio.slice(0, tope) + RECORTE : limpio;
}

/**
 * El conversor de Telegram no conoce títulos ni listas. Para la web se pasan a
 * negrita y viñetas antes de convertir, sin tocar los bloques de código.
 */
export function prepararMarkdown(texto) {
  return String(texto ?? '').split(/(```[\s\S]*?(?:```|$))/).map((tramo, i) => (i % 2
    ? tramo
    : tramo
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, '**$1**')
      .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• '))).join('');
}

export function claveSujeto(sujeto) {
  if (!sujeto) return null;
  if (sujeto.tipo === 'alma') return `alma:${sujeto.clave}`;
  if (sujeto.tipo === 'agente') return `agente:${sujeto.nombre}`;
  if (sujeto.tipo === 'trabajo') return 'trabajo';
  return null;
}

/** Lo que se puede reconstruir de una tarea anterior a los eventos. */
function eventosReconstruidos(t) {
  const eventos = [];
  if (t.creada) eventos.push({ t: t.creada, tipo: 'creada' });
  if (t.iniciada) eventos.push({ t: t.iniciada, tipo: 'en_curso' });
  if (t.terminada && cerrada(t)) eventos.push({ t: t.terminada, tipo: t.estado });
  return eventos;
}

/** Completa lo que falta, campo por campo. Nunca pisa un valor que ya está. */
function migrar(t) {
  t.titulo ??= null;
  t.creadaPor ??= 'cola';
  t.madre ??= null;
  // FEAT-066 — La programación que la disparó. Las anteriores no lo guardaban.
  t.programado ??= null;
  // FEAT-058 — Una tarjeta que propuso un alma y el usuario todavía no aceptó.
  t.propuesta ??= false;
  t.loteId ??= null;
  // FEAT-161 — Archivos y prueba que sugirió el orquestador para el lote; las anteriores no traen.
  t.sugerenciaLote ??= null;
  // FEAT-128 — La meta a la que suma la tarjeta (id de metas.json); las anteriores no tenían.
  t.metaId ??= null;
  t.notas ??= [];
  t.eventos ??= eventosReconstruidos(t);
  t.actualizada ??= t.terminada || t.iniciada || t.creada || null;
  return t;
}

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
  const huerfanas = desvincularHuerfanas(tareas);
  const posiciones = ordenarPorHacer(tareas);
  if ((huerfanas || posiciones) && !soloLectura) guardar();
  return cache;
}

/** FEAT-138 — El orden de Por hacer: `posicion` ascendente; a igual posición, la más reciente primero. */
export const porPosicion = (a, b) => (a.posicion ?? 0) - (b.posicion ?? 0)
  || String(b.actualizada || b.creada || '').localeCompare(String(a.actualizada || a.creada || ''));

/**
 * FEAT-138 — `posicion` (entero) existe solo en las tarjetas de Por hacer. Las
 * que no la tienen (las de antes, una nueva, una devuelta, una propuesta) van
 * arriba de todo, la más reciente primero: el mismo orden que el tablero usaba
 * antes. No renumera a las demás (solo `moverTarjeta` lo hace), así una
 * tarjeta nueva no manda un evento por cada vecina. Devuelve si cambió algo.
 */
function ordenarPorHacer(tareas) {
  let cambio = false;
  const ordenadas = [];
  const sinPosicion = [];
  for (const t of tareas) {
    if (t.estado !== POR_HACER) {
      if ('posicion' in t) { delete t.posicion; cambio = true; }
    } else if (Number.isInteger(t.posicion)) ordenadas.push(t);
    else sinPosicion.push(t);
  }
  if (!sinPosicion.length) return cambio;
  sinPosicion.sort((a, b) => String(a.actualizada || a.creada || '').localeCompare(String(b.actualizada || b.creada || '')));
  let arriba = Math.min(1, ...ordenadas.map((t) => t.posicion));
  for (const t of sinPosicion) t.posicion = --arriba;
  return true;
}

/**
 * BE-105 — Una hija en Por hacer cuya madre ya no existe o salió de Por hacer
 * sin lote quedó independiente: se desvincula como en `borrarTarjeta`. Pasaba
 * cuando la madre se lanzaba como tarea común (antes de `motivoMadre`).
 * Devuelve si cambió algo.
 */
function desvincularHuerfanas(tareas) {
  const porId = new Map(tareas.map((t) => [t.id, t]));
  let cambio = false;
  for (const hija of tareas) {
    if (hija.motivo !== 'hija' || !hija.madre || hija.estado !== POR_HACER || hija.loteId) continue;
    const madre = porId.get(hija.madre);
    if (madre && (madre.estado === POR_HACER || madre.loteId)) continue;
    const id = hija.madre;
    hija.madre = null;
    hija.motivo = 'mensaje';
    agregarEvento(hija, 'madre_cerrada', id);
    cambio = true;
  }
  return cambio;
}

function guardar() {
  const estado = cargar();
  // Un archivo de una versión futura no se pisa: los cambios quedan en memoria.
  if (estado.soloLectura) return;
  // FEAT-138 — Toda entrada a Por hacer (crear, proponer, devolver, partir) y toda salida pasan por acá.
  ordenarPorHacer(estado.tareas);
  const cerradas = estado.tareas.filter(cerrada).length;
  if (cerradas > TOPE_TAREAS) {
    // Se descartan las cerradas más viejas. Nunca una abierta (su cierre
    // llegaría a un id que ya no existe) ni una de Por hacer (tiene su tope).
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

/** Los eventos los escribe el módulo, nunca el llamador. */
function agregarEvento(tarea, tipo, detalle = null) {
  const ahora = new Date().toISOString();
  tarea.eventos.push(detalle ? { t: ahora, tipo, detalle } : { t: ahora, tipo });
  if (tarea.eventos.length > TOPE_EVENTOS) tarea.eventos.splice(0, tarea.eventos.length - TOPE_EVENTOS);
  tarea.actualizada = ahora;
}

/**
 * La tarea sin los textos largos: lo que viaja por SSE y lo que usa el
 * tablero. La actividad sí va (está acotada).
 */
export function resumen(tarea) {
  if (!tarea) return null;
  const { resultado, resultadoHtml, notas, eventos, ...resto } = tarea;
  const pedido = String(tarea.pedido || '');
  return {
    ...resto,
    pedido: pedido.length > TOPE_PEDIDO_RESUMEN ? `${pedido.slice(0, TOPE_PEDIDO_RESUMEN)}…` : pedido,
    tieneResultado: Boolean(resultado),
    // FEAT-057 — El tablero no carga las notas ni el historial.
    cantidadNotas: Array.isArray(notas) ? notas.length : 0,
    ultimoEvento: Array.isArray(eventos) ? eventos.at(-1) || null : null,
    // FEAT-210 — El SSE y el tablero no cargan los prompts.
    ...(Array.isArray(tarea.imagenes) ? { imagenes: tarea.imagenes.map((i) => ({ n: i.n, estado: i.estado })) } : {})
  };
}

/** `info.borrada`: la tarjeta ya no está (FEAT-057). */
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

export function crear({ carril, origen, sujeto, pedido, motivo = 'mensaje', proyecto = null, workspaceId = null, madre = null, programado = null }) {
  const estado = cargar();
  const ahora = new Date().toISOString();
  const tarea = {
    id: nuevoId('t'),
    titulo: null,
    carril,
    origen,
    sujeto,
    pedido: recortar(pedido, carril === 'principal' ? TOPE_EXTRACTO_TRABAJO : TOPE_TEXTO),
    motivo,
    proyecto: proyecto ? String(proyecto) : null,
    // Id del proyecto (nunca la ruta): lo necesita reintentar un cast.
    workspaceId: workspaceId ? String(workspaceId) : null,
    estado: 'en_cola',
    creadaPor: 'cola',
    propuesta: false,
    // FEAT-059 — La tarjeta que parte una orquestación.
    madre: madre ? String(madre) : null,
    // FEAT-066 — El id de la programación que la disparó, o `null`.
    programado: programado ? String(programado) : null,
    creada: ahora,
    actualizada: ahora,
    iniciada: null,
    terminada: null,
    resultado: null,
    resultadoHtml: null,
    error: null,
    memoria: null,
    actividad: [],
    notas: [],
    eventos: [{ t: ahora, tipo: 'creada' }]
  };
  estado.tareas.push(tarea);
  guardar();
  // FEAT-201 F0 S3 — El alta, dicha: el productor v2 publica turno.inicio solo con esto.
  avisar(tarea, { alta: true });
  return tarea;
}

export function actualizar(id, cambios = {}) {
  const tarea = cargar().tareas.find((t) => t.id === id);
  // Una tarjeta sale de Por hacer solo con `lanzarTarjeta`.
  if (!tarea || tarea.estado === POR_HACER) return null;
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
    if (campo === 'resultado') {
      tarea.resultado = valor ? recortar(valor, TOPE_TEXTO) : null;
      tarea.resultadoHtml = tarea.resultado ? markdownToTelegramHtml(prepararMarkdown(tarea.resultado)) : null;
    } else if (campo === 'error') {
      tarea.error = valor ? recortar(valor, TOPE_TEXTO) : null;
    } else {
      tarea[campo] = valor;
    }
  }
  // Un cierre sin fecha la recibe acá: los llamadores no tienen que acordarse.
  if (!ESTADOS_ABIERTOS.includes(tarea.estado) && !tarea.terminada) tarea.terminada = new Date().toISOString();
  if (tarea.estado === 'en_curso' && !tarea.iniciada) tarea.iniciada = new Date().toISOString();
  if (tarea.estado !== estadoPrevio) agregarEvento(tarea, tarea.estado);
  else tarea.actualizada = new Date().toISOString();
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
 * memoria y se avisa, pero NO se escribe a disco: un cast emite decenas de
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
  return cargar().tareas.find((t) => t.id === id) || null;
}

/** De la más vieja a la más nueva. `sujeto` es la clave (`alma:alya`) o nada. */
export function listar({ sujeto = null, programado = null } = {}) {
  let tareas = cargar().tareas;
  if (sujeto) tareas = tareas.filter((t) => claveSujeto(t.sujeto) === sujeto);
  if (programado) tareas = tareas.filter((t) => t.programado === programado);
  return tareas.slice();
}

// ---------------------------------------------------------------- FEAT-057

const sinTildes = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// BE-030 — Dos títulos que solo difieren en tildes, mayúsculas o espacios son el mismo.
const mismoTitulo = (texto) => sinTildes(texto).replace(/\s+/g, ' ').trim();

/**
 * Tareas cuyo título, pedido completo o notas contienen `q`, sin tildes ni
 * mayúsculas. El largo de la consulta lo valida quien llama.
 */
export function buscar(q) {
  const aguja = sinTildes(String(q ?? '').trim());
  const tareas = cargar().tareas;
  if (!aguja) return tareas.slice();
  return tareas.filter((t) => [t.titulo, t.pedido, ...(t.notas || []).map((n) => n.texto)]
    .some((x) => x && sinTildes(x).includes(aguja)));
}

// `{ valor }` (redactado) o `{ error }`.
function textoLimpio(valor, tope, { opcional = false } = {}) {
  if (valor === undefined || valor === null) return opcional ? { valor: null } : { error: 'vacio' };
  if (typeof valor !== 'string') return { error: 'tipo' };
  const limpio = valor.trim();
  if (!limpio) return opcional ? { valor: null } : { error: 'vacio' };
  if (limpio.length > tope) return { error: 'largo' };
  return { valor: redactSecrets(limpio) };
}

const campoTitulo = (valor) => {
  const r = textoLimpio(valor, TOPE_TITULO, { opcional: true });
  return r.error ? { error: `El título tiene que ser texto de hasta ${TOPE_TITULO} caracteres.` } : r;
};
const campoPedido = (valor) => {
  const r = textoLimpio(valor, TOPE_TEXTO);
  return r.error ? { error: `El pedido tiene que tener entre 1 y ${TOPE_TEXTO} caracteres.` } : r;
};

// Solo la forma: si el alma existe o el agente es castable lo decide bot.js.
function campoSujeto(sujeto) {
  if (sujeto === null || sujeto === undefined) return { valor: null };
  if (sujeto.tipo === 'alma' && typeof sujeto.clave === 'string' && sujeto.clave) {
    return { valor: { tipo: 'alma', clave: sujeto.clave, voz: typeof sujeto.voz === 'string' ? sujeto.voz : sujeto.clave } };
  }
  if (sujeto.tipo === 'agente' && typeof sujeto.nombre === 'string' && sujeto.nombre) {
    return { valor: { tipo: 'agente', nombre: sujeto.nombre } };
  }
  return { error: 'Una tarjeta se asigna a un alma o a un agente.' };
}

const soloLectura = () => fallo(503, 'El registro es de una versión más nueva del bridge: no se modifica.');
const cantidadPorHacer = () => cargar().tareas.filter((t) => t.estado === POR_HACER).length;
const porHacerLleno = () => fallo(409, `Por hacer ya tiene ${TOPE_POR_HACER} tarjetas: lanzá o borrá alguna.`);

function tarjetaNueva({ titulo, pedido, sujeto, proyecto, workspaceId, madre = null, creadaPor = 'usuario', propuesta = false, motivo = 'mensaje', origen = 'web', metaId = null }) {
  const ahora = new Date().toISOString();
  // Un alma no trabaja sobre un proyecto.
  const esAgente = sujeto?.tipo === 'agente';
  return {
    id: nuevoId('t'),
    titulo,
    carril: null,
    // FEAT-065 — Una tarjeta puede nacer en Telegram (un adjunto con pie), no
    // solo en la consola. El modelo de FEAT-057 ya contemplaba los dos.
    origen: origen === 'telegram' ? 'telegram' : 'web',
    sujeto,
    pedido,
    motivo,
    proyecto: esAgente && proyecto ? String(proyecto) : null,
    workspaceId: esAgente && workspaceId ? String(workspaceId) : null,
    estado: POR_HACER,
    creadaPor,
    propuesta,
    madre,
    loteId: null,
    sugerenciaLote: null,
    metaId,
    // FEAT-066 — Una tarjeta la crea una persona o un alma, nunca el reloj.
    programado: null,
    creada: ahora,
    actualizada: ahora,
    iniciada: null,
    terminada: null,
    resultado: null,
    resultadoHtml: null,
    error: null,
    memoria: null,
    actividad: [],
    notas: [],
    eventos: [{ t: ahora, tipo: 'creada' }]
  };
}

// La tarjeta, si existe y sigue en Por hacer; si no, `{ error }`.
function tarjetaEditable(id) {
  const tarea = obtener(id);
  if (!tarea) return { error: fallo(404, 'No existe esa tarea.') };
  if (tarea.estado !== POR_HACER) return { error: fallo(409, 'La tarjeta ya no está en Por hacer.') };
  if (tarea.loteId || reservasLote.has(tarea.id)) return { error: fallo(409, 'La tarjeta está vinculada a un lote y no se puede modificar.') };
  return { tarea };
}

export function familiaReservada(id) {
  return reservasLote.has(String(id));
}

export function reservarFamilia(ids = []) {
  const unicos = [...new Set(ids.map(String))];
  if (!unicos.length || unicos.length !== ids.length) return fallo(400, 'La familia tiene ids inválidos o repetidos.');
  const tarjetas = unicos.map(obtener);
  if (tarjetas.some((t) => !t)) return fallo(404, 'Una tarjeta de la familia ya no existe.');
  if (tarjetas.some((t) => t.loteId || reservasLote.has(t.id))) return fallo(409, 'La familia ya está reservada o vinculada a un lote.');
  for (const id of unicos) reservasLote.add(id);
  return { ok: true, ids: unicos };
}

export function liberarReservaFamilia(ids = []) {
  for (const id of ids) reservasLote.delete(String(id));
}

export function vincularLote({ madre, hijas = [], loteId } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const idLote = String(loteId || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(idLote)) return fallo(400, 'Id de lote inválido.');
  const madreActual = obtener(typeof madre === 'string' ? madre : madre?.id);
  const idsHijas = hijas.map((h) => typeof h === 'string' ? h : h?.id);
  const hijasActuales = idsHijas.map(obtener);
  if (!madreActual || hijasActuales.some((h) => !h)) return fallo(404, 'La familia cambió antes de vincular el lote.');
  if (madreActual.estado !== POR_HACER || madreActual.propuesta || madreActual.madre) return fallo(409, 'La madre ya no es lanzable.');
  if (new Set(idsHijas).size !== idsHijas.length || idsHijas.length < 1 || idsHijas.length > 6) return fallo(400, 'La familia debe tener entre 1 y 6 hijas únicas.');
  const familiaReal = estado.tareas.filter((t) => t.motivo === 'hija' && t.madre === madreActual.id && t.estado === POR_HACER);
  if (familiaReal.length !== hijasActuales.length || familiaReal.some((t) => !idsHijas.includes(t.id))) return fallo(409, 'La familia cambió antes de vincular el lote.');
  if (hijasActuales.some((h) => h.motivo !== 'hija' || h.madre !== madreActual.id || h.estado !== POR_HACER || h.propuesta)) {
    return fallo(409, 'Todas las hijas deben estar aceptadas y en Por hacer.');
  }
  if ([madreActual, ...hijasActuales].some((t) => t.loteId)) return fallo(409, 'Una tarjeta ya está vinculada a otro lote.');
  madreActual.loteId = idLote;
  agregarEvento(madreActual, 'lote_lanzado', idLote);
  for (const hija of hijasActuales) { hija.loteId = idLote; agregarEvento(hija, 'incluida_en_lote', idLote); }
  guardar();
  avisar(madreActual);
  for (const hija of hijasActuales) avisar(hija);
  return { ok: true, madre: madreActual, hijas: hijasActuales };
}

export function desvincularLote(loteId) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const coinciden = estado.tareas.filter((t) => t.loteId === String(loteId));
  for (const tarea of coinciden) { tarea.loteId = null; agregarEvento(tarea, 'lote_descartado', String(loteId)); }
  if (coinciden.length) {
    guardar();
    for (const tarea of coinciden) avisar(tarea);
  }
  return { ok: true, cantidad: coinciden.length };
}

/**
 * FEAT-108 — La familia de un lote integrado ya está hecha: madre e hijas pasan
 * a `ok` y conservan el `loteId` (de dónde salió su trabajo). Solo toca las que
 * siguen en Por hacer: llamarla dos veces no repite eventos.
 */
export function cerrarFamiliaIntegrada(loteId) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const ahora = new Date().toISOString();
  const coinciden = estado.tareas.filter((t) => t.loteId === String(loteId) && t.estado === POR_HACER);
  for (const tarea of coinciden) {
    tarea.estado = 'ok';
    tarea.terminada = ahora;
    agregarEvento(tarea, 'lote_integrado', String(loteId));
  }
  if (coinciden.length) {
    guardar();
    for (const tarea of coinciden) avisar(tarea);
  }
  return { ok: true, cantidad: coinciden.length };
}

/**
 * FEAT-151/152 — Saca una familia de Tuberías: madre e hijas de Por hacer pasan a
 * `cancelada` y se archivan; las hijas ya cerradas solo se archivan. Es una salida
 * definitiva: `devolver` crea una tarjeta nueva, así que la familia no vuelve a ser
 * un borrador. Con `loteId` (descartar un lote eligiendo archivar) acepta tarjetas
 * con ese lote o ya sin lote, y en la misma pasada lo limpia como `desvincularLote`.
 * Todo o nada: si una tarjeta no puede, no se toca ninguna. Una sola escritura.
 */
export function archivarFamilia(madreId, { motivo = 'borrador_archivado', loteId = null } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const madre = obtener(madreId);
  if (!madre) return fallo(404, 'No existe esa tarjeta.');
  if (madre.estado !== POR_HACER) return fallo(409, 'La madre ya no está en Por hacer.');
  const idLote = loteId == null ? null : String(loteId);
  const loteAjeno = (t) => t.loteId && t.loteId !== idLote;
  const hijas = estado.tareas.filter((t) => t.motivo === 'hija' && t.madre === madre.id);
  const familia = [madre, ...hijas];
  if (familia.some((t) => loteAjeno(t) || reservasLote.has(t.id))) return fallo(409, 'La familia está reservada o vinculada a otro lote.');
  if (hijas.some((t) => ESTADOS_ABIERTOS.includes(t.estado))) return fallo(409, 'Una hija está en curso o en cola.');
  const ahora = new Date().toISOString();
  const tocadas = [];
  for (const t of familia) {
    let cambio = false;
    if (idLote && t.loteId === idLote) { t.loteId = null; agregarEvento(t, 'lote_descartado', idLote); cambio = true; }
    if (t.estado === POR_HACER) {
      t.estado = 'cancelada';
      t.terminada = ahora;
      agregarEvento(t, 'cancelada', motivo);
      cambio = true;
    }
    if (archivarUna(t) === 'archivada') cambio = true;
    if (cambio) tocadas.push(t);
  }
  if (tocadas.length) {
    guardar();
    for (const t of tocadas) avisar(t);
  }
  return { ok: true, madre, archivadas: tocadas.map((t) => t.id) };
}

/**
 * Una tarjeta nueva en Por hacer. El proyecto llega ya resuelto por id.
 * Devuelve `{ ok, tarea }` o `{ ok: false, codigo, error }`.
 */
/** FEAT-162 — Quién crea una tarjeta: el usuario o una sesión que orquesta (`sesion:Spica`). */
const RE_CREADA_POR_SESION = /^sesion:[\p{L}\p{N} _-]{1,32}$/u;

export function crearTarjeta({ titulo, pedido, sujeto = null, proyecto = null, workspaceId = null, origen = 'web', creadaPor = 'usuario', metaId = null } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const t = campoTitulo(titulo);
  const p = campoPedido(pedido);
  const s = campoSujeto(sujeto);
  const malo = t.error || p.error || s.error || (metaIdValido(metaId) ? null : 'La meta no es válida.');
  if (malo) return fallo(400, malo);
  if (cantidadPorHacer() >= TOPE_POR_HACER) return porHacerLleno();
  const tarea = tarjetaNueva({ titulo: t.valor, pedido: p.valor, sujeto: s.valor, proyecto, workspaceId, origen,
    creadaPor: RE_CREADA_POR_SESION.test(String(creadaPor)) ? creadaPor : 'usuario', metaId: metaId || null });
  estado.tareas.push(tarea);
  guardar();
  avisar(tarea);
  return { ok: true, tarea };
}

// FEAT-128 — El id de una meta de metas.json (`g_` + 8 hex), o null.
export const RE_META_ID = /^g_[0-9a-f]{8}$/;
const metaIdValido = (v) => v === null || v === undefined || v === '' || (typeof v === 'string' && RE_META_ID.test(v));

/**
 * FEAT-128 — Vincula (o desvincula, con `metaId: null`) una tarjeta a una meta, en cualquier estado: que exista la
 * meta lo valida quien llama. Con `familia`, la madre y todas sus hijas.
 */
export function asignarMeta(id, { metaId = null, familia = false } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  if (!metaIdValido(metaId)) return fallo(400, 'La meta no es válida.');
  const tarea = obtener(id);
  if (!tarea) return fallo(404, 'No existe esa tarea.');
  const raiz = familia && tarea.motivo === 'hija' && tarea.madre ? obtener(tarea.madre) || tarea : tarea;
  const tocadas = familia
    ? estado.tareas.filter((t) => t.id === raiz.id || (t.motivo === 'hija' && t.madre === raiz.id))
    : [tarea];
  const valor = metaId || null;
  const cambiadas = tocadas.filter((t) => (t.metaId ?? null) !== valor);
  for (const t of cambiadas) t.metaId = valor;
  if (cambiadas.length) {
    guardar();
    for (const t of cambiadas) avisar(t);
  }
  return { ok: true, tareas: tocadas };
}

/** FEAT-128 — Al borrar una meta: ninguna tarjeta queda apuntándole. */
export function desvincularMeta(metaId) {
  const estado = cargar();
  if (estado.soloLectura || !metaId) return { ok: true, tareas: [] };
  const cambiadas = estado.tareas.filter((t) => t.metaId === metaId);
  for (const t of cambiadas) t.metaId = null;
  if (cambiadas.length) {
    guardar();
    for (const t of cambiadas) avisar(t);
  }
  return { ok: true, tareas: cambiadas };
}

/** Solo en Por hacer: `titulo`, `pedido`, `sujeto`, `proyecto` y `workspaceId`. */
export function editarTarjeta(id, cambios = {}) {
  if (cargar().soloLectura) return soloLectura();
  const { tarea, error } = tarjetaEditable(id);
  if (error) return error;
  const t = 'titulo' in cambios ? campoTitulo(cambios.titulo) : { valor: tarea.titulo };
  const p = 'pedido' in cambios ? campoPedido(cambios.pedido) : { valor: tarea.pedido };
  const s = 'sujeto' in cambios ? campoSujeto(cambios.sujeto) : { valor: tarea.sujeto };
  const malo = t.error || p.error || s.error;
  if (malo) return fallo(400, malo);
  const esAgente = s.valor?.tipo === 'agente';
  const proyecto = 'proyecto' in cambios ? cambios.proyecto : tarea.proyecto;
  const workspaceId = 'workspaceId' in cambios ? cambios.workspaceId : tarea.workspaceId;
  Object.assign(tarea, {
    titulo: t.valor,
    pedido: p.valor,
    sujeto: s.valor,
    proyecto: esAgente && proyecto ? String(proyecto) : null,
    workspaceId: esAgente && workspaceId ? String(workspaceId) : null
  });
  agregarEvento(tarea, 'editada');
  guardar();
  avisar(tarea);
  return { ok: true, tarea };
}

/**
 * FEAT-138 — Reordena Por hacer. La tarjeta queda justo debajo de `antes` o
 * justo encima de `despues` (las vecinas donde se soltó); sin ninguna, arriba
 * de todo. Con las dos, tienen que seguir juntas: si no, el tablero cambió
 * mientras tanto y no se adivina. Renumera la columna 1..n (son a lo sumo
 * `TOPE_POR_HACER`), guarda una vez y avisa por cada tarjeta que cambió de
 * lugar. No es un evento del historial: mover no cambia la tarjeta.
 */
export function moverTarjeta(id, { antes = null, despues = null } = {}) {
  if (cargar().soloLectura) return soloLectura();
  const { tarea, error } = tarjetaEditable(id);
  if (error) return error;
  if (antes === tarea.id || despues === tarea.id) return fallo(400, 'Una tarjeta no es vecina de sí misma.');
  const columna = cargar().tareas.filter((t) => t.estado === POR_HACER && t.id !== tarea.id).sort(porPosicion);
  const lugar = (vecina) => (vecina === null || vecina === undefined ? null : columna.findIndex((t) => t.id === vecina));
  const iAntes = lugar(antes);
  const iDespues = lugar(despues);
  if (iAntes === -1 || iDespues === -1) return fallo(409, 'Esa vecina ya no está en Por hacer: el tablero cambió.');
  if (iAntes !== null && iDespues !== null && iDespues !== iAntes + 1) return fallo(409, 'Esas tarjetas ya no están juntas: el tablero cambió.');
  columna.splice(iAntes !== null ? iAntes + 1 : iDespues !== null ? iDespues : 0, 0, tarea);
  const movidas = [];
  columna.forEach((t, i) => { if (t.posicion !== i + 1) { t.posicion = i + 1; movidas.push(t); } });
  if (movidas.length) {
    guardar();
    for (const t of movidas) avisar(t);
  }
  return { ok: true, tarea, movidas: movidas.length };
}

/** Solo en Por hacer. La confirmación en dos pasos es de la interfaz. */
export function borrarTarjeta(id) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const { tarea, error } = tarjetaEditable(id);
  if (error) return error;
  const hijas = estado.tareas.filter((t) => t.motivo === 'hija' && t.madre === tarea.id);
  if (hijas.some((t) => t.estado !== POR_HACER)) return fallo(409, 'Una hija ya salió de Por hacer y no se puede borrar la madre.');
  if (hijas.some((t) => t.loteId || reservasLote.has(t.id))) return fallo(409, 'Una hija está reservada o vinculada a un lote.');
  if (estado.tareas.some((t) => t.motivo === 'orquestar' && t.madre === tarea.id && ESTADOS_ABIERTOS.includes(t.estado))) {
    return fallo(409, 'La tarjeta se está partiendo en hijas.');
  }
  for (const hija of hijas) {
    hija.madre = null;
    hija.motivo = 'mensaje';
    agregarEvento(hija, 'madre_borrada', tarea.id);
  }
  estado.tareas = estado.tareas.filter((t) => t !== tarea);
  guardar();
  for (const hija of hijas) avisar(hija);
  avisar(tarea, { borrada: true });
  return { ok: true };
}

/**
 * BE-105 — Por qué una madre no se lanza como tarea común, o `null`. Cuentan
 * las hijas en Por hacer, en cola o en curso, y una orquestación abierta sobre
 * ella (lanzarla a mitad de la partición descartaría las hijas que llegan).
 */
export function motivoMadre(id) {
  const tareas = cargar().tareas;
  if (tareas.some((t) => t.motivo === 'orquestar' && t.madre === id && ESTADOS_ABIERTOS.includes(t.estado))) {
    return 'Se está partiendo en hijas.';
  }
  const actuales = tareas.filter((t) => t.motivo === 'hija' && t.madre === id
    && (t.estado === POR_HACER || ESTADOS_ABIERTOS.includes(t.estado))).length;
  return actuales ? `Es madre de ${actuales} hija(s): lanzalas como lote (Preparar lote…) o de a una.` : null;
}

/**
 * Por hacer → en cola, con el carril y el sujeto con los que se encola.
 * Devuelve la tarea, o `null` si ya no estaba en Por hacer (un segundo clic)
 * o si el sujeto no es el de la tarjeta. Con `null`, quien llama no encola.
 */
export function lanzarTarjeta(id, { carril, sujeto, proyecto = null, workspaceId = null } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return null;
  const tarea = obtener(id);
  if (!tarea || tarea.estado !== POR_HACER || tarea.loteId || reservasLote.has(tarea.id)) return null;
  // BE-105 — Una madre con hijas actuales no corre como tarea común.
  if (motivoMadre(tarea.id)) return null;
  if (!carril || carril === 'principal' || !tarea.sujeto || claveSujeto(tarea.sujeto) !== claveSujeto(sujeto)) return null;
  Object.assign(tarea, {
    carril,
    sujeto,
    proyecto: proyecto ? String(proyecto) : null,
    workspaceId: workspaceId ? String(workspaceId) : null,
    estado: 'en_cola'
  });
  // FEAT-058 — Lanzar una propuesta es aceptarla.
  if (tarea.propuesta) {
    tarea.propuesta = false;
    agregarEvento(tarea, 'aceptada');
  }
  agregarEvento(tarea, 'lanzada');
  guardar();
  avisar(tarea);
  return tarea;
}

// ---------------------------------------------------------------- FEAT-058

export const TOPE_PROPUESTAS_POR_ALMA = 5;
export const TOPE_PROPUESTAS_POR_AGENTE = 20;

/**
 * FEAT-059 — Se encoló el cast que parte esta tarjeta. Devuelve la tarjeta, o
 * `null` si no existe.
 */
export function registrarPartida(madre, tareaId) {
  const estado = cargar();
  const tarea = obtener(madre);
  if (!tarea || estado.soloLectura || tarea.loteId || reservasLote.has(tarea.id)) return null;
  agregarEvento(tarea, 'partida', String(tareaId));
  guardar();
  avisar(tarea);
  return tarea;
}

/**
 * Una tarjeta que propone un alma: entra en Por hacer marcada como propuesta
 * y nunca corre sola. Los textos llegan ya validados por el bot
 * (`bloque-tablero.validarOperacion`); acá se vuelven a acotar igual.
 * `rechazo` es un motivo corto para el diario y el pie de la respuesta.
 */
/**
 * FEAT-161 — La sugerencia de un orquestador para el lote (archivos y prueba), con las mismas reglas y topes que
 * `orquestador.sugerenciaDeHija`, o null. Es un dato del modelo: la autoridad sigue siendo la validación al lanzar.
 */
const TOPES_SUGERENCIA = { archivos: 20, ruta: 200, argv: 20, arg: 200, prueba: 1024 };
/** Una ruta relativa normalizada (`\` → `/`), o null: nada absoluto, ni unidad, ni `..`, ni `\0`. */
function rutaSugerida(x) {
  if (typeof x !== 'string') return null;
  const r = x.trim().replace(/\\/g, '/');
  if (!r || r.length > TOPES_SUGERENCIA.ruta || r.includes('\0') || r.startsWith('/') || /^[A-Za-z]:/.test(r)) return null;
  return r.split('/').includes('..') ? null : r;
}
function sugerenciaValida(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const T = TOPES_SUGERENCIA;
  const salida = {};
  // Los archivos, uno por uno (un inválido no tira a los demás) y sin repetidos; la prueba, entera o nada.
  const archivos = Array.isArray(s.archivos) ? [...new Set(s.archivos.map(rutaSugerida).filter(Boolean))].slice(0, T.archivos) : [];
  if (archivos.length) salida.archivos = archivos;
  const p = s.prueba;
  if (Array.isArray(p) && p.length >= 1 && p.length <= T.argv && p.every((a) => typeof a === 'string' && a.trim() && a.length <= T.arg)
    && JSON.stringify(p).length <= T.prueba) salida.prueba = [...p];
  return Object.keys(salida).length ? salida : null;
}

export function proponerTarjeta({ clave = null, autor = null, madre = null, titulo, pedido, sujeto = null, proyecto = null, workspaceId = null, sugerencia = null } = {}) {
  const estado = cargar();
  if (estado.soloLectura) return { ...soloLectura(), rechazo: 'registro de solo lectura' };
  // FEAT-059 — Un agente orquestador también propone: `autor` es `agente:<nombre>`.
  const quien = autor || (typeof clave === 'string' && clave ? `alma:${clave}` : null);
  if (!/^(alma|agente):.+/.test(String(quien || ''))) return { ...fallo(400, 'Falta quién propone.'), rechazo: 'sin autor' };
  const t = campoTitulo(titulo);
  const p = campoPedido(pedido);
  const s = campoSujeto(sujeto);
  const malo = t.error || p.error || s.error;
  if (malo) return { ...fallo(400, malo), rechazo: 'formato' };
  let tarjetaMadre = null;
  if (madre) {
    tarjetaMadre = obtener(madre);
    // Una madre lanzada o borrada no recibe hijas (plan FEAT-059 §8).
    if (!tarjetaMadre || tarjetaMadre.estado !== POR_HACER) {
      return { ...fallo(409, 'La tarjeta madre ya no está en Por hacer.'), rechazo: 'la madre ya no está en Por hacer' };
    }
    if (tarjetaMadre.loteId || reservasLote.has(tarjetaMadre.id)) {
      return { ...fallo(409, 'La tarjeta madre está reservada o vinculada a un lote.'), rechazo: 'madre vinculada a lote' };
    }
  }
  // BE-030 — Lo que ya está abierto no se propone otra vez, lo haya creado quien
  // lo haya creado. Un cron que revisa el tablero cada hora no puede depender del
  // criterio del modelo para no repetirse. Las hijas se comparan solo entre
  // hermanas: el mismo nombre en otro trabajo es otra tarjeta.
  const normalizado = mismoTitulo(t.valor);
  const repetida = estado.tareas.some((x) => (x.estado === POR_HACER || ESTADOS_ABIERTOS.includes(x.estado))
    && x.titulo && mismoTitulo(x.titulo) === normalizado
    && (!tarjetaMadre || x.madre === tarjetaMadre.id));
  if (repetida) return { ...fallo(409, 'Ya hay una tarjeta abierta con ese título.'), rechazo: 'repetida' };
  const tope = quien.startsWith('alma:') ? TOPE_PROPUESTAS_POR_ALMA : TOPE_PROPUESTAS_POR_AGENTE;
  const pendientes = estado.tareas.filter((x) => x.estado === POR_HACER && x.propuesta && x.creadaPor === quien).length;
  if (pendientes >= tope) {
    return { ...fallo(409, `Ya hay ${tope} propuestas pendientes de ${quien}.`), rechazo: 'tope de propuestas' };
  }
  if (cantidadPorHacer() >= TOPE_POR_HACER) return { ...porHacerLleno(), rechazo: 'Por hacer lleno' };
  const tarea = tarjetaNueva({
    titulo: t.valor, pedido: p.valor, sujeto: s.valor, proyecto, workspaceId,
    creadaPor: quien, propuesta: true,
    madre: tarjetaMadre ? tarjetaMadre.id : null,
    motivo: tarjetaMadre ? 'hija' : 'mensaje',
    // FEAT-128 — Una hija suma a la meta de su madre.
    metaId: tarjetaMadre ? tarjetaMadre.metaId ?? null : null
  });
  // FEAT-161 — Solo la hija de un agente orquestador trae sugerencia para el lote.
  if (tarjetaMadre && quien.startsWith('agente:')) tarea.sugerenciaLote = sugerenciaValida(sugerencia);
  tarea.eventos = [{ t: tarea.creada, tipo: 'propuesta', detalle: quien }];
  estado.tareas.push(tarea);
  if (tarjetaMadre) agregarEvento(tarjetaMadre, 'hija', tarea.id);
  guardar();
  if (tarjetaMadre) avisar(tarjetaMadre);
  avisar(tarea);
  return { ok: true, tarea };
}

/** El usuario acepta una propuesta: pasa a ser una tarjeta común de Por hacer. */
export function aceptarPropuesta(id) {
  if (cargar().soloLectura) return soloLectura();
  const { tarea, error } = tarjetaEditable(id);
  if (error) return error;
  if (!tarea.propuesta) return fallo(409, 'La tarjeta no es una propuesta.');
  tarea.propuesta = false;
  agregarEvento(tarea, 'aceptada');
  guardar();
  avisar(tarea);
  return { ok: true, tarea };
}

/** Una nota, en cualquier estado. El autor es `usuario` o `alma:<clave>` (FEAT-058). */
export function agregarNota(id, texto, autor = 'usuario') {
  if (cargar().soloLectura) return soloLectura();
  const tarea = obtener(id);
  if (!tarea) return fallo(404, 'No existe esa tarea.');
  const n = textoLimpio(texto, TOPE_NOTA);
  if (n.error) return fallo(400, `La nota tiene que tener entre 1 y ${TOPE_NOTA} caracteres.`);
  const nota = { id: nuevoId('n'), t: new Date().toISOString(), autor: String(autor), texto: n.valor };
  tarea.notas.push(nota);
  if (tarea.notas.length > TOPE_NOTAS) tarea.notas.splice(0, tarea.notas.length - TOPE_NOTAS);
  agregarEvento(tarea, 'nota');
  guardar();
  avisar(tarea);
  return { ok: true, tarea, nota };
}

/**
 * "Volver a Por hacer": una tarjeta nueva con el pedido, el sujeto y el
 * proyecto de la original. La original solo suma su evento.
 */
export function devolver(id) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const original = obtener(id);
  if (!original) return fallo(404, 'No existe esa tarea.');
  if (original.loteId || reservasLote.has(original.id)) return fallo(409, 'La tarea está vinculada a un lote.');
  if (!ESTADOS_DEVOLVIBLES.includes(original.estado)) return fallo(409, 'Solo vuelve a Por hacer lo que falló, se canceló o quedó interrumpido.');
  if (original.carril === 'principal' || !['alma', 'agente'].includes(original.sujeto?.tipo)) return fallo(400, 'El trabajo no vuelve a Por hacer.');
  if (original.motivo === 'reaccion') return fallo(400, 'Una reacción no vuelve a Por hacer.');
  if (original.motivo === 'orquestar') return fallo(400, 'Una orquestación no vuelve a Por hacer: se vuelve a partir desde la tarjeta.');
  if (!original.pedido) return fallo(400, 'La tarea no tiene un pedido que repetir.');
  if (cantidadPorHacer() >= TOPE_POR_HACER) return porHacerLleno();
  const tarjeta = tarjetaNueva({
    titulo: original.titulo,
    pedido: original.pedido,
    sujeto: campoSujeto(original.sujeto).valor,
    proyecto: original.proyecto,
    workspaceId: original.workspaceId,
    // FEAT-059 — Una hija sigue siendo hija de su madre; el linaje con la
    // original queda en los eventos `devuelta`.
    madre: original.motivo === 'hija' ? original.madre : original.id,
    motivo: original.motivo === 'hija' ? 'hija' : 'mensaje'
  });
  tarjeta.eventos.push({ t: tarjeta.creada, tipo: 'devuelta', detalle: original.id });
  // FEAT-128 — La meta pasa a la tarjeta nueva: un reintento no cuenta dos veces.
  if (original.metaId) {
    tarjeta.metaId = original.metaId;
    original.metaId = null;
  }
  const actualizada = original.actualizada;
  agregarEvento(original, 'devuelta', tarjeta.id);
  original.actualizada = actualizada;
  estado.tareas.push(tarjeta);
  guardar();
  avisar(original);
  avisar(tarjeta);
  return { ok: true, tarea: tarjeta };
}

/**
 * FEAT-068 — Archivar saca una tarea cerrada del tablero y nada más: sigue en
 * el registro, la búsqueda la encuentra y el tope la manda a la historia como
 * a cualquier otra cerrada. Por eso no se borra: una que falló lleva el error,
 * que es lo único que sirve para entender qué pasó.
 *
 * Idempotente: una ya archivada no suma evento, no cambia la fecha ni avisa.
 * `actualizada` no se toca, igual que en `devolver`: archivar no es trabajo.
 */
function archivarUna(tarea) {
  if (!cerrada(tarea)) return 'rechazada';
  if (tarea.archivada) return 'yaArchivada';
  const actualizada = tarea.actualizada;
  agregarEvento(tarea, 'archivada');
  tarea.actualizada = actualizada;
  tarea.archivada = tarea.eventos.at(-1).t;
  return 'archivada';
}

/**
 * Las que ve el usuario en una columna. Cada id se revalida: uno que quedó
 * viejo (la tarea ya no existe, o no está cerrada) se informa y no se toca.
 */
export function archivarTareas(ids = []) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const r = { ok: true, archivadas: [], yaArchivadas: [], rechazadas: [], noExisten: [] };
  const cambiadas = [];
  for (const id of new Set(ids)) {
    const tarea = obtener(id);
    if (!tarea) { r.noExisten.push(id); continue; }
    const res = archivarUna(tarea);
    if (res === 'archivada') { r.archivadas.push(id); cambiadas.push(tarea); }
    else if (res === 'yaArchivada') r.yaArchivadas.push(id);
    else r.rechazadas.push(id);
  }
  if (cambiadas.length) {
    guardar();
    for (const t of cambiadas) avisar(t);
  }
  return r;
}

export function archivarTarea(id) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const tarea = obtener(id);
  if (!tarea) return fallo(404, 'No existe esa tarea.');
  const res = archivarUna(tarea);
  if (res === 'rechazada') return fallo(409, 'Solo se archiva lo que ya terminó, falló, se canceló o quedó interrumpido.');
  if (res === 'archivada') {
    guardar();
    avisar(tarea);
  }
  return { ok: true, tarea };
}

export function desarchivarTarea(id) {
  const estado = cargar();
  if (estado.soloLectura) return soloLectura();
  const tarea = obtener(id);
  if (!tarea) return fallo(404, 'No existe esa tarea.');
  if (!tarea.archivada) return fallo(409, 'La tarea no está archivada.');
  const actualizada = tarea.actualizada;
  agregarEvento(tarea, 'desarchivada');
  tarea.actualizada = actualizada;
  delete tarea.archivada;
  guardar();
  avisar(tarea);
  return { ok: true, tarea };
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
    agregarEvento(t, 'interrumpida');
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
  reservasLote.clear();
}
