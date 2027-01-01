/**
 * FEAT-214 — El taller: abrir el flujo de una imagen (o una plantilla, o lo que preparó un alma) en ComfyUI para editarlo a
 * mano, y traer de vuelta lo que se hace ahí.
 *
 * Una sesión es un flujo abierto en una ventana del taller. Lo que corre en ComfyUI vuelve mirando su historial: por la carpeta
 * de salida de la sesión (`lagrange-taller/<sesion>/`) o, si no la tiene, por el `client_id` de la ventana (eso va a «lo de la
 * ventana», `v-<ventana>`). Nada entra a la galería solo: el usuario elige qué quedarse.
 *
 * Todo vive en `~/.claude/lagrange-taller` (o `LAGRANGE_TALLER_DIR`): sobrevive a las versiones del plugin. Ningún nombre que
 * viene de ComfyUI se usa como nombre local, y todo id se valida antes de usarse.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { armarPedido, subirBase, TOPE_BYTES, leerHasta, medidasDe, tipoDe, extDe } from './comfyui.js';
import { camposDeImagen } from '../imagenes-cola.js';
import { crearBiblioteca, claveValida as claveDeBiblioteca, nombreDeCarpeta, marcasValidas, TOPE_CARPETAS, TOPE_ITEMS } from './biblioteca.js';

const require = createRequire(import.meta.url);
// Perezosos: importar bot.js no carga la config del MCP (BE-176).
const perezoso = (ruta) => { let m = null; return new Proxy({}, { get: (_, k) => (m ||= require(ruta))[k] }); };
const indice = perezoso('../../mcp-server/imagenes/indice.js');
const flujosLib = perezoso('../../mcp-server/imagenes/flujos.js');
const nodosLib = perezoso('../../mcp-server/imagenes/nodos.js');
const casosLib = perezoso('../../mcp-server/imagenes/casos.js');
const perfilesLib = perezoso('../../mcp-server/imagenes/perfiles.js');
const turbos = perezoso('../../mcp-server/imagenes/turbo.js');
const catalogos = perezoso('../../mcp-server/imagenes/catalogo.js');
const procesoLib = perezoso('../../mcp-server/imagenes/comfyui-proceso.js');
const ajustes = perezoso('../../mcp-server/lib/ajustes-imagenes.js');
const almasRutas = perezoso('../../mcp-server/almas/rutas.js');
const archivos = perezoso('../../mcp-server/almas/archivos.js');
const enDisco = perezoso('../../mcp-server/lib/mismo-en-disco.js');
// FEAT-246 — Qué imagen es y cuánto mide (JPEG, PNG o WebP), para las fotos del disco.
const formatoLib = perezoso('../../mcp-server/lib/imagen-formato.js');
// FEAT-246 — La política de lectura del daemon (`permissions.deny_paths`) para las fotos del disco.
const globRutas = perezoso('../../mcp-server/lib/glob-rutas.js');
// FEAT-217 — La disposición de los nodos: la forma, los topes y la clave de cada flujo.
const disposicionLib = perezoso('../../mcp-server/imagenes/disposicion.js');
// FEAT-219 — El workflow de ComfyUI en formato UI (la forma, lo que se lee de él, el prefijo y las rutas de `workflows/`).
const workflowLib = perezoso('../../mcp-server/imagenes/workflow.js');

export const RE_SESION = /^s-[a-z0-9]{16}$/;
export const RE_VENTANA = /^v-[a-z0-9]{16}$/;
export const RE_PREPARADO = /^p-[a-z0-9]{16}$/;
export const RE_IMAGEN = /^img-[a-z0-9]{16}$/;
const RE_PROPIA = /^[a-z0-9]{16}$/;
const RE_CLIENTE = /^[A-Za-z0-9-]{1,64}$/;
const RE_ID_CLIENTE = /^[A-Za-z0-9-]{8,64}$/;
const RE_LOCAL = /^(img|input)-[a-z0-9]{16}\.(png|jpg|webp)$/;
const RE_PLANTILLA = /^(plugin:(nueva|variacion|retoque|edicion|retoque-a-mano|ampliar|restaurar|reparar)|propia:[a-z0-9]{16})$/;
/** FEAT-246 — Las plantillas que aceptan una foto del disco (`archivo`) en lugar de una de la galería (`base`). */
const CON_ARCHIVO = ['plugin:restaurar', 'plugin:reparar'];
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;
const CASOS = ['nueva', 'variacion', 'retoque', 'edicion'];
const NOMBRE_CASO = { nueva: 'imagen nueva', variacion: 'variación', retoque: 'retoque', edicion: 'edición' };
/**
 * FEAT-243 S3 — «Ampliar» sale al doble, hasta 12,6 MP: a 1,55 bytes por píxel (el 90 % de las medidas) son 19,5 MB, y lo que pesa
 * más de 20 no se trae. Por debajo de 1,25 de escala no vale la pena.
 */
export const TOPE_AREA_AMPLIAR = 12_600_000;
const ESCALA_AMPLIAR = 2;
const ESCALA_AMPLIAR_MINIMA = 1.25;
/**
 * FEAT-246 (D3) — «Restaurar → Fiel» apunta al doble como «Ampliar», pero no baja de 1,5: en S0, SeedVR2 a 1x cambió miradas y
 * dejó artifacts (el modelo es de ampliar), y entre 1x y 2x no se midió.
 */
export const ESCALA_RESTAURAR_MINIMA = 1.5;
/** FEAT-246 (D4) — Por encima de esto «Reparar» (que sale en ~1 MP) achica la foto, y la barra lo avisa. */
const AREA_REPARAR = 1_200_000;
/** FEAT-246 — Las extensiones de una foto del disco, por su formato. */
const EXT_ARCHIVO = { jpeg: 'jpg', png: 'png', webp: 'webp' };
/**
 * FEAT-246 (D4) — La instrucción de «Reparar defectos»: la de la corrida 2 de S0. No nombra ningún color: en la corrida 1, «una
 * foto en blanco y negro o sepia queda así» pasó las 9 fotos a blanco y negro o sepia.
 */
export const INSTRUCCION_REPARAR = 'Restore this photo. Remove the noise, the blur, the JPEG compression artifacts, and the small white spots and specks '
  + 'on the faces and the skin. Keep the original colors and the white balance of the image as they are. Keep everything else exactly the same: '
  + "each person's face, identity, expression and age, the pose, the clothing, the framing and the background.";
const TOPE_LADO = 16384; // lo que acepta ComfyUI en un lado, y lo que lee `medidasDe`
/** Los cambios que se muestran en el aviso de «Variación». */
const TOPE_CAMBIOS = 300;
export const TOPE_SESIONES = 4;
export const TOPE_PLANTILLAS = 200;
export const TOPE_VISTOS = 500;
const SENAL_MS = 2 * 60 * 1000;
const USO_MS = 30 * 1000;
const PREPARADO_MS = 2 * 60 * 60 * 1000;
const CERRADA_MS = 7 * 24 * 60 * 60 * 1000;
const BARRIDO_MS = 60 * 60 * 1000;
const DISCO_MS = 30 * 1000;
const DISCO_VIEJO_MS = 60 * 1000;
const ESPERA_LEVANTAR_MS = 120 * 1000;
const PEDIDO_MS = 30 * 1000;
const TOPE_FALLOS = 200;
// FEAT-217 — Hasta 200 disposiciones de plantillas del plugin y flujos propios.
export const TOPE_DISPOSICIONES = 200;
// FEAT-219 — Una plantilla propia se lee hasta 5 MB: su grafo (2 MB), su workflow (2 MB) y su disposición (256 KB) entran con
// margen. En los tests se inyecta otro (`crearTaller({ topes: { propia } })`).
export const TOPE_PROPIA = 5 * 1024 * 1024;
// FEAT-219 — El workflow de una sesión y el que se lee de ComfyUI: 2 MB y un margen por el sobre. La lista de `workflows/`
// muestra hasta 500.
const TOPE_WORKFLOW_LEIDO = 2 * 1024 * 1024 + 64 * 1024;
export const TOPE_LISTA_WORKFLOWS = 500;
const TOPE_LISTA_BYTES = 8 * 1024 * 1024;
/** «2,5», «5»: un tamaño en MB como lo dicen los mensajes. */
const mbDe = (b) => String(Math.round((b / (1024 * 1024)) * 10) / 10).replace('.', ',');

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const id16 = () => crypto.randomBytes(8).toString('hex');
const no = (status, motivo, mensaje) => ({ ok: false, status, motivo, mensaje });
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const clon = (o) => JSON.parse(JSON.stringify(o));

export function dirTaller(env = process.env) {
  return env.LAGRANGE_TALLER_DIR ? path.resolve(env.LAGRANGE_TALLER_DIR) : path.join(os.homedir(), '.claude', 'lagrange-taller');
}

/** El nombre de un archivo de `input` como lo escribe ComfyUI («sub/x.png [input]»), sin la marca de tipo. */
const sinMarca = (nombre) => String(nombre).replace(/\s\[(input|output|temp)\]$/, '');

/** Un nombre remoto que se puede pedir por `/view`: relativo, sin `..` ni controles. `{ filename, subfolder }` o `null`. */
export function nombreRemoto(valor, subfolder = '') {
  if (typeof valor !== 'string' || !valor || typeof subfolder !== 'string' || valor.length + subfolder.length > 300 || CONTROLES.test(valor + subfolder)) return null;
  if (/^[\\/]/.test(valor) || /^[\\/]/.test(subfolder)) return null;
  const segmentos = [...subfolder.split(/[\\/]/), ...valor.split(/[\\/]/)].filter((x) => x !== '');
  // Ningún segmento puede ser `..`, `.` ni empezar con una unidad (`C:`).
  if (!segmentos.length || segmentos.some((x) => x === '..' || x === '.' || /^[A-Za-z]:/.test(x) || x.includes(':'))) return null;
  const filename = segmentos.pop();
  return { filename, subfolder: segmentos.join('/') };
}

// FEAT-221 — `cargadoresDe` y `semillaDe` viven en `nodos.js` (los usa también `flujos.js`).
const cargadoresDe = (grafo) => nodosLib.cargadoresDe(grafo);

/**
 * FEAT-219 — Los `LoadImage` de nivel superior de un grafo en formato API: los de un subgrafo tienen ids `<nodo>:<id>` (S0),
 * y los silenciados o puenteados ya no están en el formato API.
 */
const cargadoresDeNivelSuperior = (grafo) => cargadoresDe(grafo).filter(([id]) => !String(id).includes(':'));

const semillaDe = (grafo) => nodosLib.semillaDe(grafo);

/**
 * FEAT-243 S3 — La medida de una ampliación: al doble, o lo que entre en el tope. `null` si no vale la pena.
 * FEAT-246 — `minima`: la escala por debajo de la cual no vale (1,25 en «Ampliar», 1,5 en «Restaurar»).
 */
export function medidaAmpliada(ancho, alto, { minima = ESCALA_AMPLIAR_MINIMA } = {}) {
  const escala = Math.min(ESCALA_AMPLIAR, Math.sqrt(TOPE_AREA_AMPLIAR / (ancho * alto)), TOPE_LADO / Math.max(ancho, alto));
  if (!(escala >= minima)) return null;
  return { ancho: Math.floor(ancho * escala), alto: Math.floor(alto * escala) };
}

/** El prompt si el grafo tiene un solo `CLIPTextEncode` positivo (lo que entra al `positive` de un sampler). */
function promptDe(grafo) {
  const textos = new Set();
  for (const n of Object.values(esObjeto(grafo) ? grafo : {})) {
    if (!esObjeto(n) || !esObjeto(n.inputs) || !Array.isArray(n.inputs.positive)) continue;
    const p = grafo[String(n.inputs.positive[0])];
    if (esObjeto(p) && p.class_type === 'CLIPTextEncode' && esObjeto(p.inputs) && typeof p.inputs.text === 'string') textos.add(p.inputs.text);
  }
  return textos.size === 1 ? [...textos][0].slice(0, 2000) : null;
}

/** Cada `SaveImage` a la carpeta de la sesión, si su prefijo es un texto o no está (un enlace a otro nodo se deja). */
function prefijar(grafo, sesion) {
  for (const n of Object.values(grafo)) {
    if (!esObjeto(n) || n.class_type !== 'SaveImage') continue;
    n.inputs = esObjeto(n.inputs) ? n.inputs : {};
    if (n.inputs.filename_prefix === undefined || typeof n.inputs.filename_prefix === 'string') n.inputs.filename_prefix = `lagrange-taller/${sesion}/img`;
  }
  return grafo;
}

/**
 * Los nombres con que ComfyUI muestra los nodos de una plantilla del plugin (`_meta.title`, que `loadApiJson` respeta): los
 * que hay que tocar y la vista previa de la máscara, que es un control y no el resultado. Se ponen sobre el flujo armado,
 * antes de los marcadores (el marcador dice qué es cada nodo). Un título que ya está no se cambia.
 */
export const TITULO_MASCARA = 'Máscara de la zona (control, no es el resultado)';
const TITULOS = { prompt: 'Prompt', negativo: 'Negativo', zona: 'Zona a retocar: escribí qué parte', instruccion: 'Instrucción: qué cambiar', foto: 'Imagen de base' };
function titular(armado, salidaMascara) {
  const g = clon(armado);
  for (const [id, n] of Object.entries(g)) {
    if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
    let t = id === salidaMascara ? TITULO_MASCARA : null;
    for (const v of Object.values(n.inputs)) {
      const m = !t && typeof v === 'string' && /^\{\{(prompt|negativo|zona|instruccion|foto)\}\}$/.exec(v);
      if (m) t = TITULOS[m[1]];
    }
    if (t && !(esObjeto(n._meta) && n._meta.title)) n._meta = { ...(esObjeto(n._meta) ? n._meta : {}), title: t };
  }
  return g;
}

/** ¿El flujo armado usa ese marcador? (`{{zona}}` sin zona: la máscara sale vacía o al azar). */
const usaMarcador = (armado, k) => JSON.stringify(armado).includes(`{{${k}}}`);

/** La vista previa de la máscara de una plantilla del plugin: no va a la tira (es un control del retoque, no una imagen). */
const esVistaDeMascara = (grafo, nodo) => {
  const n = esObjeto(grafo) && Object.hasOwn(grafo, nodo) ? grafo[nodo] : null;
  return esObjeto(n) && n.class_type === 'PreviewImage' && esObjeto(n._meta) && n._meta.title === TITULO_MASCARA;
};

/** Reemplaza un nombre de `input` en todos los nodos que lo cargan. */
function renombrar(grafo, viejo, nuevo) {
  for (const n of Object.values(grafo)) if (esObjeto(n) && esObjeto(n.inputs) && n.inputs.image === viejo) n.inputs.image = nuevo;
}

/** El error de una entrada del historial, filtrado: el id del nodo y la clase. */
function errorDe(entrada) {
  const m = entrada && entrada.status && Array.isArray(entrada.status.messages) ? entrada.status.messages : [];
  const e = m.find((x) => Array.isArray(x) && x[0] === 'execution_error' && esObjeto(x[1]));
  return {
    nodo: e ? String(e[1].node_id ?? '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 40) : null,
    clase: e ? String(e[1].node_type || '').replace(/[^A-Za-z0-9_ ]/g, '').slice(0, 40) : null,
    mensaje: 'ComfyUI falló al correr el flujo.'
  };
}

/** 2.25.1 — Lo que el taller espera el catálogo de ComfyUI cuando no está en la caché. */
const TOPE_CATALOGO_MS = 8000;

function leerJsonSeguro(ruta) {
  try { const v = JSON.parse(fs.readFileSync(ruta, 'utf8')); return esObjeto(v) ? v : null; } catch { return null; }
}

/**
 * Crea el taller. Se inyecta: `leerConfig()` (la sección `imagenes`), `proceso` (el de ComfyUI: `comprobar`, `levantar`, `estado`,
 * `anotarUso`), `dirAdjuntos()`, `cola` (`podar`, `invalidarMapas`, `referenciaDe`), `alCambiar(clave)` (imágenes de un alma), `publicar(tema,
 * tipo, datos)` (los eventos de la v2), `fetchImpl`, `log`, `env`, `ahora`, `dir` y los tiempos en los tests.
 *
 * El catálogo de ComfyUI: `catalogoDe(url)` lo mira en la caché (sin pedir nada) y `pedirCatalogo(url)` lo pide si no está
 * (el daemon le pasa `catalogo.catalogoDe`; sin él, solo la caché). El pedido tiene su tope (`tiempos.catalogo`, 8 s): la
 * terminal espera 10 s la lista de plantillas.
 */
export function crearTaller({
  leerConfig, proceso = null, dirAdjuntos = () => null, cola = null, alCambiar = () => {}, publicar = () => {}, fetchImpl = (...a) => globalThis.fetch(...a),
  log = () => {}, env = process.env, ahora = () => new Date(), dir = dirTaller(env), catalogoDe = (url) => catalogos.enCache(url), pedirCatalogo = null, tiempos = {}, topes = {}
}) {
  const T = { vuelta: 2000, senal: SENAL_MS, uso: USO_MS, levantar: ESPERA_LEVANTAR_MS, disco: DISCO_MS, catalogo: TOPE_CATALOGO_MS, ...tiempos };
  const dirSesiones = path.join(dir, 'sesiones');
  const dirPlantillas = path.join(dir, 'plantillas');
  const dirPreparados = path.join(dir, 'preparados');
  const dirDisposiciones = path.join(dir, 'disposiciones');
  const TP = Number.isInteger(topes.propia) && topes.propia > 0 ? topes.propia : TOPE_PROPIA;
  // FEAT-219 — Las carpetas, los usos y la última imagen de cada entrada de la biblioteca.
  const biblio = crearBiblioteca({ dir, log, refValida: (o) => refValida(o) });
  const sesiones = new Map();
  const fallos = new Map();
  const rutaFallos = path.join(dir, 'preparados', 'fallos.json');
  try { const f = JSON.parse(fs.readFileSync(rutaFallos, 'utf8')); if (Array.isArray(f)) for (const [k, v] of f.slice(-TOPE_FALLOS)) if (typeof k === 'string' && esObjeto(v)) fallos.set(k, v); } catch {}
  const ms = () => ahora().getTime();
  let reloj = null;
  let relojBarrido = null;
  let enVuelta = false;
  let primera = true;
  let siguienteEn = 0;
  let fallosSeguidos = 0;
  let sinComfy = false;
  let ultimoUso = 0;
  let ultimoDisco = 0;

  const base = (config) => String(config.comfyui.url || ajustes.URL_COMFYUI).replace(/\/+$/, '');
  const pedir = (config, ruta, opciones = {}) => fetchImpl(`${base(config)}${ruta}`, { ...opciones, signal: opciones.signal ? AbortSignal.any([opciones.signal, AbortSignal.timeout(PEDIDO_MS)]) : AbortSignal.timeout(PEDIDO_MS) });
  const jsonDe = (config) => async (ruta, opciones = {}) => {
    const r = await pedir(config, ruta, opciones);
    if (!r.ok) throw Object.assign(new Error(`ComfyUI ${r.status}`), { status: r.status });
    return r.json();
  };

  // ---------------------------------------------------------------- Lo guardado.
  const dirDe = (id) => path.join(dirSesiones, id);
  function guardar(s) {
    fs.mkdirSync(dirDe(s.id), { recursive: true });
    archivos.escribirAtomico(path.join(dirDe(s.id), 'sesion.json'), `${JSON.stringify(s)}\n`);
  }
  /**
   * FEAT-219 — El workflow de una sesión (§3.4): `workflow.json` dentro de su carpeta, escrito una vez al abrir. Así el
   * `rmSync` de `barrer` lo borra con ella, y `sesion.json` (que se reescribe en cada `:sigue`) no lo lleva.
   */
  const rutaWorkflow = (id) => path.join(dirDe(id), 'workflow.json');
  function escribirWorkflow(id, w) {
    fs.mkdirSync(dirDe(id), { recursive: true });
    archivos.escribirAtomico(rutaWorkflow(id), `${JSON.stringify(w)}\n`);
  }
  function workflowDeSesion(s) {
    const w = s && s.conWorkflow ? disposicionLib.leerJsonHasta(rutaWorkflow(s.id), TOPE_WORKFLOW_LEIDO) : null;
    return w && workflowLib.formaDeWorkflow(w).ok ? w : null;
  }

  /** Un archivo de la sesión, por su nombre local (generado por nosotros), solo si queda adentro de su carpeta. */
  function rutaLocal(s, nombre) {
    if (typeof nombre !== 'string' || !RE_LOCAL.test(nombre) && !/^g-[a-z0-9]{16}\.json$/.test(nombre)) return null;
    try { fs.mkdirSync(dirDe(s.id), { recursive: true }); } catch {}
    return indice.rutaDentroDe(dirDe(s.id), path.join(dirDe(s.id), nombre));
  }

  /** FEAT-218 — El modelo de una sesión: un nombre de archivo de hasta 200, o `null`. */
  const modeloValido = (m) => (typeof m === 'string' && m && perfilesLib.formaDeArchivo(m) === null ? m.trim() : null);

  function cargar() {
    let nombres = [];
    try { nombres = fs.readdirSync(dirSesiones); } catch { return; }
    for (const id of nombres) {
      if (!RE_SESION.test(id) && !RE_VENTANA.test(id)) continue;
      const s = leerJsonSeguro(path.join(dirDe(id), 'sesion.json'));
      if (s && s.id === id && esObjeto(s.imagenes) && RE_VENTANA.test(String(s.ventana))) sesiones.set(id, { ...s, clave: disposicionLib.validarClave(s.clave), modelo: modeloValido(s.modelo), modeloAuto: s.modeloAuto === true,
        // FEAT-219 — La clave de la biblioteca (el id de la fila, no `clave`), y si tiene workflow aparte.
        biblioteca: claveDeBiblioteca(s.biblioteca) ? s.biblioteca : null, conWorkflow: s.conWorkflow === true, sinGuardar: s.sinGuardar === true, enCurso: [] });
    }
  }

  // ---------------------------------------------------------------- Helpers de las almas.
  const almaExiste = (alma) => typeof alma === 'string' && almasRutas.CLAVE_VALIDA.test(alma) && indice.claves(env).includes(alma);
  const refValida = (o) => esObjeto(o) && typeof o.alma === 'string' && almasRutas.CLAVE_VALIDA.test(o.alma) && typeof o.tareaId === 'string' && indice.RE_TAREA.test(o.tareaId)
    && Number.isInteger(o.n) && o.n >= 1 && o.n <= 99 && Number.isInteger(o.intento) && o.intento >= 1;

  /** Una foto de base que existe, en sus carpetas o en la de adjuntos (como la cola), y de hasta 20 MB: `{ ok, ruta }` o un error. */
  function fotoDe(ruta, perdida) {
    const r = typeof ruta === 'string' ? indice.fotoPermitida(ruta, { dirAdjuntos: dirAdjuntos(), env }) : null;
    let st = null;
    try { st = r ? fs.statSync(r) : null; } catch {}
    if (!st || !st.isFile()) return no(409, 'base-perdida', perdida);
    if (st.size > TOPE_BYTES) return no(413, 'grande', 'La imagen de base pesa más de 20 MB.');
    return { ok: true, ruta: r };
  }

  /**
   * FEAT-246 (D2) — La forma de una foto del disco, sin leerla: absoluta, de esta máquina, sin `..`, JPG, PNG o WebP, y fuera de
   * `permissions.deny_paths` (la ruta; la real se mira al leer). Sin la política (la config no se pudo leer y no la trae), no se
   * abre: la forma nueva no lee el disco sin ella. `{ ok, ruta, denegada }` o un error.
   */
  function formaDeArchivo(a, config) {
    if (!esObjeto(a) || Object.keys(a).some((k) => k !== 'ruta')) return no(400, 'archivo', 'El archivo tiene que ser { ruta }.');
    const r = typeof a.ruta === 'string' ? a.ruta.trim() : '';
    if (!r || r.length > 500 || CONTROLES.test(r)) return no(400, 'archivo', 'Falta la ruta de la foto.');
    if (/^[\\/]{2}/.test(r)) return no(400, 'archivo', 'La foto tiene que estar en esta máquina.');
    if (r.split(/[\\/]/).includes('..')) return no(400, 'archivo', 'La ruta no puede tener «..».');
    if (!path.isAbsolute(r)) return no(400, 'archivo', 'La ruta tiene que ser absoluta.');
    if (!/\.(jpe?g|png|webp)$/i.test(r)) return no(400, 'archivo', 'La foto tiene que ser JPG, PNG o WebP.');
    const deny = config[flujosLib.DENY];
    if (!Array.isArray(deny)) return no(409, 'archivo', 'No se pudo leer la política de lectura (deny_paths): no se abre una foto del disco.');
    const denegada = globRutas.crearMatcher(deny, { absolutas: true });
    if (denegada(r)) return no(403, 'archivo', 'Esa ruta está en deny_paths.');
    return { ok: true, ruta: path.resolve(r), denegada };
  }

  /**
   * FEAT-246 (D2) — Lee una foto del disco, sin frenar el event loop: la ruta real (fuera de `deny_paths` y de esta máquina),
   * abierta una vez y leída por ese descriptor, que tiene que ser el mismo archivo que la ruta real (no un enlace cambiado en el
   * medio). Hasta 20 MB, y una imagen JPEG, PNG o WebP que se pueda medir. `{ ok, bytes, formato, ancho, alto }` o un error.
   */
  async function leerArchivo(forma) {
    let real;
    try { real = await fs.promises.realpath(forma.ruta); } catch { return no(404, 'archivo', 'No encontré esa foto.'); }
    if (/^[\\/]{2}/.test(real)) return no(400, 'archivo', 'La foto tiene que estar en esta máquina.');
    if (forma.denegada(real)) return no(403, 'archivo', 'Esa ruta está en deny_paths.');
    let fh = null;
    try {
      fh = await fs.promises.open(real, 'r');
      const st = await fh.stat({ bigint: true });
      const ls = await fs.promises.lstat(real, { bigint: true });
      if (!st.isFile() || ls.isSymbolicLink() || !enDisco.mismoEnDisco(st, ls)) return no(409, 'archivo', 'Esa foto cambió mientras se abría: probá de nuevo.');
      if (st.size > TOPE_BYTES) return no(413, 'grande', 'La foto pesa más de 20 MB.');
      const largo = Number(st.size);
      const buf = Buffer.alloc(largo);
      let leidos = 0;
      while (leidos < largo) {
        const { bytesRead } = await fh.read(buf, leidos, largo - leidos, leidos);
        if (!bytesRead) break;
        leidos += bytesRead;
      }
      const bytes = buf.subarray(0, leidos);
      const formato = formatoLib.formatoDeImagen(bytes);
      const dim = formato ? formatoLib.dimensionesDeImagen(bytes, formato) : null;
      if (!formato || !dim || !(dim.width > 0) || !(dim.height > 0)) return no(400, 'archivo', 'No es una imagen JPEG, PNG o WebP que se pueda medir.');
      return { ok: true, bytes, formato, ancho: dim.width, alto: dim.height };
    } catch {
      return no(404, 'archivo', 'No se pudo leer esa foto.');
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  /** FEAT-246 — Las medidas de una base: las del índice o, si faltan, las del archivo. `{ ancho, alto }` o `null`. */
  function medidasDeBase(b) {
    if (b.e && Number.isInteger(b.e.ancho) && Number.isInteger(b.e.alto) && b.e.ancho > 0 && b.e.alto > 0) return { ancho: b.e.ancho, alto: b.e.alto };
    try {
      const buf = fs.readFileSync(b.ruta);
      const f = formatoLib.formatoDeImagen(buf);
      const d = f ? formatoLib.dimensionesDeImagen(buf, f) : null;
      return d && d.width > 0 && d.height > 0 ? { ancho: d.width, alto: d.height } : null;
    } catch { return null; }
  }

  /**
   * FEAT-246 (D5) — Si la base es chica para restaurarla (lado corto bajo `taller.restaurar_umbral_px`; 0 = nunca): el aviso de la
   * barra. Abrir no genera nada: con el aviso, el usuario decide si corre el grafo. `null` si no es chica.
   */
  function avisoDeChica(config, m) {
    const u = config.taller && Number.isInteger(config.taller.restaurar_umbral_px) ? config.taller.restaurar_umbral_px : 200;
    if (!u || !m || Math.min(m.ancho, m.alto) >= u) return null;
    return `Esta foto mide ${m.ancho}×${m.alto}. A este tamaño no hay detalle para restaurar: las caras se reinventan y pueden cambiar la persona, el género o la edad. Lo que te quedes va a quedar marcado como recreación.`;
  }

  /** Las medidas del perfil para una base: las de su proporción, o la más cercana a sus medidas; si no, 1:1. */
  function medidasParaBase(perfil, e) {
    const med = (perfil && perfil.medidas) || {};
    if (e && med[e.proporcion]) return med[e.proporcion];
    if (e && Number.isInteger(e.ancho) && Number.isInteger(e.alto) && e.ancho > 0 && e.alto > 0) {
      let mejor = null;
      let dif = Infinity;
      for (const [clave, m] of Object.entries(med)) {
        if (!Array.isArray(m) || !(m[0] > 0 && m[1] > 0)) continue;
        const d = Math.abs(Math.log(m[0] / m[1]) - Math.log(e.ancho / e.alto));
        if (d < dif) { dif = d; mejor = clave; }
      }
      if (mejor) return med[mejor];
    }
    return med['1:1'] || [1024, 1024];
  }

  /** La imagen de una referencia de la galería: `{ ok, e, ruta }` o un error. */
  function imagenDe(ref) {
    if (!refValida(ref)) return no(400, 'referencia', 'La imagen tiene que ser { alma, tareaId, n, intento }.');
    const e = indice.leer(ref.alma, ref.tareaId, ref.n, env);
    const ruta = e && e.lista ? indice.archivoDe(ref.alma, e, env) : null;
    if (!ruta || !fs.existsSync(ruta)) return no(404, 'no-existe', 'Esa imagen ya no está.');
    if ((e.intento || 1) !== ref.intento) return no(409, 'cambio', 'Esa imagen cambió: hay un intento más nuevo.');
    try { if (fs.statSync(ruta).size > TOPE_BYTES) return no(413, 'grande', 'La imagen pesa más de 20 MB.'); } catch { return no(404, 'no-existe', 'Esa imagen ya no está.'); }
    return { ok: true, e, ruta };
  }

  /** Los LoRAs de una imagen vieja, por su clave en los de ComfyUI (los que ya no están se saltean). */
  function lorasPorClave(config, usadas, modelo = null) {
    const todos = Array.isArray(config.comfyui.loras) ? config.comfyui.loras : [];
    return (Array.isArray(usadas) ? usadas : []).map((u) => {
      const l = todos.find((x) => x && x.clave === (u && u.clave));
      if (!l) return null;
      // FEAT-218 — Una LoRA que ya no va con este modelo se saltea.
      if (!casosLib.loraVaCon(l, modelo)) { log(`[taller] El LoRA "${l.clave}" no va con ${String(modelo).slice(0, 80)}; se saltea.`); return null; }
      // FEAT-220 — Con su palabra clave de ahora.
      return casosLib.conPalabra({ clave: l.clave, archivo: l.archivo, fuerza: Number.isFinite(u.fuerza) ? u.fuerza : l.fuerza }, l.palabra);
    }).filter(Boolean);
  }

  /**
   * FEAT-220 — Los LoRAs de un preparado con la palabra clave de ahora: la de la LoRA de los ajustes con la misma clave y
   * archivo, si está; si no, la que guardó el preparado (o ninguna). Ninguna LoRA se saltea acá.
   */
  function lorasDelPreparado(config, loras) {
    const todos = Array.isArray(config.comfyui.loras) ? config.comfyui.loras : [];
    return (Array.isArray(loras) ? loras : []).filter((l) => l && typeof l === 'object').map((l) => {
      const vigente = todos.find((x) => x && x.clave === l.clave && perfilesLib.mismoArchivo(x.archivo, l.archivo));
      const { palabra: guardada, ...resto } = l;
      return casosLib.conPalabra(resto, vigente ? vigente.palabra : guardada);
    });
  }

  // ---------------------------------------------------------------- ComfyUI.
  async function asegurarComfy(config) {
    if (!proceso) return no(503, 'sin-comfy', 'ComfyUI no se maneja desde este proceso.');
    let e = await proceso.comprobar(config);
    if (e === 'ok') return { ok: true };
    if (e === 'otro-programa') return no(409, 'otro-programa', 'En esa dirección responde otro programa, no ComfyUI.');
    const a = config.comfyui.arranque || {};
    if (!a.carpeta || !a.automatico) return no(503, 'sin-comfy', 'ComfyUI está apagado.');
    const promesa = proceso.levantar(config);
    if (!promesa) {
      let est = null;
      try { est = await proceso.estado(config); } catch {}
      return no(503, 'sin-comfy', (est && est.mensaje) || 'Ahora no se puede levantar ComfyUI.');
    }
    await Promise.race([Promise.resolve(promesa).catch(() => null), dormir(Math.min(T.levantar, (a.espera_s || 120) * 1000))]);
    e = await proceso.comprobar(config);
    return e === 'ok' ? { ok: true } : no(503, 'levantando', 'Levantando ComfyUI…');
  }

  /** Los ids del historial, o `null` si no se pudo leer (que no es lo mismo que un historial vacío). */
  async function idsDelHistorial(config, cuantos) {
    try { const h = await jsonDe(config)(`/history?max_items=${cuantos}`); return esObjeto(h) ? Object.keys(h).slice(-TOPE_VISTOS) : null; } catch { return null; }
  }

  // ---------------------------------------------------------------- Armar lo que se abre.
  /**
   * `{ ok, grafo | (armado, datos), base, archivos, baseEnPropia, externoBase, origen, caso, etiqueta, aviso }` o un error.
   */
  /** 2.25.1 — El catálogo de la caché o, si no está, pedido (hasta `T.catalogo`). Nunca lanza: sin respuesta, `null`. */
  async function catalogoVigente(url) {
    const enCache = catalogoDe(url);
    if (enCache || typeof pedirCatalogo !== 'function') return enCache || null;
    let reloj = null;
    const tope = new Promise((ok) => { reloj = setTimeout(() => ok(null), T.catalogo); });
    try {
      const pedido = Promise.resolve().then(() => pedirCatalogo(url)).catch(() => null);
      return (await Promise.race([pedido, tope])) || null;
    } finally { clearTimeout(reloj); }
  }

  function armar(c, config, catalogo = catalogoDe(config.comfyui.url), extra = {}) {
    if (c.desde !== undefined) return armarDesde(c.desde, config, catalogo);
    if (c.plantilla !== undefined) return armarPlantilla(c, config, catalogo, extra);
    return armarPreparado(c.preparado, config, catalogo);
  }

  function armarDesde(ref, config, catalogo) {
    const im = imagenDe(ref);
    if (!im.ok) return im;
    const e = im.e;
    const externoBase = indice.esExterna(e);
    const origen = { tipo: 'desde', alma: ref.alma, tareaId: ref.tareaId, n: ref.n, num: Number.isInteger(e.num) ? e.num : null };
    const etiqueta = `${NOMBRE_CASO[e.caso] || 'imagen'} de ${ref.alma}${origen.num ? ` #${origen.num}` : ''}`;
    // Una del taller vuelve con su grafo guardado, tal cual.
    if (typeof e.flujo === 'string') {
      const dirF = indice.rutaDentroDe(indice.dirImagenes(ref.alma, env), e.flujo);
      const grafo = dirF ? leerJsonSeguro(path.join(dirF, 'grafo.json')) : null;
      if (!grafo || !flujosLib.formaDeGrafo(grafo).ok) return no(409, 'sin-flujo', 'El flujo guardado de esa imagen ya no está.');
      const man = (dirF && leerJsonSeguro(path.join(dirF, 'archivos.json'))) || {};
      const lista = [];
      let falta = Boolean(e.incompleto);
      for (const [orig, local] of Object.entries(man)) {
        const ruta = typeof local === 'string' && RE_LOCAL.test(local) ? indice.rutaDentroDe(dirF, path.join(dirF, local)) : null;
        if (ruta && fs.existsSync(ruta)) lista.push({ orig, ruta }); else falta = true;
      }
      return { ok: true, grafo, archivos: lista, externoBase, origen, caso: e.caso || null, etiqueta, aviso: falta ? 'Faltó un archivo del flujo (la máscara o la base): revisá los LoadImage.' : null, clave: null };
    }
    const perfil = typeof e.perfil === 'string' ? perfilesLib.perfil(config, e.perfil) : null;
    if (!perfil || (e.proveedor && e.proveedor !== 'comfyui')) return no(409, 'sin-flujo', 'Esa imagen no la hizo ComfyUI: abrila como base de una variación.');
    const caso = CASOS.includes(e.caso) ? e.caso : e.fotoRuta ? 'variacion' : 'nueva';
    let baseRuta = null;
    if (caso !== 'nueva') {
      const f = fotoDe(e.fotoRuta, 'La imagen de la que partió ya no está.');
      if (!f.ok) return f;
      baseRuta = f.ruta;
    }
    const [ancho, alto] = Number.isInteger(e.ancho) && Number.isInteger(e.alto) ? [e.ancho, e.alto] : (perfil.medidas && perfil.medidas[e.proporcion]) || [1024, 1024];
    const modelo = e.modelo || casosLib.modeloDeCaso(config, caso);
    // FEAT-284 (D12) — Con Turbo si así se hizo, diga lo que diga el interruptor ahora.
    const turbo = e.turbo === true ? turbos.turboDe({ imagenes: config, perfil, modelo, catalogo, caso, prendido: true }) : null;
    const p = armarPedido({
      seccion: config, caso, modelo, perfil, catalogo, log, turbo, loras: lorasPorClave(config, e.lorasUsadas, modelo),
      pedido: { prompt: e.prompt || '', negativo: e.negativo || '', ancho, alto, semilla: Number.isInteger(e.semilla) ? e.semilla : undefined, fuerza: e.fuerza ?? null, zona: e.zona || '', instruccion: e.instruccion || '' }
    });
    if (!p.ok) return no(409, 'sin-flujo', `No se pudo armar su flujo${p.detalle ? ` (${p.detalle})` : ''}.`);
    const unets = catalogo ? [...(catalogo.checkpoints || []), ...(catalogo.unets || [])] : [];
    const aviso = [
      unets.length && modelo && !perfilesLib.enLista(unets, modelo) ? `ComfyUI ya no tiene el modelo con que se hizo (${modelo}): elegí otro en el nodo que lo carga.` : '',
      e.turbo === true && !p.turbo ? 'Se hizo con Turbo y ahora no se puede: abre con los pasos del perfil.' : ''
    ].filter(Boolean).join(' ') || null;
    return { ok: true, armado: p.armado, datos: p.datos, mascara: (p.resuelto && p.resuelto.salidaMascara) || null, base: baseRuta, externoBase, origen, caso, etiqueta, aviso, clave: disposicionLib.claveDeResuelto(p.resuelto), modelo };
  }

  /** FEAT-243 S3 — La escena de una imagen (`{ prompt, cambios, num, negativo }`), con la regla de la cola; o `null`. */
  const referenciaDe = (alma, e) => { try { return (cola && cola.referenciaDe && cola.referenciaDe(alma, e)) || null; } catch { return null; } };
  /** FEAT-243 S3 (D18) — El alma de la base, para el `origen`: los números son por alma. */
  const almaDe = (b) => (b.alma ? { alma: b.alma } : {});
  /** Lo que se le cambió a la base después del prompt con que abre: son instrucciones, no van al prompt. Sin el número si es de otra alma. */
  function avisoDeCambios(ref, mismaAlma) {
    if (!ref || !ref.cambios.length) return null;
    const que = ref.cambios.join('; ');
    return `El prompt es el de ${ref.num && mismaAlma ? `la #${ref.num}` : 'la original'}. Después se le cambió: ${que.length > TOPE_CAMBIOS ? `${que.slice(0, TOPE_CAMBIOS).replace(/\s+\S*$/, '').replace(/[,;:.\s]+$/, '')}…` : que.replace(/[.\s]+$/, '')}. Ajustalo.`;
  }

  /** `extra.archivo` (FEAT-246): la copia en la sesión de una foto del disco, `{ ruta, ancho, alto }`, en lugar de `c.base`. */
  function armarPlantilla(c, config, catalogo, extra = {}) {
    const id = String(c.plantilla);
    const conBase = () => {
      if (extra.archivo) return { ok: true, ruta: extra.archivo.ruta, externo: true, num: null, e: { ancho: extra.archivo.ancho, alto: extra.archivo.alto }, deArchivo: true };
      if (c.base === undefined) return no(400, 'base', 'Esta plantilla parte de una imagen: falta base.');
      const im = imagenDe(c.base);
      return im.ok ? { ok: true, ruta: im.ruta, externo: indice.esExterna(im.e), num: Number.isInteger(im.e.num) ? im.e.num : null, alma: c.base.alma, e: im.e } : im;
    };
    let m = /^plugin:(nueva|variacion|retoque|edicion)$/.exec(id);
    if (m) {
      const caso = m[1];
      if (!catalogo) return no(409, 'no-disponible', 'ComfyUI no respondió: probá de nuevo en un momento.');
      const est = casosLib.estadoComfyui(config, caso, catalogo);
      if (!est.puede) return no(409, 'no-disponible', `No se puede: ${est.motivo || 'falta algo'}.`);
      const b = caso === 'nueva' ? { ok: true, ruta: null, externo: false, num: null } : conBase();
      if (!b.ok) return b;
      const [ancho, alto] = caso === 'nueva' ? est.perfil.medidas['1:1'] : medidasParaBase(est.perfil, b.e);
      // FEAT-243 S3 (D17) — «Variación» abre con el prompt de la escena de la base, como «Variar esta».
      const ref = caso === 'variacion' ? referenciaDe(c.base.alma, b.e) : null;
      const p = armarPedido({ seccion: config, caso, modelo: est.modelo, perfil: est.perfil, catalogo, log, turbo: est.turbo, loras: casosLib.lorasDe(config, est.perfil.plantillas, est.modelo), pedido: { prompt: ref ? ref.prompt : '', negativo: ref ? ref.negativo : '', ancho, alto, zona: '', instruccion: '' } });
      if (!p.ok) return no(409, 'no-disponible', 'No se pudo armar la plantilla.');
      return { ok: true, armado: p.armado, datos: p.datos, mascara: (p.resuelto && p.resuelto.salidaMascara) || null, base: b.ruta, externoBase: b.externo, origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso, etiqueta: NOMBRE_CASO[caso], aviso: avisoDeCambios(ref, b.alma === c.alma), clave: disposicionLib.claveDeResuelto(p.resuelto), modelo: est.modelo };
    }
    if (id === 'plugin:retoque-a-mano') {
      if (!catalogo) return no(409, 'no-disponible', 'ComfyUI no respondió: probá de nuevo en un momento.');
      const fila = filaRetoqueAMano(config, catalogo);
      if (!fila.disponible) return no(409, 'no-disponible', `No se puede: ${fila.motivo}.`);
      const b = conBase();
      if (!b.ok) return b;
      const est = casosLib.estadoComfyui(config, 'variacion', catalogo);
      const [ancho, alto] = medidasParaBase(est.perfil, b.e);
      const p = armarPedido({ seccion: config, plantilla: 'retoque-a-mano', modelo: est.modelo, perfil: est.perfil, catalogo, log, pedido: { prompt: '', negativo: '', ancho, alto, fuerza: est.perfil.muestreo.fuerzaRetoque } });
      if (!p.ok) return no(409, 'no-disponible', 'No se pudo armar la plantilla.');
      return { ok: true, armado: p.armado, datos: p.datos, mascara: (p.resuelto && p.resuelto.salidaMascara) || null, base: b.ruta, externoBase: b.externo, origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso: 'retoque', etiqueta: 'retoque a mano', aviso: null, clave: disposicionLib.claveDeResuelto(p.resuelto), modelo: est.modelo };
    }
    // FEAT-243 S3 (D16) — «Ampliar»: sin perfil y sin prompt. Al quedársela, lleva lo que dice la escena de su base.
    if (id === 'plugin:ampliar') {
      if (!catalogo) return no(409, 'no-disponible', 'ComfyUI no respondió: probá de nuevo en un momento.');
      const b = conBase();
      if (!b.ok) return b;
      const est = estadoAmpliar(config, catalogo, b.e);
      if (est.motivo) return no(409, 'no-disponible', `No se puede: ${est.motivo}.`);
      let real = Number.isInteger(b.e.ancho) && Number.isInteger(b.e.alto) && b.e.ancho > 0 && b.e.alto > 0 ? b.e : null;
      if (!real) { try { real = medidasDe(fs.readFileSync(b.ruta)); } catch { return no(404, 'no-existe', 'Esa imagen ya no está.'); } }
      if (!real) return no(409, 'no-disponible', 'No se puede: no se sabe el tamaño de esa imagen.');
      const m2 = medidaAmpliada(real.ancho, real.alto);
      if (!m2) return no(409, 'grande', 'No se puede: ya es grande. Ampliada, no llega a 1,25 veces sin pasar los 12,6 MP que entran en los 20 MB que se pueden guardar.');
      return {
        ok: true, armado: flujosLib.plantillaAmpliar(), datos: { hires_modelo: est.modelo, hires_ancho: m2.ancho, hires_alto: m2.alto }, mascara: null, base: b.ruta, externoBase: b.externo,
        origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso: null, etiqueta: 'ampliar', aviso: null, clave: disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_AMPLIAR}`), modelo: null,
        ampliada: { prompt: String(b.e.prompt || ''), negativo: String(b.e.negativo || ''), referencia: referenciaDe(c.base.alma, b.e) }
      };
    }
    // FEAT-246 (D3) — «Restaurar → Fiel»: SeedVR2, al doble (1,5 como mínimo). Al quedársela lleva lo que dice la escena de su base,
    // como una ampliada; de una foto del disco no hay escena.
    if (id === 'plugin:restaurar') {
      if (!catalogo) return no(409, 'no-disponible', 'ComfyUI no respondió: probá de nuevo en un momento.');
      const b = conBase();
      if (!b.ok) return b;
      const est = estadoRestaurar(catalogo);
      if (est.motivo) return no(409, 'no-disponible', `No se puede: ${est.motivo}.`);
      const real = medidasDeBase(b);
      if (!real) return no(409, 'no-disponible', 'No se puede: no se sabe el tamaño de esa imagen.');
      const m2 = medidaAmpliada(real.ancho, real.alto, { minima: ESCALA_RESTAURAR_MINIMA });
      if (!m2) return no(409, 'grande', 'No se puede: ya es grande para restaurarla fiel. Tiene que salir al menos a 1,5 veces, y pasaría de los 12,6 MP que entran en los 20 MB que se pueden guardar.');
      const aviso = avisoDeChica(config, real);
      return {
        ok: true, armado: flujosLib.plantillaRestaurar(), datos: { hires_ancho: m2.ancho, hires_alto: m2.alto }, mascara: null, base: b.ruta, externoBase: b.externo,
        origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso: null, etiqueta: 'restaurar', aviso, clave: disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_RESTAURAR}`), modelo: null,
        recreacion: Boolean(aviso), deArchivo: Boolean(b.deArchivo),
        ampliada: b.deArchivo ? { prompt: '', negativo: '', referencia: null } : { prompt: String(b.e.prompt || ''), negativo: String(b.e.negativo || ''), referencia: referenciaDe(c.base.alma, b.e) }
      };
    }
    // FEAT-246 (D4) — «Restaurar → Reparar defectos»: la edición de Qwen-Image 2.1 con la instrucción de S0, aunque el modelo de
    // edición elegido sea otro. Sale en ~1 MP.
    if (id === 'plugin:reparar') {
      if (!catalogo) return no(409, 'no-disponible', 'ComfyUI no respondió: probá de nuevo en un momento.');
      const b = conBase();
      if (!b.ok) return b;
      const est = estadoReparar(config, catalogo);
      if (est.motivo) return no(409, 'no-disponible', `No se puede: ${est.motivo}.`);
      const real = medidasDeBase(b);
      const deChica = avisoDeChica(config, real);
      const grande = real && real.ancho * real.alto > AREA_REPARAR ? 'Reparar la deja en ~1 MP. Si la querés grande, después pasala por Restaurar → Fiel.' : null;
      const mu = est.perfil.muestreo || {};
      const datos = {
        ...casosLib.comoLosLista(casosLib.valoresDeCarga(est.modelo, est.perfil), catalogo),
        // FEAT-284 (D11) — Los del perfil; con Turbo, `ponerTurbo` pone los suyos y el LoRA.
        pasos: Number.isInteger(mu.pasos) ? mu.pasos : 35, cfg: Number.isFinite(mu.cfg) ? mu.cfg : 5, sampler: mu.sampler || 'er_sde', scheduler: mu.scheduler || 'simple',
        semilla: crypto.randomInt(1, 2 ** 31), negativo: '', instruccion: INSTRUCCION_REPARAR
      };
      const turbo = turbos.turboDe({ imagenes: config, perfil: est.perfil, modelo: est.modelo, catalogo, caso: 'reparar' });
      turbos.ponerTurbo(datos, turbo);
      return {
        ok: true, armado: flujosLib.puentear(flujosLib.plantillaReparar(), flujosLib.HUECOS_REPARAR, turbo ? 1 : 0), datos, mascara: null, base: b.ruta, externoBase: b.externo,
        origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso: 'edicion', etiqueta: 'reparar', aviso: [deChica, grande].filter(Boolean).join(' ') || null,
        clave: disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_REPARAR}`), modelo: est.modelo, recreacion: Boolean(deChica), deArchivo: Boolean(b.deArchivo), instruccion: INSTRUCCION_REPARAR
      };
    }
    m = /^propia:([a-z0-9]{16})$/.exec(id);
    if (m) {
      const o = leerPropia(m[1]);
      if (!o || !esObjeto(o.grafo) || !flujosLib.formaDeGrafo(o.grafo).ok) return no(404, 'no-existe', 'Esa plantilla ya no está.');
      // FEAT-219 — Con su workflow guardado abre igual que se guardó. Uno que no vale (editado a mano, de otra versión) se deja.
      const conWf = o.workflow !== undefined && workflowLib.formaDeWorkflow(o.workflow).ok;
      const aviso = o.workflow !== undefined && !conWf ? 'La plantilla abrió sin su workflow guardado: no se pudo leer.' : null;
      // Sin workflow, si tiene un LoadImage la lista dice `conBase`: sin base no se abre (cargaría lo que haya quedado en
      // `input`). Con workflow la base es opcional: el LoadImage queda con su imagen, que es parte del flujo (§3.2).
      if (!conWf && c.base === undefined && cargadoresDe(o.grafo).length) return no(400, 'base', 'Esta plantilla parte de una imagen: falta base.');
      let b = { ok: true, ruta: null, num: null };
      if (c.base !== undefined) b = conBase();
      if (!b.ok) return b;
      // Una plantilla propia puede cargar cualquier cosa: lo que sale de ella cuenta como de afuera.
      return { ok: true, grafo: o.grafo, baseEnPropia: b.ruta, baseNivelSuperior: conWf, workflow: conWf ? o.workflow : null, externoBase: true, origen: { tipo: 'plantilla', plantilla: id, num: b.num, ...almaDe(b) }, caso: null, etiqueta: String(o.nombre || 'plantilla').slice(0, 80), aviso, clave: `propia:${m[1]}` };
    }
    return no(400, 'plantilla', 'No es una plantilla.');
  }

  function armarPreparado(id, config, catalogo) {
    if (typeof id !== 'string' || !RE_PREPARADO.test(id)) return no(400, 'preparado', 'No es un preparado.');
    const pr = leerJsonSeguro(path.join(dirPreparados, `${id}.json`));
    if (!pr || pr.id !== id || !vigente(pr)) return no(404, 'no-existe', 'Ese preparado ya no está.');
    const perfil = typeof pr.perfil === 'string' ? perfilesLib.perfil(config, pr.perfil) : null;
    if (!perfil) return no(409, 'sin-flujo', 'El perfil de ese preparado ya no está.');
    let baseRuta = null;
    if (pr.base) {
      const f = fotoDe(pr.base.ruta, 'La imagen de la que partía ya no está.');
      if (!f.ok) return f;
      baseRuta = f.ruta;
    }
    const turbo = turbos.turboDe({ imagenes: config, perfil, modelo: pr.modelo, catalogo, caso: pr.caso });
    const p = armarPedido({
      seccion: config, caso: pr.caso, modelo: pr.modelo, perfil, catalogo, log, turbo, loras: lorasDelPreparado(config, pr.loras),
      pedido: { prompt: pr.prompt || '', negativo: pr.negativo || '', ancho: pr.ancho, alto: pr.alto, semilla: Number.isInteger(pr.semilla) ? pr.semilla : undefined, fuerza: pr.fuerza ?? null, zona: pr.zona || '', instruccion: pr.instruccion || '' }
    });
    if (!p.ok) return no(409, 'sin-flujo', 'No se pudo armar el flujo del preparado.');
    return { ok: true, armado: p.armado, datos: p.datos, mascara: (p.resuelto && p.resuelto.salidaMascara) || null, base: baseRuta, externoBase: Boolean(pr.externo), origen: { tipo: 'preparado', tareaId: pr.tareaId, alma: pr.clave }, caso: pr.caso, etiqueta: `${NOMBRE_CASO[pr.caso] || 'imagen'} de ${pr.clave}`, aviso: null, clave: disposicionLib.claveDeResuelto(p.resuelto),
      // FEAT-218 — El modelo del preparado, y si lo eligió el refinador.
      modelo: typeof pr.modelo === 'string' ? pr.modelo : null, modeloAuto: pr.modeloAuto === true };
  }

  /**
   * FEAT-219 — La forma del pedido `workflow` (§3.1), con las comprobaciones baratas: antes de levantar ComfyUI.
   * `{ ok, comfyui }` o `{ ok, contenido, nombre, formato }`, o un error.
   */
  function pedidoDeWorkflow(w) {
    if (!esObjeto(w)) return no(400, 'workflow', 'El workflow tiene que ser { comfyui } o { contenido, nombre, formato }.');
    const hay = ['comfyui', 'contenido'].filter((k) => w[k] !== undefined);
    if (hay.length !== 1) return no(400, 'workflow', 'Va comfyui o contenido, uno solo.');
    if (w.comfyui !== undefined) return workflowLib.rutaWorkflowValida(w.comfyui) ? { ok: true, comfyui: w.comfyui } : no(400, 'workflow', 'Esa ruta de workflows no vale.');
    const nombre = typeof w.nombre === 'string' ? w.nombre.trim() : '';
    if (!nombre || nombre.length > 80 || CONTROLES.test(nombre)) return no(400, 'workflow', 'El nombre tiene que tener de 1 a 80 caracteres.');
    if (!['ui', 'api'].includes(w.formato)) return no(400, 'workflow', 'formato tiene que ser ui o api.');
    const f = w.formato === 'ui' ? workflowLib.formaDeWorkflow(w.contenido) : flujosLib.formaDeGrafo(w.contenido);
    if (!f.ok) return no(400, 'workflow', `Ese archivo no es un workflow de ComfyUI: ${String(f.motivo || '').slice(0, 200)}`);
    return { ok: true, contenido: w.contenido, nombre, formato: w.formato };
  }

  /** ¿Formato UI (con `nodes`) o API (nodos con `class_type`)? `'ui'`, `'api'` o `null`. */
  const formatoDe = (o) => (!esObjeto(o) ? null : Array.isArray(o.nodes) ? 'ui' : Object.values(o).some((n) => esObjeto(n) && typeof n.class_type === 'string') ? 'api' : null);

  /** ¿Un grafo en formato API guarda con un `SaveImage`? La misma regla que `prefijar`, que los prefija a todos. */
  const guardaGrafo = (g) => Object.values(g).some((n) => esObjeto(n) && n.class_type === 'SaveImage');

  /**
   * FEAT-219 — Lo que se abre con la forma `workflow` (§3.1): uno de `workflows/` de ComfyUI (leído con tope, después de
   * levantarlo) o uno suelto. El formato UI va aparte (`workflowUI`, la sesión queda con `grafo: null`); el API abre como un
   * flujo propio.
   */
  async function armarWorkflow(wf, config, catalogo) {
    let { contenido, formato, nombre } = wf;
    let de = 'archivo';
    let biblioteca = null;
    if (wf.comfyui !== undefined) {
      de = 'comfyui';
      biblioteca = `comfyui:${wf.comfyui}`;
      nombre = workflowLib.nombreDeRuta(wf.comfyui).slice(0, 80) || 'workflow';
      let r;
      try { r = await pedir(config, `/api/userdata/${encodeURIComponent(`workflows/${wf.comfyui}`)}`); } catch { return no(503, 'sin-comfy', 'ComfyUI no respondió.'); }
      if (r.status === 403 || r.status === 404) return no(400, 'workflow', 'Ese workflow ya no está en ComfyUI.');
      if (!r.ok) return no(503, 'sin-comfy', `ComfyUI respondió ${r.status}.`);
      let bytes;
      try { bytes = await leerHasta(r, TOPE_WORKFLOW_LEIDO); } catch { return no(503, 'sin-comfy', 'ComfyUI no respondió.'); }
      // Pasado el tope no se parsea.
      if (bytes === null) return no(400, 'workflow', 'Ese workflow pesa más de 2 MB.');
      try { contenido = JSON.parse(bytes.toString('utf8')); } catch { contenido = null; }
      formato = formatoDe(contenido);
      if (!formato) return no(400, 'workflow', 'Ese archivo no es un workflow de ComfyUI.');
      const f = formato === 'ui' ? workflowLib.formaDeWorkflow(contenido) : flujosLib.formaDeGrafo(contenido);
      if (!f.ok) return no(400, 'workflow', `Ese workflow no se puede abrir: ${String(f.motivo || '').slice(0, 200)}`);
    }
    // Los nodos que faltan: con catálogo; sin él no se afirma nada.
    const tipos = formato === 'ui' ? workflowLib.tiposDeWorkflow(contenido) : [...new Set(Object.values(contenido).filter(esObjeto).map((n) => String(n.class_type)))];
    const faltan = catalogo ? tipos.filter((t) => !catalogo.nodos.has(t)).map((t) => t.slice(0, 60)) : [];
    const aviso = faltan.length ? `Faltan nodos de ComfyUI: ${faltan.slice(0, 8).join(', ')}${faltan.length > 8 ? '…' : ''}.` : null;
    const comun = { ok: true, externoBase: true, origen: { tipo: 'workflow', de, nombre }, caso: null, etiqueta: nombre, aviso, clave: null, biblioteca };
    if (formato === 'ui') return { ...comun, workflowUI: contenido, sinGuardar: !workflowLib.guardadoresDeWorkflow(contenido).length };
    return { ...comun, grafo: contenido, archivos: [], sinGuardar: !guardaGrafo(contenido) };
  }

  const vivas = () => [...sesiones.values()].filter((s) => RE_SESION.test(s.id) && s.abierta);

  /**
   * La respuesta de `:abrir`. FEAT-219 — Suma el prefijo de las salidas de la sesión (la terminal lo pone en los `SaveImage`
   * de un workflow) y, si tiene workflow, el workflow: solo acá, no en `estado`.
   */
  const abierta = (s, config) => {
    const r = { ok: true, sesion: s.id, url: base(config), nombre: `Lagrange: ${s.etiqueta}`, grafo: s.grafo, aviso: s.aviso || null, disposicion: disposicionDe(s, config), prefijo: `lagrange-taller/${s.id}/img`, conWorkflow: false };
    const w = workflowDeSesion(s);
    if (w) { r.conWorkflow = true; r.workflow = w; } else if (s.conWorkflow) s.conWorkflow = false; // borrado o corrupto: estado deja de decirlo
    if (s.sinGuardar) r.sinGuardar = true;
    return r;
  };

  /** Hasta 4 abiertas: la que se abre cierra la más vieja sin actividad. */
  function aplicarTope(nueva) {
    const otras = vivas().filter((s) => s !== nueva).sort((x, y) => x.ultimaSenal - y.ultimaSenal);
    while (otras.length >= TOPE_SESIONES) { const vieja = otras.shift(); vieja.abierta = false; guardar(vieja); }
  }

  // Los pedidos en vuelo por `idCliente`: un reintento mientras el primero espera recibe la misma respuesta.
  const enVueloPorCliente = new Map();

  /** `POST /taller:abrir`. */
  function abrir(c = {}) {
    const k = esObjeto(c) && typeof c.idCliente === 'string' && RE_ID_CLIENTE.test(c.idCliente) ? c.idCliente : null;
    if (k && enVueloPorCliente.has(k)) return enVueloPorCliente.get(k);
    const p = abrirUna(c);
    if (!k) return p;
    enVueloPorCliente.set(k, p);
    return p.finally(() => enVueloPorCliente.delete(k));
  }

  async function abrirUna(c = {}) {
    const config = leerConfig();
    if (!config.taller.activo) return no(409, 'apagado', 'El taller está apagado.');
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    if (!RE_VENTANA.test(String(c.ventana || ''))) return no(400, 'ventana', 'Falta la ventana (v- y 16 letras o números).');
    if (c.idCliente !== undefined && !RE_ID_CLIENTE.test(String(c.idCliente))) return no(400, 'idCliente', 'idCliente inválido.');
    const formas = ['desde', 'plantilla', 'preparado', 'reabrir', 'workflow'].filter((k) => c[k] !== undefined);
    if (formas.length !== 1) return no(400, 'forma', 'Va una de desde, plantilla, preparado, workflow o reabrir.');
    if (c.reabrir !== undefined) {
      if (!RE_SESION.test(String(c.reabrir))) return no(400, 'reabrir', 'No es una sesión.');
      const s = sesiones.get(c.reabrir);
      if (!s) return no(404, 'no-existe', 'Esa sesión ya no está.');
      if (!esLoopbackDe(config)) return no(409, 'no-loopback', 'ComfyUI tiene que estar en esta máquina.');
      const listo = await asegurarComfy(config);
      if (!listo.ok) return listo;
      Object.assign(s, { abierta: true, ultimaSenal: ms(), ventana: c.ventana, resto: null });
      aplicarTope(s);
      guardar(s);
      arrancarMirada();
      return abierta(s, config);
    }
    if (!almaExiste(c.alma)) return no(400, 'alma', 'No es un alma de esta máquina.');
    // Las formas baratas, antes de levantar ComfyUI.
    if (c.desde !== undefined && !refValida(c.desde)) return no(400, 'referencia', 'La imagen tiene que ser { alma, tareaId, n, intento }.');
    if (c.base !== undefined && !refValida(c.base)) return no(400, 'referencia', 'La imagen tiene que ser { alma, tareaId, n, intento }.');
    if (c.plantilla !== undefined && !RE_PLANTILLA.test(String(c.plantilla))) return no(400, 'plantilla', 'No es una plantilla.');
    // FEAT-246 (D2) — Una foto del disco en lugar de una de la galería: solo en «Restaurar», y una de las dos.
    let formaArchivo = null;
    if (c.archivo !== undefined) {
      if (!CON_ARCHIVO.includes(String(c.plantilla))) return no(400, 'archivo', 'Solo «Restaurar» abre una foto del disco.');
      if (c.base !== undefined) return no(400, 'archivo', 'Va base o archivo, uno solo.');
      formaArchivo = formaDeArchivo(c.archivo, config);
      if (!formaArchivo.ok) return formaArchivo;
    }
    if (c.preparado !== undefined && !RE_PREPARADO.test(String(c.preparado))) return no(400, 'preparado', 'No es un preparado.');
    // FEAT-219 — La forma del workflow también se valida antes de levantar ComfyUI.
    const wf = c.workflow !== undefined ? pedidoDeWorkflow(c.workflow) : null;
    if (wf && !wf.ok) return wf;
    if (c.idCliente) {
      const ya = [...sesiones.values()].find((s) => s.idCliente === c.idCliente && RE_SESION.test(s.id));
      if (ya) return abierta(ya, config);
    }
    // Lo que preparó el alma se abre una vez por ventana: otro «Abrir» (el automático y el botón del turno) trae la misma
    // sesión, con lo que se haya hecho en ella, en vez de otra vacía.
    const pr = c.preparado !== undefined ? leerJsonSeguro(path.join(dirPreparados, `${c.preparado}.json`)) : null;
    if (pr && pr.id === c.preparado && vigente(pr)) {
      const ya = [...sesiones.values()].find((s) => s.preparado === c.preparado && s.ventana === c.ventana && s.abierta && RE_SESION.test(s.id));
      if (ya) { ya.ultimaSenal = ms(); return abierta(ya, config); }
    }
    if (!esLoopbackDe(config)) return no(409, 'no-loopback', 'ComfyUI tiene que estar en esta máquina.');
    const listo = await asegurarComfy(config);
    if (!listo.ok) return listo;
    // Recién levantado, ComfyUI olvidó el catálogo: se pide otra vez.
    const cat = await catalogoVigente(config.comfyui.url);
    // FEAT-246 (D2) — La foto del disco se lee una vez y se copia a la carpeta de la sesión (`input-…`), que se va con ella en el
    // barrido. La sesión toma ese id; si no se abre, la carpeta se borra.
    let idPrevio = null;
    let extra = {};
    if (formaArchivo) {
      const l = await leerArchivo(formaArchivo);
      if (!l.ok) return l;
      idPrevio = `s-${id16()}`;
      const copia = rutaLocal({ id: idPrevio }, `input-${id16()}.${EXT_ARCHIVO[l.formato]}`);
      try { fs.writeFileSync(copia, l.bytes); } catch { soltarCarpeta(idPrevio); return no(500, 'archivo', 'No se pudo copiar la foto.'); }
      extra = { archivo: { ruta: copia, ancho: l.ancho, alto: l.alto } };
    }
    const a = wf ? await armarWorkflow(wf, config, cat) : armar(c, config, cat, extra);
    if (!a.ok) { soltarCarpeta(idPrevio); return a; }
    // 6 — Con `mirar` apagado no se pregunta el historial. Si no se pudo leer, no se sabe qué había: no se abre.
    const vistos = config.taller.mirar === false ? [] : await idsDelHistorial(config, 200);
    if (!vistos) { soltarCarpeta(idPrevio); return no(503, 'sin-comfy', 'ComfyUI no dio su historial: probá de nuevo en un momento.'); }
    const id = idPrevio || `s-${id16()}`;
    const json = jsonDe(config);
    const subidos = [];
    let grafo;
    try {
      if (a.datos) {
        if (a.base) { a.datos.foto = await subirBase({ json, foto: a.base }); subidos.push(a.datos.foto); }
        grafo = flujosLib.aplicarMarcadores(titular(a.armado, a.mascara), a.datos);
      } else if (a.workflowUI) {
        // FEAT-219 — Un workflow en formato UI: lo convierte ComfyUI en la página. Sin grafo no hay qué prefijar ni subir.
        grafo = null;
      } else {
        grafo = clon(a.grafo);
        for (const f of a.archivos || []) { const nuevo = await subirBase({ json, foto: f.ruta }); subidos.push(nuevo); renombrar(grafo, f.orig, nuevo); }
        if (a.baseEnPropia) {
          const nombre = await subirBase({ json, foto: a.baseEnPropia });
          subidos.push(nombre);
          // FEAT-219 — En una propia con workflow, solo un LoadImage de nivel superior (uno de un subgrafo no se ve al cargar).
          const primero = (a.baseNivelSuperior ? cargadoresDeNivelSuperior : cargadoresDe)(grafo)[0];
          if (primero) grafo[primero[0]].inputs.image = nombre;
        }
      }
    } catch (err) {
      log(`[taller] no se pudo subir la base: ${String(err.message).slice(0, 200)}`);
      soltarCarpeta(idPrevio);
      return no(503, 'sin-comfy', 'ComfyUI no aceptó la imagen de base.');
    }
    if (grafo) prefijar(grafo, id);
    const nodosBase = cargadoresDe(grafo).filter(([, nombre]) => subidos.includes(nombre)).map(([nodo]) => nodo);
    const s = {
      id, alma: c.alma, ventana: c.ventana, idCliente: c.idCliente || null, origen: a.origen, caso: a.caso, etiqueta: a.etiqueta, aviso: a.aviso || (a.armado && usaMarcador(a.armado, 'zona') && !(a.datos && a.datos.zona) ? 'Escribí qué parte retocar en el nodo «Zona a retocar»: sin eso, la máscara sale vacía o al azar.' : null),
      clientId: null, vistos, abierta: true, ultimaSenal: ms(), creada: ahora().toISOString(),
      preparado: c.preparado !== undefined ? String(c.preparado) : null, clave: disposicionLib.validarClave(a.clave),
      // FEAT-218 — Con qué modelo se armó (`null` en una propia: su grafo trae su loader), y si lo eligió el refinador.
      modelo: modeloValido(a.modelo), modeloAuto: a.modeloAuto === true,
      grafo, subidos, nodosBase, externoBase: Boolean(a.externoBase), baseRuta: a.base || a.baseEnPropia || null, imagenes: {}, entradas: {}, salidas: [], enCurso: [],
      // FEAT-219 — La fila de la biblioteca de la que salió (`plugin:<caso>`, `propia:<id>` o `comfyui:<ruta>`), y su workflow.
      biblioteca: a.biblioteca !== undefined ? a.biblioteca : c.plantilla !== undefined ? String(c.plantilla) : null,
      conWorkflow: Boolean(a.workflowUI || a.workflow), sinGuardar: a.sinGuardar === true,
      // FEAT-243 S3 — Lo que se guarda con una ampliada (privado: no sale por la API).
      ...(a.ampliada ? { ampliada: a.ampliada } : {}),
      // FEAT-246 — Una foto del disco, una base chica (recreación, por su medida) y la instrucción de «Reparar».
      ...(a.deArchivo ? { deArchivo: true } : {}), ...(a.recreacion ? { recreacion: true } : {}), ...(typeof a.instruccion === 'string' ? { instruccion: a.instruccion } : {})
    };
    if (a.workflowUI || a.workflow) escribirWorkflow(id, a.workflowUI || a.workflow);
    sesiones.set(id, s);
    aplicarTope(s);
    guardar(s);
    arrancarMirada();
    anotarUso(config, true);
    // FEAT-219 — Los usos, recién con la sesión creada (y sin un await en el medio).
    if (s.biblioteca) biblio.con((b) => { const it = biblio.itemSiCabe(b, s.biblioteca); if (!it) return { ok: false }; it.usos++; it.usada = ahora().toISOString(); return { ok: true }; });
    return abierta(s, config);
  }

  /** FEAT-246 — La carpeta de una sesión que no llegó a abrirse (con la copia de una foto del disco). */
  function soltarCarpeta(id) {
    if (!id || !RE_SESION.test(id)) return;
    try { fs.rmSync(dirDe(id), { recursive: true, force: true }); } catch {}
  }

  const esLoopbackDe = (config) => ajustes.esLoopback(config.comfyui.url);

  // ---------------------------------------------------------------- Mirar el historial.
  function anotarUso(config, ya = false) {
    if (!proceso || (!ya && ms() - ultimoUso < T.uso)) return;
    ultimoUso = ms();
    try { proceso.anotarUso(config); } catch {}
  }

  function arrancarMirada() {
    if (reloj) return;
    reloj = setInterval(() => { vuelta().catch((err) => log(`[taller] la vuelta falló: ${String(err.message).slice(0, 200)}`)); }, T.vuelta);
    reloj.unref?.();
  }

  /** Lo de la ventana: una sesión más, `v-<ventana>`, que se crea al primero que llega. */
  function deLaVentana(ventana) {
    if (!RE_VENTANA.test(String(ventana))) return null;
    const id = `v-${String(ventana).slice(2)}`;
    let s = sesiones.get(id);
    if (!s) {
      s = { id, alma: null, ventana, origen: { tipo: 'ventana' }, caso: null, etiqueta: 'de la ventana', aviso: null, clientId: null, vistos: [], abierta: true, ultimaSenal: ms(), creada: ahora().toISOString(), grafo: null, subidos: [], nodosBase: [], externoBase: false, baseRuta: null, imagenes: {}, entradas: {}, salidas: [], enCurso: [] };
      sesiones.set(id, s);
    }
    return s;
  }

  /** De qué sesión es una entrada: por su carpeta de salida y, si no, por el `client_id` de una ventana. */
  function duenoDe(grafo, salidas, clientId, abiertas) {
    const deCarpeta = (sub) => { const m = /^lagrange-taller\/(s-[a-z0-9]{16})(\/|$)/.exec(String(sub || '').replace(/\\/g, '/')); return m && sesiones.has(m[1]) ? sesiones.get(m[1]) : null; };
    for (const img of salidas) { const s = deCarpeta(img.subfolder); if (s) return s; }
    for (const n of Object.values(esObjeto(grafo) ? grafo : {})) {
      if (esObjeto(n) && n.class_type === 'SaveImage' && esObjeto(n.inputs) && typeof n.inputs.filename_prefix === 'string') { const s = deCarpeta(n.inputs.filename_prefix); if (s) return s; }
    }
    if (typeof clientId === 'string' && clientId) {
      const s = abiertas.find((x) => x.clientId === clientId) || [...sesiones.values()].find((x) => RE_VENTANA.test(x.id) && x.abierta && x.clientId === clientId);
      if (s) return deLaVentana(s.ventana);
    }
    return null;
  }

  /** ¿Esta imagen trae algo de afuera? La confianza de su base, o un archivo de `input` que no es de la sesión. */
  function externaSegun(s, grafo, abiertas) {
    const mias = s.id.startsWith('v-') ? abiertas.filter((x) => x.ventana === s.ventana) : [s];
    if (mias.some((x) => x.externoBase) || (s.id.startsWith('v-') && !mias.length)) return true;
    const subidos = new Set(mias.flatMap((x) => x.subidos || []));
    const nodosBase = new Set(mias.flatMap((x) => x.nodosBase || []));
    return cargadoresDe(grafo).some(([nodo, nombre]) => {
      const limpio = sinMarca(nombre);
      if (subidos.has(limpio)) return false;
      // El editor de máscaras guarda lo que pinta el usuario en `clipspace/`, en el nodo que tenía la base.
      return !(limpio.startsWith('clipspace/') && nodosBase.has(nodo));
    });
  }

  async function bajar(config, consulta, s, prefijo) {
    const r = await pedir(config, `/view?${new URLSearchParams(consulta)}`);
    if (!r.ok) return null;
    const bytes = await leerHasta(r, TOPE_BYTES);
    if (bytes === null) return { grande: true };
    if (!bytes.length) return null;
    const ext = extDe(tipoDe(consulta.filename));
    const nombre = `${prefijo}-${id16()}.${ext}`;
    const ruta = rutaLocal(s, nombre);
    if (!ruta) return null;
    fs.writeFileSync(ruta, bytes);
    return { nombre, bytes, tipo: tipoDe(consulta.filename) };
  }

  /** Los archivos de `input` que nombra un grafo, a la carpeta de la sesión (la máscara pintada vive solo en ComfyUI). */
  async function bajarEntradas(config, s, grafo) {
    for (const [, nombre] of cargadoresDe(grafo)) {
      if (Object.hasOwn(s.entradas, nombre)) continue;
      const tipo = /\s\[(output|temp)\]$/.exec(nombre);
      const remoto = nombreRemoto(sinMarca(nombre));
      s.entradas[nombre] = null;
      if (!remoto) continue;
      try {
        const b = await bajar(config, { ...remoto, type: tipo ? tipo[1] : 'input' }, s, 'input');
        if (b && !b.grande) s.entradas[nombre] = b.nombre;
      } catch {}
    }
  }

  async function procesar(config, s, pid, entrada, abiertas) {
    const grafo = Array.isArray(entrada.prompt) && esObjeto(entrada.prompt[2]) ? entrada.prompt[2] : {};
    s.vistos.push(pid);
    while (s.vistos.length > TOPE_VISTOS) s.vistos.shift();
    const creada = ahora().toISOString();
    if (entrada.status && entrada.status.status_str === 'error') {
      const id = `img-${id16()}`;
      s.imagenes[id] = { id, estado: 'error', promptId: pid, creada, error: errorDe(entrada) };
      publicar('salud', 'taller.imagen', { sesion: s.id, id, estado: 'error' });
      return;
    }
    await bajarEntradas(config, s, grafo);
    const externo = externaSegun(s, grafo, abiertas);
    const g = `g-${id16()}.json`;
    const rg = rutaLocal(s, g);
    if (rg) fs.writeFileSync(rg, JSON.stringify(grafo));
    const semilla = semillaDe(grafo);
    const prompt = promptDe(grafo);
    for (const [nodo, out] of Object.entries(esObjeto(entrada.outputs) ? entrada.outputs : {})) {
      const imgs = esObjeto(out) && Array.isArray(out.images) ? out.images : [];
      for (const [i, img] of imgs.entries()) {
        if (!esObjeto(img) || !['output', 'temp'].includes(img.type)) continue;
        if (img.type === 'temp' && esVistaDeMascara(grafo, nodo)) continue;
        const remoto = nombreRemoto(String(img.filename || ''), String(img.subfolder || ''));
        if (!remoto) continue;
        let b = null;
        try { b = await bajar(config, { ...remoto, type: img.type }, s, 'img'); } catch {}
        if (b && b.grande) { anotarGrande(s, { pid, nodo: String(nodo).slice(0, 40), clave: `${remoto.subfolder}/${remoto.filename}` }); continue; }
        if (!b) continue;
        const id = `img-${b.nombre.slice(4, 20)}`;
        const m = medidasDe(b.bytes);
        s.salidas.push(`${remoto.subfolder}/${remoto.filename}`);
        s.imagenes[id] = {
          id, estado: 'lista', archivo: b.nombre, tipo: b.tipo, promptId: pid, nodo: String(nodo).slice(0, 40), indice: i, creada,
          ancho: m ? m.ancho : null, alto: m ? m.alto : null, bytes: b.bytes.length, semilla, prompt, grafo: rg ? g : null, externo
        };
        publicar('salud', 'taller.imagen', { sesion: s.id, id, estado: 'lista' });
      }
    }
  }

  /** Lo que corre o espera en ComfyUI, por sesión. */
  function enCursoDe(q, abiertas) {
    for (const s of sesiones.values()) s.enCurso = [];
    for (const e of [...(Array.isArray(q.queue_running) ? q.queue_running : []), ...(Array.isArray(q.queue_pending) ? q.queue_pending : [])]) {
      if (!Array.isArray(e) || typeof e[1] !== 'string') continue;
      const s = duenoDe(e[2], [], esObjeto(e[3]) ? e[3].client_id : null, abiertas);
      if (s && s.enCurso.length < 20) s.enCurso.push(e[1].slice(0, 64));
    }
  }

  /** La carpeta de salida de ComfyUI según su arranque (`--output-directory` o `output` junto a main.py), o `null`. */
  function carpetaSalida(config) {
    const a = (config && config.comfyui && config.comfyui.arranque) || {};
    if (!a.carpeta) return null;
    const inst = procesoLib.resolverInstalacion(a.carpeta);
    if (!inst.ok) return null;
    const flag = (Array.isArray(a.flags) ? a.flags : []).find((f) => f && f.flag === '--output-directory' && typeof f.valor === 'string' && f.valor);
    return flag ? path.resolve(inst.cwd, flag.valor) : path.join(path.dirname(inst.main), 'output');
  }

  /** 2.26.3 — Lo que pesa más de TOPE_BYTES no se trae: queda en la tira como un fallo que dice dónde quedó. */
  function anotarGrande(s, { pid = null, nodo = null, clave }) {
    const id = `img-${id16()}`;
    s.salidas.push(clave);
    s.imagenes[id] = {
      id, estado: 'error', promptId: pid, creada: ahora().toISOString(),
      error: { codigo: 'grande', nodo, clase: null, mensaje: `Pesa más de ${Math.round(TOPE_BYTES / (1024 * 1024))} MB: no se trajo. Quedó en la salida de ComfyUI, en ${clave}.` }
    };
    publicar('salud', 'taller.imagen', { sesion: s.id, id, estado: 'error' });
  }

  /** Si ComfyUI perdió su historial: lo que quedó en su carpeta de salida y no se bajó (más de un minuto atrás). */
  function leerDelDisco(config, abiertas) {
    if (ms() - ultimoDisco < T.disco) return;
    ultimoDisco = ms();
    const salida = carpetaSalida(config);
    if (!salida) return;
    for (const s of abiertas) {
      const carpeta = path.join(salida, 'lagrange-taller', s.id);
      let nombres = [];
      try { nombres = fs.readdirSync(carpeta); } catch { continue; }
      for (const f of nombres) {
        const clave = `lagrange-taller/${s.id}/${f}`;
        if (!/\.(png|jpe?g|webp)$/i.test(f) || s.salidas.includes(clave)) continue;
        const ruta = indice.rutaDentroDe(carpeta, path.join(carpeta, f));
        let st;
        try { st = ruta && fs.statSync(ruta); } catch { continue; }
        if (!st || !st.isFile() || ms() - st.mtimeMs < DISCO_VIEJO_MS) continue;
        if (st.size > TOPE_BYTES) { anotarGrande(s, { clave }); guardar(s); continue; }
        const bytes = fs.readFileSync(ruta);
        const tipo = tipoDe(f);
        const nombre = `img-${id16()}.${extDe(tipo)}`;
        const local = rutaLocal(s, nombre);
        if (!local) continue;
        fs.writeFileSync(local, bytes);
        s.salidas.push(clave);
        const m = medidasDe(bytes);
        const id = `img-${nombre.slice(4, 20)}`;
        // Sin el grafo no se sabe qué cargó: cuenta como de afuera.
        s.imagenes[id] = { id, estado: 'lista', archivo: nombre, tipo, promptId: null, nodo: null, indice: 0, creada: ahora().toISOString(), ancho: m ? m.ancho : null, alto: m ? m.alto : null, bytes: bytes.length, semilla: null, prompt: null, grafo: null, externo: true, delDisco: true };
        guardar(s);
        publicar('salud', 'taller.imagen', { sesion: s.id, id, estado: 'lista' });
      }
    }
  }

  async function vuelta() {
    if (enVuelta) return;
    for (const s of vivas()) if (ms() - s.ultimaSenal > T.senal) { s.abierta = false; guardar(s); }
    const abiertas = vivas();
    if (!abiertas.length) {
      clearInterval(reloj);
      reloj = null;
      for (const s of sesiones.values()) if (RE_VENTANA.test(s.id) && s.abierta) { s.abierta = false; guardar(s); }
      return;
    }
    const config = leerConfig();
    // Una sesión viva cuenta como uso para el apagado de ComfyUI, mirando o no.
    anotarUso(config);
    if (!config.taller.mirar) { for (const s of sesiones.values()) s.enCurso = []; sinComfy = false; return; }
    if (ms() < siguienteEn) return;
    enVuelta = true;
    try {
      const json = jsonDe(config);
      const h = await json(`/history?max_items=${primera ? 200 : 30}`);
      const q = await json('/queue');
      primera = false;
      fallosSeguidos = 0;
      sinComfy = false;
      enCursoDe(esObjeto(q) ? q : {}, abiertas);
      const tocadas = new Set();
      for (const [pid, entrada] of Object.entries(esObjeto(h) ? h : {})) {
        if (!esObjeto(entrada) || !esObjeto(entrada.status) || (!entrada.status.completed && entrada.status.status_str !== 'error')) continue;
        const salidas = Object.values(esObjeto(entrada.outputs) ? entrada.outputs : {}).flatMap((o) => (esObjeto(o) && Array.isArray(o.images) ? o.images : []));
        const clientId = Array.isArray(entrada.prompt) && esObjeto(entrada.prompt[3]) ? entrada.prompt[3].client_id : null;
        const s = duenoDe(Array.isArray(entrada.prompt) ? entrada.prompt[2] : null, salidas, clientId, abiertas);
        if (!s || s.vistos.includes(pid)) continue;
        // Lo que había al abrir la sesión de esa ventana no cuenta.
        if (s.id.startsWith('v-') && abiertas.some((x) => x.ventana === s.ventana && x.vistos.includes(pid))) { s.vistos.push(pid); continue; }
        await procesar(config, s, pid, entrada, abiertas);
        tocadas.add(s);
        // Lo que termina después de `:cerrar` sigue la decisión de ese cierre.
        if (!s.abierta && s.resto) await aplicarResto(s);
      }
      for (const s of tocadas) guardar(s);
      leerDelDisco(config, abiertas);
    } catch (err) {
      fallosSeguidos++;
      sinComfy = true;
      siguienteEn = ms() + Math.min(30000, T.vuelta * 2 ** Math.min(fallosSeguidos, 4));
      if (fallosSeguidos === 1) log(`[taller] ComfyUI no responde al historial: ${String(err.message).slice(0, 120)}`);
    } finally {
      enVuelta = false;
    }
  }

  // ---------------------------------------------------------------- Lo que pide la terminal.
  const sesionDe = (id) => ((RE_SESION.test(String(id)) || RE_VENTANA.test(String(id))) ? sesiones.get(id) || null : undefined);
  const activo = () => { const c = leerConfig(); return c.taller.activo ? null : no(409, 'apagado', 'El taller está apagado.'); };

  function sigue(id, c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!RE_SESION.test(String(id))) return no(400, 'sesion', 'No es una sesión.');
    const s = sesiones.get(id);
    if (!s || !s.abierta) return no(410, 'cerrada', 'Esa sesión se cerró: abrila de nuevo.');
    if (c.clientId !== undefined) {
      if (typeof c.clientId !== 'string' || !RE_CLIENTE.test(c.clientId)) return no(400, 'clientId', 'clientId inválido.');
      s.clientId = c.clientId;
    }
    s.ultimaSenal = ms();
    const v = sesiones.get(`v-${String(s.ventana).slice(2)}`);
    if (v) { v.abierta = true; v.resto = null; v.ultimaSenal = ms(); if (c.clientId !== undefined) v.clientId = c.clientId; }
    guardar(s);
    arrancarMirada();
    return { ok: true };
  }

  function fila(img) {
    return { id: img.id, estado: img.estado, creada: img.creada, ancho: img.ancho ?? null, alto: img.alto ?? null, semilla: img.semilla ?? null, bytes: img.bytes ?? null, error: img.error || null, externo: img.externo !== false };
  }

  function estado(id) {
    const ap = activo(); if (ap) return ap;
    const s = sesionDe(id);
    if (s === undefined) return no(400, 'sesion', 'No es una sesión.');
    if (!s) return no(404, 'no-existe', 'Esa sesión no está.');
    const config = leerConfig();
    return {
      ok: true, sesion: s.id, alma: s.alma, origen: s.origen, aviso: s.aviso || null, abierta: Boolean(s.abierta), mirando: Boolean(reloj) && config.taller.mirar !== false, sinComfy,
      enCurso: s.enCurso || [], grafo: s.grafo, imagenes: Object.values(s.imagenes).sort((a, b) => (a.creada < b.creada ? 1 : -1)).map(fila),
      disposicion: disposicionDe(s, config),
      // FEAT-219 — Si tiene workflow (el workflow se pide aparte, con GET /taller/<sesion>/workflow).
      conWorkflow: Boolean(s.conWorkflow) && fs.existsSync(rutaWorkflow(s.id))
    };
  }

  function imagenDeSesion(id, imgId) {
    const s = sesionDe(id);
    if (s === undefined) return no(400, 'sesion', 'No es una sesión.');
    if (!s) return no(404, 'no-existe', 'Esa sesión no está.');
    if (!RE_IMAGEN.test(String(imgId))) return no(400, 'imagen', 'No es una imagen del taller.');
    const img = s.imagenes[imgId];
    if (!img) return no(404, 'no-existe', 'Esa imagen no está.');
    return { ok: true, s, img };
  }

  function bytes(id, imgId) {
    const ap = activo(); if (ap) return ap;
    const r = imagenDeSesion(id, imgId);
    if (!r.ok) return r;
    if (r.img.estado !== 'lista') return no(404, 'no-existe', 'Esa imagen no está.');
    const ruta = rutaLocal(r.s, r.img.archivo);
    try { return { ok: true, bytes: fs.readFileSync(ruta), tipo: r.img.tipo || 'image/png' }; } catch { return no(404, 'no-existe', 'Esa imagen no está.'); }
  }

  /** Pasa una imagen de la sesión a la galería de un alma. */
  async function quedar(id, imgId, c = {}) {
    const ap = activo(); if (ap) return ap;
    const r = imagenDeSesion(id, imgId);
    if (!r.ok) return r;
    const { s, img } = r;
    if (img.estado !== 'lista') return no(409, 'decidida', img.estado === 'quedada' ? 'Ya te la quedaste.' : 'Esa imagen ya no está.');
    if (!esObjeto(c) || !almaExiste(c.alma)) return no(400, 'alma', 'No es un alma de esta máquina.');
    const alma = c.alma;
    let datos;
    try { datos = fs.readFileSync(rutaLocal(s, img.archivo)); } catch { return no(404, 'no-existe', 'Esa imagen ya no está.'); }
    const tareaId = `t_taller${id16()}`;
    const tipo = img.tipo || 'image/png';
    const final = indice.rutaArchivo(alma, tareaId, 1, 1, extDe(tipo), env);
    fs.mkdirSync(path.dirname(final), { recursive: true });
    fs.writeFileSync(final, datos);
    // El grafo, con los archivos de `input` que nombra (los que la sesión ya bajó).
    const dirF = path.join(indice.dirImagenes(alma, env), 'flujos', `${tareaId}-1`);
    let flujo = null;
    let incompleto = false;
    const grafo = img.grafo ? leerJsonSeguro(rutaLocal(s, img.grafo)) : null;
    if (grafo) {
      fs.mkdirSync(dirF, { recursive: true });
      fs.writeFileSync(path.join(dirF, 'grafo.json'), JSON.stringify(grafo));
      const man = {};
      for (const [, nombre] of cargadoresDe(grafo)) {
        if (Object.hasOwn(man, nombre)) continue;
        const local = s.entradas && s.entradas[nombre];
        const origen = local ? rutaLocal(s, local) : null;
        if (!origen || !fs.existsSync(origen)) { incompleto = true; continue; }
        const copia = `input-${id16()}.${local.split('.').pop()}`;
        fs.copyFileSync(origen, path.join(dirF, copia));
        man[nombre] = copia;
      }
      fs.writeFileSync(path.join(dirF, 'archivos.json'), JSON.stringify(man));
      flujo = dirF;
    }
    let num = null;
    for (let i = 0; !num && i < 5; i++) {
      try { num = indice.tomarNumero(alma, env, { esperaMs: 0 }); } catch { await dormir(100); }
    }
    const m = medidasDe(datos);
    // FEAT-243 S3 (D18) — «Partió de la #N» solo en la misma alma (una sesión de antes no dice de cuál era: queda como estaba).
    const mismaAlma = !s.origen || s.origen.alma === undefined || s.origen.alma === alma;
    // D16 — Una ampliada es la misma escena: lleva el prompt de su base. Si tiene uno propio, o salió de otra imagen que cargó el
    // usuario, en esa ventana se hizo otra cosa.
    const deLaBase = grafo ? cargadoresDe(grafo) : [];
    const amp = esObjeto(s.ampliada) && !img.prompt && deLaBase.length && deLaBase.every(([, nombre]) => (s.subidos || []).includes(sinMarca(nombre))) ? s.ampliada : null;
    const refAmp = amp && esObjeto(amp.referencia) ? { ...amp.referencia, num: mismaAlma ? amp.referencia.num : null } : null;
    indice.actualizar(alma, tareaId, 1, () => ({
      ...camposDeImagen({
        archivo: final, tipo, foto: null, hilo: null, externo: img.externo !== false, sha256: indice.sha256(datos), prompt: amp ? amp.prompt : img.prompt || '', negativo: amp ? amp.negativo : '', proporcion: null,
        semilla: img.semilla, perfil: null, proveedor: 'comfyui', modelo: s.modelo || null, ancho: m ? m.ancho : img.ancho, alto: m ? m.alto : img.alto, bytes: datos.length,
        cambio: null, fuerza: null, lorasUsadas: [], vistaEstado: null, ahora: ahora(), intento: 1, num,
        // FEAT-218 — El modelo con que se armó la sesión; elegido por el refinador solo en un preparado que lo trae.
        modeloAuto: s.modeloAuto === true && Boolean(s.modelo)
      }),
      caso: s.caso && CASOS.includes(s.caso) ? s.caso : null, casoPedido: null, zona: '', instruccion: typeof s.instruccion === 'string' ? s.instruccion : '', loras: [], origen: 'taller', deNum: null,
      ...(refAmp ? { referencia: refAmp } : {}),
      // FEAT-246 — «Restaurada de una foto» (del disco, sin número de base) y «recreación» (de una base chica).
      ...(s.deArchivo ? { deArchivo: true } : {}), ...(s.recreacion ? { recreacion: true } : {}),
      baseNum: mismaAlma && s.origen && Number.isInteger(s.origen.num) ? s.origen.num : null, elegida: null, baseFija: false, fotoOpcional: false,
      telegram: { sha256: null, envio: null }, flujo, incompleto
    }), env);
    try { cola && cola.podar(alma, { tareaId, n: 1 }); } catch (err) { log(`[taller] no se pudo podar ${alma}: ${err.message}`); }
    try { cola && cola.invalidarMapas(); } catch {}
    try { alCambiar(alma); } catch {}
    img.estado = 'quedada';
    try { fs.rmSync(rutaLocal(s, img.archivo), { force: true }); } catch {}
    guardar(s);
    publicar('salud', 'taller.imagen', { sesion: s.id, id: img.id, estado: 'quedada' });
    // FEAT-219 — La última que se quedó de esa entrada de la biblioteca. Un error al escribirla no cambia la respuesta.
    if (s.biblioteca) biblio.con((b) => { const it = biblio.itemSiCabe(b, s.biblioteca); if (!it) return { ok: false }; it.ultima = { alma, tareaId, n: 1, intento: 1 }; return { ok: true }; });
    return { ok: true, alma, tareaId, n: 1, intento: 1, num };
  }

  function descartar(id, imgId) {
    const ap = activo(); if (ap) return ap;
    const r = imagenDeSesion(id, imgId);
    if (!r.ok) return r;
    if (!['lista', 'error'].includes(r.img.estado)) return no(409, 'decidida', 'Esa imagen ya se decidió.');
    if (r.img.archivo) { try { fs.rmSync(rutaLocal(r.s, r.img.archivo), { force: true }); } catch {} }
    r.img.estado = 'descartada';
    guardar(r.s);
    publicar('salud', 'taller.imagen', { sesion: r.s.id, id: r.img.id, estado: 'descartada' });
    return { ok: true };
  }

  async function cerrar(id, c = {}) {
    const ap = activo(); if (ap) return ap;
    const s = sesionDe(id);
    if (s === undefined) return no(400, 'sesion', 'No es una sesión.');
    if (!s) return no(404, 'no-existe', 'Esa sesión no está.');
    if (!esObjeto(c) || !['descartar', 'quedar'].includes(c.resto)) return no(400, 'resto', 'resto tiene que ser descartar o quedar.');
    if (c.resto === 'quedar' && !almaExiste(c.alma)) return no(400, 'alma', 'No es un alma de esta máquina.');
    s.resto = { resto: c.resto, alma: c.resto === 'quedar' ? c.alma : null };
    s.abierta = false;
    const resultados = await aplicarResto(s);
    guardar(s);
    return { ok: true, resultados };
  }

  /** Aplica a lo que queda sin decidir la decisión del último `:cerrar` (también a lo que termina después). */
  async function aplicarResto(s) {
    const { resto, alma } = s.resto || {};
    const resultados = [];
    if (!resto) return resultados;
    for (const img of Object.values(s.imagenes)) {
      if (img.estado !== 'lista' && !(resto === 'descartar' && img.estado === 'error')) continue;
      const r = resto === 'quedar' ? await quedar(s.id, img.id, { alma }) : descartar(s.id, img.id);
      resultados.push({ id: img.id, ok: r.ok !== false });
    }
    return resultados;
  }

  // ---------------------------------------------------------------- FEAT-217 — La disposición de los nodos.
  const rutaPropia = (id) => path.join(dirPlantillas, `${id}.json`);
  /** Una plantilla propia, leída con tope (`statSync` antes de leer); `null` si no está o pesa más de 5 MB (FEAT-219). */
  const leerPropia = (id) => (RE_PROPIA.test(String(id)) ? disposicionLib.leerJsonHasta(rutaPropia(id), TP) : null);

  /**
   * FEAT-219 — Lo que se deriva de una propia para su disposición: la del usuario y la de su workflow, en memoria por su
   * `mtime` y tamaño (hasta 20). `estado` la pide en cada pedido de la barra: así no se releen y parsean varios MB cada vez.
   */
  const cacheDisposicionPropia = new Map();
  function disposicionesDePropia(pid) {
    let st = null;
    try { st = fs.statSync(rutaPropia(pid)); } catch {}
    if (!st || !st.isFile()) { cacheDisposicionPropia.delete(pid); return null; }
    const c = cacheDisposicionPropia.get(pid);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c;
    const o = leerPropia(pid);
    if (!o) return null;
    const conWf = o.workflow !== undefined && workflowLib.formaDeWorkflow(o.workflow).ok;
    const nuevo = { mtimeMs: st.mtimeMs, size: st.size, usuario: validada(o.disposicion), delWorkflow: conWf ? workflowLib.disposicionDeWorkflow(o.workflow) : null };
    cacheDisposicionPropia.delete(pid);
    cacheDisposicionPropia.set(pid, nuevo);
    while (cacheDisposicionPropia.size > 20) cacheDisposicionPropia.delete(cacheDisposicionPropia.keys().next().value);
    return nuevo;
  }
  /** Escribe una propia (y suelta lo que se derivó de ella). */
  function escribirPropia(pid, o) {
    fs.mkdirSync(dirPlantillas, { recursive: true });
    archivos.escribirAtomico(rutaPropia(pid), textoDePropia(o));
    cacheDisposicionPropia.delete(pid);
    cacheFilas.delete(pid);
    cacheGrafos.delete(pid);
  }
  /**
   * El texto de una propia con sus campos en el orden de §4.2 (`nombre, grafo, workflow?, disposicion?, creada, origen?`), y
   * lo demás que traiga (de otra versión) al final.
   */
  function textoDePropia(o) {
    const orden = ['nombre', 'grafo', 'workflow', 'disposicion', 'creada', 'origen'];
    const salida = {};
    for (const k of orden) if (o[k] !== undefined) salida[k] = o[k];
    for (const [k, v] of Object.entries(o)) if (!orden.includes(k) && v !== undefined) salida[k] = v;
    return `${JSON.stringify(salida)}\n`;
  }
  /** El archivo de la del usuario para una clave `plugin:` o `flujo:`. */
  const archivoDisposicion = (clave) => path.join(dirDisposiciones, `${crypto.createHash('sha1').update(clave).digest('hex').slice(0, 16)}.json`);
  /** Una disposición ya validada, o `null` si no está o no vale. */
  const validada = (d) => { if (d === undefined || d === null) return null; const v = disposicionLib.validarDisposicion(d); return v.ok ? v.disposicion : null; };

  /** La del usuario para una clave: dentro de su plantilla propia o en `disposiciones/`. Una que no vale cuenta como que no está. */
  function deUsuario(clave) {
    if (clave.startsWith('propia:')) { const d = disposicionesDePropia(clave.slice(7)); return d ? d.usuario : null; }
    const o = disposicionLib.leerJsonHasta(archivoDisposicion(clave), disposicionLib.TOPE_ARCHIVO);
    return o && o.clave === clave ? validada(o.disposicion) : null;
  }

  /** La del plugin para una clave, si la casilla está prendida. */
  const delPluginSegun = (clave, config) => (clave && clave.startsWith('plugin:') && config.taller.disposicion_plugin !== false ? disposicionLib.delPlugin(clave) : null);

  /**
   * La disposición de una sesión: `{ clave, guardada, deUsuario, delPlugin, base }`. `guardada` es la que se aplica (la del
   * usuario y, si no hay, la de base); con la casilla apagada, nunca es la del plugin. La usan `:abrir`, el estado y
   * `:disposicion-borrar`.
   *
   * FEAT-219 — `base` dice de quién es `delPlugin`: `'plugin'`, `'workflow'` (la que trae el workflow de una propia, que es del
   * usuario y no depende de la casilla) o `null`.
   */
  function disposicionDe(s, config) {
    const clave = disposicionLib.validarClave(s && s.clave);
    if (!clave) return { clave: null, guardada: null, deUsuario: false, delPlugin: null, base: null };
    if (clave.startsWith('propia:')) {
      const d = disposicionesDePropia(clave.slice(7));
      const usuario = d ? d.usuario : null;
      const delWf = d ? d.delWorkflow : null;
      return { clave, guardada: usuario || delWf, deUsuario: Boolean(usuario), delPlugin: delWf, base: delWf ? 'workflow' : null };
    }
    const usuario = deUsuario(clave);
    const plugin = delPluginSegun(clave, config);
    return { clave, guardada: usuario || plugin, deUsuario: Boolean(usuario), delPlugin: plugin, base: plugin ? 'plugin' : null };
  }

  /** Lo que dice cada fila del plugin de la lista de plantillas. */
  const marcasDeFila = (clave, config) => ({ conDisposicion: Boolean(clave && deUsuario(clave)), disposicionDelPlugin: Boolean(delPluginSegun(clave, config)) });

  /** La sesión y su clave, o el error: 409 `sin-clave` si no tiene a qué guardarle la disposición. */
  function sesionConClave(id) {
    const s = sesionDe(id);
    if (s === undefined) return no(400, 'sesion', 'No es una sesión.');
    if (!s) return no(404, 'no-existe', 'Esa sesión no está.');
    const clave = disposicionLib.validarClave(s.clave);
    if (!clave) return no(409, 'sin-clave', 'Este flujo no es de una plantilla: no tiene a qué guardarle la disposición.');
    return { ok: true, s, clave };
  }

  /** `POST /taller/<sesion>:disposicion`: guarda la del usuario según la clave de la sesión. `{ ok, clave }`. */
  function guardarDisposicion(id, c = {}) {
    const ap = activo(); if (ap) return ap;
    const r = sesionConClave(id);
    if (!r.ok) return r;
    const v = disposicionLib.validarDisposicion(esObjeto(c) ? c.disposicion : undefined);
    if (!v.ok) return { ...no(400, 'disposicion', `La disposición no vale: ${v.campo} ${v.motivo}.`), campo: v.campo };
    if (r.clave.startsWith('propia:')) {
      const pid = r.clave.slice(7);
      const o = leerPropia(pid);
      if (!o) return no(404, 'no-existe', 'Esa plantilla ya no está.');
      // El archivo nunca pasa el tope con que se lee: si no, la plantilla dejaría de verse y no se podría deshacer.
      const nuevo = { ...o, disposicion: v.disposicion };
      if (Buffer.byteLength(textoDePropia(nuevo)) > TP) return no(413, 'grande', `Con esa disposición, la plantilla pasaría los ${mbDe(TP)} MB: no se guardó.`);
      escribirPropia(pid, nuevo);
      return { ok: true, clave: r.clave };
    }
    const ruta = archivoDisposicion(r.clave);
    if (!fs.existsSync(ruta)) {
      let cuantas = 0;
      try { cuantas = fs.readdirSync(dirDisposiciones).filter((f) => /^[0-9a-f]{16}\.json$/.test(f)).length; } catch {}
      if (cuantas >= TOPE_DISPOSICIONES) return no(409, 'tope', `Ya hay ${TOPE_DISPOSICIONES} disposiciones guardadas: volvé alguna plantilla al acomodo automático.`);
    }
    fs.mkdirSync(dirDisposiciones, { recursive: true });
    archivos.escribirAtomico(ruta, `${JSON.stringify({ clave: r.clave, disposicion: v.disposicion, guardada: ahora().toISOString() })}\n`);
    return { ok: true, clave: r.clave };
  }

  /** `POST /taller/<sesion>:disposicion-borrar` («Acomodo automático»): `{ ok, borrada, delPlugin }`. */
  function borrarDisposicion(id) {
    const ap = activo(); if (ap) return ap;
    const r = sesionConClave(id);
    if (!r.ok) return r;
    const borrada = deUsuario(r.clave);
    if (r.clave.startsWith('propia:')) {
      const pid = r.clave.slice(7);
      const o = leerPropia(pid);
      if (!o) return no(404, 'no-existe', 'Esa plantilla ya no está.');
      if (Object.hasOwn(o, 'disposicion')) {
        const { disposicion: _fuera, ...resto } = o;
        escribirPropia(pid, resto);
      }
    } else {
      try { fs.rmSync(archivoDisposicion(r.clave), { force: true }); } catch {}
    }
    const d = disposicionDe(r.s, leerConfig());
    return { ok: true, borrada, delPlugin: d.delPlugin, base: d.base };
  }

  // ---------------------------------------------------------------- Plantillas.
  function filaRetoqueAMano(config, catalogo) {
    const est = casosLib.estadoComfyui(config, 'variacion', catalogo);
    const r = flujosLib.resolverPlantillaTaller(est.perfil, 'retoque-a-mano');
    const fila = { id: 'plugin:retoque-a-mano', nombre: 'Retoque a mano', caso: 'retoque', perfil: est.perfil ? est.perfil.id : null, modelo: est.modelo || null, conBase: true, disponible: false, motivo: null, ...marcasDeFila(disposicionLib.claveDeResuelto(r), config) };
    if (!catalogo) return { ...fila, motivo: 'ComfyUI no respondió' };
    if (!r.ok) return { ...fila, motivo: r.motivo };
    if (!est.modelo) return { ...fila, motivo: 'falta el modelo' };
    const f = flujosLib.faltantes(r, casosLib.valoresDeCarga(est.modelo, est.perfil), catalogo);
    if (f.faltan.archivos.length) return { ...fila, motivo: 'falta el modelo' };
    if (f.faltan.nodos.length) return { ...fila, motivo: 'faltan nodos de ComfyUI' };
    return { ...fila, disponible: true };
  }

  /**
   * FEAT-243 S3 — Si «Ampliar» se puede y con qué modelo: el de la segunda pasada del perfil que hizo la base (`e`), si sigue
   * instalado; si no, el primero que tiene ComfyUI. `{ modelo, motivo }`.
   */
  function estadoAmpliar(config, catalogo, e = null) {
    if (!catalogo) return { modelo: null, motivo: 'ComfyUI no respondió' };
    let grafo = null;
    try { grafo = flujosLib.plantillaAmpliar(); } catch { return { modelo: null, motivo: 'no se pudo leer la plantilla' }; }
    if (!esObjeto(grafo) || !flujosLib.formaDeGrafo(grafo).ok) return { modelo: null, motivo: 'no se pudo leer la plantilla' };
    if (Object.values(grafo).some((n) => !catalogo.nodos.has(n.class_type))) return { modelo: null, motivo: 'faltan nodos de ComfyUI' };
    const hay = Array.isArray(catalogo.upscalers) ? catalogo.upscalers : [];
    if (!hay.length) return { modelo: null, motivo: 'falta un modelo de ampliado (carpeta upscale_models)' };
    const perfil = e && typeof e.perfil === 'string' ? perfilesLib.perfil(config, e.perfil) : null;
    return { modelo: perfilesLib.enLista(hay, perfilesLib.hiresModeloDe(config, perfil)) || hay[0].valor, motivo: null };
  }
  function filaAmpliar(config, catalogo) {
    const est = estadoAmpliar(config, catalogo);
    return { id: 'plugin:ampliar', nombre: 'Ampliar', caso: null, perfil: null, modelo: est.modelo, conBase: true, disponible: !est.motivo, motivo: est.motivo, ...marcasDeFila(disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_AMPLIAR}`), config) };
  }

  /** FEAT-246 (D3) — Si «Restaurar → Fiel» se puede: los nodos SeedVR2 y sus dos pesos (en `unets` y `vaes`). `{ motivo }`. */
  function estadoRestaurar(catalogo) {
    if (!catalogo) return { motivo: 'ComfyUI no respondió' };
    let grafo = null;
    try { grafo = flujosLib.plantillaRestaurar(); } catch { return { motivo: 'no se pudo leer la plantilla' }; }
    if (!esObjeto(grafo) || !flujosLib.formaDeGrafo(grafo).ok) return { motivo: 'no se pudo leer la plantilla' };
    if (Object.values(grafo).some((n) => !catalogo.nodos.has(n.class_type))) return { motivo: 'faltan nodos de ComfyUI (SeedVR2 se midió con ComfyUI 0.46)' };
    const de = (clase, campo) => Object.values(grafo).filter((n) => n.class_type === clase).map((n) => n.inputs[campo]);
    const falta = [...de('UNETLoader', 'unet_name').filter((x) => !perfilesLib.enLista(catalogo.unets, x)), ...de('VAELoader', 'vae_name').filter((x) => !perfilesLib.enLista(catalogo.vaes, x))];
    if (falta.length) return { motivo: `falta el modelo de SeedVR2 (${falta.join(', ')})` };
    return { motivo: null };
  }

  /**
   * FEAT-246 (D4) — El modelo de «Reparar»: el primer UNET de esta lista que está en ComfyUI, que `perfilDe` asigna a la familia
   * `qwen-image` y cuyo CLIP y VAE también están: el de edición, el principal, los candidatos y los demás UNET. Así usa Qwen
   * aunque el de edición elegido sea otro. `{ modelo, perfil, motivo }`.
   */
  function estadoReparar(config, catalogo) {
    const nada = (motivo) => ({ modelo: null, perfil: null, motivo });
    if (!catalogo) return nada('ComfyUI no respondió');
    let grafo = null;
    try { grafo = flujosLib.plantillaReparar(); } catch { return nada('no se pudo leer la plantilla'); }
    if (!esObjeto(grafo) || !flujosLib.formaDeGrafo(grafo).ok) return nada('no se pudo leer la plantilla');
    // FEAT-284 — Sin contar el hueco de Turbo: sin Turbo no queda en el grafo.
    if (Object.entries(grafo).some(([k, n]) => !flujosLib.HUECOS_REPARAR.includes(k) && !catalogo.nodos.has(n.class_type))) return nada('falta Qwen-Image 2.1 (faltan nodos de ComfyUI)');
    const c = esObjeto(config.comfyui) ? config.comfyui : {};
    const lista = [c.modelo_edicion, c.modelo, ...(Array.isArray(c.candidatos) ? c.candidatos.map((x) => x && x.archivo) : []), ...(Array.isArray(catalogo.unets) ? catalogo.unets.map((x) => x.valor) : [])];
    for (const m of lista) {
      const valor = typeof m === 'string' ? perfilesLib.enLista(catalogo.unets, m) : null;
      if (!valor) continue;
      const perfil = perfilesLib.perfilDe(config, valor, catalogo).perfil;
      if (!perfil || perfil.plantillas !== 'qwen-image' || !perfil.carga || perfil.carga.tipo !== 'unet') continue;
      // Impl R1 F3 — Un perfil propio de la familia sin CLIP o sin VAE dejaría `{{clip_1}}` o `{{vae}}` sin llenar en el grafo.
      const v = casosLib.valoresDeCarga(valor, perfil);
      if (!v.unet || !v.clip_1 || !v.vae || !perfilesLib.enLista(catalogo.clips, v.clip_1) || !perfilesLib.enLista(catalogo.vaes, v.vae)) continue;
      return { modelo: valor, perfil, motivo: null };
    }
    return nada('falta Qwen-Image 2.1');
  }
  function filaRestaurar(config, catalogo) {
    const est = estadoRestaurar(catalogo);
    return { id: 'plugin:restaurar', nombre: 'Restaurar: fiel', caso: null, perfil: null, modelo: null, conBase: true, disponible: !est.motivo, motivo: est.motivo, ...marcasDeFila(disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_RESTAURAR}`), config) };
  }
  function filaReparar(config, catalogo) {
    const est = estadoReparar(config, catalogo);
    return { id: 'plugin:reparar', nombre: 'Restaurar: reparar defectos', caso: 'edicion', perfil: est.perfil ? est.perfil.id : null, modelo: est.modelo, conBase: true, disponible: !est.motivo, motivo: est.motivo, ...marcasDeFila(disposicionLib.validarClave(`plugin:${flujosLib.NOMBRE_REPARAR}`), config) };
  }

  /** Los modelos que nombra un grafo en los loaders conocidos: `[[lista del catálogo, archivo]]`. */
  function cargasDe(grafo) {
    const de = { CheckpointLoaderSimple: [['ckpt_name', 'checkpoints']], UNETLoader: [['unet_name', 'unets']], DualCLIPLoader: [['clip_name1', 'clips'], ['clip_name2', 'clips']], VAELoader: [['vae_name', 'vaes']] };
    const salida = [];
    for (const n of Object.values(grafo)) {
      if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
      for (const [k, lista] of de[n.class_type] || []) if (typeof n.inputs[k] === 'string') salida.push([lista, n.inputs[k]]);
    }
    return salida;
  }
  /** ¿Alguno de esos modelos no lo tiene ComfyUI? */
  const faltaModelo = (cargas, catalogo) => cargas.some(([lista, archivo]) => !perfilesLib.enLista(catalogo[lista], archivo));

  /** FEAT-219 — Un `origen` de propia: `{ tipo: 'comfyui' | 'archivo', nombre }` de 1 a 80 sin controles, o `null`. */
  const origenValido = (o) => (esObjeto(o) && ['comfyui', 'archivo'].includes(o.tipo) && typeof o.nombre === 'string' && o.nombre.length >= 1 && o.nombre.length <= 80 && !CONTROLES.test(o.nombre) ? { tipo: o.tipo, nombre: o.nombre } : null);

  /**
   * FEAT-219 — Lo que dice la lista de una propia, derivado de su archivo y en memoria por su nombre, `mtime` y tamaño:
   * nunca el archivo parseado (200 propias de 5 MB no quedan en memoria).
   */
  const cacheFilas = new Map();
  function derivadoDePropia(pid) {
    let st = null;
    try { st = fs.statSync(rutaPropia(pid)); } catch {}
    if (!st || !st.isFile()) { cacheFilas.delete(pid); return null; }
    const c = cacheFilas.get(pid);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.fila;
    const o = leerPropia(pid);
    if (!o || !esObjeto(o.grafo)) { cacheFilas.delete(pid); return null; }
    const conWorkflow = o.workflow !== undefined && workflowLib.formaDeWorkflow(o.workflow).ok;
    // `baseImagen` y `conBase` salen del mismo helper, para que no se contradigan (§3.2).
    const cargadores = (conWorkflow ? cargadoresDeNivelSuperior : cargadoresDe)(o.grafo);
    const fila = {
      nombre: String(o.nombre || '').slice(0, 80), creada: typeof o.creada === 'string' ? o.creada : null,
      clases: [...new Set(Object.values(o.grafo).filter(esObjeto).map((n) => n.class_type))], cargas: cargasDe(o.grafo),
      conBase: cargadores.length > 0, baseImagen: !cargadores.length ? 'no' : conWorkflow ? 'opcional' : 'requerida',
      conWorkflow, origen: origenValido(o.origen), conDisposicion: validada(o.disposicion) !== null,
      conDisposicionWorkflow: conWorkflow && workflowLib.disposicionDeWorkflow(o.workflow) !== null,
      // FEAT-221 — Lo que hace falta para decir si el refinador puede elegirla (con las marcas de la biblioteca), sin el grafo.
      resumen: flujosLib.resumenDeGrafo(o.grafo)
    };
    cacheFilas.set(pid, { mtimeMs: st.mtimeMs, size: st.size, fila });
    return fila;
  }

  /** 2.25.1 — La lista de la galería («Taller…»): con el catálogo de la caché o, si no está, pedido. */
  async function listarPlantillas() {
    const ap = activo(); if (ap) return ap;
    return plantillas(await catalogoVigente(leerConfig().comfyui.url));
  }

  function plantillas(conCatalogo) {
    const ap = activo(); if (ap) return ap;
    const config = leerConfig();
    const catalogo = conCatalogo !== undefined ? conCatalogo : catalogoDe(config.comfyui.url);
    // FEAT-219 — Cada fila suma lo de la biblioteca: su carpeta, sus usos, cuándo se usó y la última que se quedó.
    const b = biblio.leer();
    const lista = CASOS.map((caso) => {
      const est = casosLib.estadoComfyui(config, caso, catalogo);
      return {
        id: `plugin:${caso}`, nombre: NOMBRE_CASO[caso].replace(/^./, (x) => x.toUpperCase()), caso, perfil: est.perfil ? est.perfil.id : null, modelo: est.modelo || null,
        conBase: caso !== 'nueva', baseImagen: caso !== 'nueva' ? 'requerida' : 'no', disponible: Boolean(catalogo) && est.puede, motivo: !catalogo ? 'ComfyUI no respondió' : est.puede ? null : est.motivo,
        ...marcasDeFila(disposicionLib.claveDeResuelto(est.resuelto), config), ...biblio.datosDe(b, `plugin:${caso}`)
      };
    });
    lista.push({ ...filaRetoqueAMano(config, catalogo), baseImagen: 'requerida', ...biblio.datosDe(b, 'plugin:retoque-a-mano') });
    lista.push({ ...filaAmpliar(config, catalogo), baseImagen: 'requerida', ...biblio.datosDe(b, 'plugin:ampliar') });
    // FEAT-246 — Desde «Taller…» la base es una de la galería; una foto del disco entra solo por «Restaurar una foto…».
    lista.push({ ...filaRestaurar(config, catalogo), baseImagen: 'requerida', ...biblio.datosDe(b, 'plugin:restaurar') });
    lista.push({ ...filaReparar(config, catalogo), baseImagen: 'requerida', ...biblio.datosDe(b, 'plugin:reparar') });
    let nombres = [];
    try { nombres = fs.readdirSync(dirPlantillas); } catch {}
    const vistas = new Set();
    for (const f of nombres) {
      const m = /^([a-z0-9]{16})\.json$/.exec(f);
      const d = m ? derivadoDePropia(m[1]) : null;
      if (!d) continue;
      vistas.add(m[1]);
      const faltan = catalogo ? d.clases.filter((cl) => !catalogo.nodos.has(cl)) : [];
      const sinModelo = catalogo ? faltaModelo(d.cargas, catalogo) : false;
      lista.push({
        id: `propia:${m[1]}`, nombre: d.nombre, caso: null, perfil: null, modelo: null, conBase: d.conBase, baseImagen: d.baseImagen,
        disponible: Boolean(catalogo) && !faltan.length && !sinModelo, motivo: !catalogo ? 'ComfyUI no respondió' : faltan.length ? 'faltan nodos de ComfyUI' : sinModelo ? 'falta el modelo' : null, creada: d.creada,
        conDisposicion: d.conDisposicion, conWorkflow: d.conWorkflow, conDisposicionWorkflow: d.conDisposicionWorkflow, ...(d.origen ? { origen: d.origen } : {}),
        ...biblio.datosDe(b, `propia:${m[1]}`), ...elegibilidad(d, b.items[`propia:${m[1]}`]),
        // FEAT-222 — Si las LoRAs de Ajustes entran cuando el refinador la elige (solo en las propias).
        conLoras: !(b.items[`propia:${m[1]}`] && b.items[`propia:${m[1]}`].sinLoras)
      });
    }
    for (const k of [...cacheFilas.keys()]) if (!vistas.has(k)) cacheFilas.delete(k);
    // FEAT-221 — `flujos` es la señal del modal: el plugin sabe que el refinador elija entre las propias.
    // FEAT-222 — `loras`: y que con una elegida entren las LoRAs de Ajustes (la casilla «Con LoRAs»).
    return { ok: true, plantillas: lista, biblioteca: { carpetas: b.carpetas }, flujos: { tope: flujosLib.TOPE_FLUJOS, loras: true } };
  }

  /** FEAT-221 — Si el refinador puede elegir esta propia: `motivoNoElegible`, qué nodos hace falta elegir y los de texto. */
  function elegibilidad(d, it) {
    const v = flujosLib.validarPropia(d.resumen, it && it.marcas ? it.marcas : null);
    return { motivoNoElegible: v.ok ? null : v.motivo, necesita: v.ok ? [] : v.necesita, nodosDeTexto: flujosLib.nodosDeTexto(d.resumen) };
  }

  /**
   * FEAT-221 — Los grafos de las propias que el refinador puede elegir, aparte del caché de la lista (que no los guarda):
   * hasta `TOPE_FLUJOS`, por `mtime` y tamaño. `statSync` en cada llamada: una propia borrada no vuelve.
   */
  const cacheGrafos = new Map();
  function grafoDePropia(pid) {
    let st = null;
    try { st = fs.statSync(rutaPropia(pid)); } catch {}
    if (!st || !st.isFile()) { cacheGrafos.delete(pid); return null; }
    const c = cacheGrafos.get(pid);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.v;
    const o = leerPropia(pid);
    cacheGrafos.delete(pid);
    if (!o || !esObjeto(o.grafo)) return null;
    const v = { nombre: String(o.nombre || '').slice(0, 80), grafo: o.grafo };
    cacheGrafos.set(pid, { mtimeMs: st.mtimeMs, size: st.size, v });
    while (cacheGrafos.size > flujosLib.TOPE_FLUJOS) cacheGrafos.delete(cacheGrafos.keys().next().value);
    return v;
  }

  /**
   * FEAT-221 — Lo que la cola le ofrece al refinador: `[{ ref, nombre, para, grafo, marcas }]`, hasta `TOPE_FLUJOS`, de las
   * propias marcadas que existen. Con el taller apagado, `[]`. Quien lo usa no toca el grafo (`flujoDePropia` lo copia).
   */
  function flujosElegibles() {
    try { if (activo()) return []; } catch { return []; }
    const b = biblio.leer();
    const salida = [];
    for (const [k, it] of Object.entries(b.items)) {
      if (salida.length >= flujosLib.TOPE_FLUJOS) break;
      const m = /^propia:([a-z0-9]{16})$/.exec(k);
      if (!m || !it.elegible || !it.para) continue;
      const g = grafoDePropia(m[1]);
      if (g) salida.push({ ref: k, nombre: g.nombre, para: it.para, grafo: g.grafo, marcas: it.marcas || null, conLoras: !it.sinLoras });
    }
    return salida;
  }

  /**
   * FEAT-221 — `POST /taller/biblioteca:elegible` con `{ id, elegible, para?, marcas? }`. Con `true`: una propia que existe,
   * con «para qué sirve», que `validarPropia` acepta con las `marcas` del cuerpo (las que se escriben) y sin pasar el tope
   * (409). Con `false`: se borran `elegible` y `marcas`, y `para` queda. `{ ok, id, elegible, para, conLoras }`.
   * FEAT-222 — `conLoras?` (con `true`): `false` guarda `sinLoras`, `true` lo borra; sin la clave, queda lo guardado (un
   * Desktop que no la conoce no la pisa). Con `false` se ignora y `sinLoras` se conserva, como `para`.
   */
  function elegible(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const m = /^propia:([a-z0-9]{16})$/.exec(String(c.id || ''));
    if (!m) return no(400, 'id', 'Solo una plantilla propia la puede elegir el refinador.');
    if (typeof c.elegible !== 'boolean') return no(400, 'elegible', 'elegible tiene que ser true o false.');
    if (c.conLoras !== undefined && typeof c.conLoras !== 'boolean') return no(400, 'conLoras', 'conLoras tiene que ser true o false.');
    if (!c.elegible) {
      return biblio.con((b) => {
        const it = b.items[c.id];
        if (it) { delete it.elegible; delete it.marcas; }
        return { ok: true, id: c.id, elegible: false, para: it && it.para ? it.para : null, conLoras: !(it && it.sinLoras) };
      }, { critico: true });
    }
    const d = derivadoDePropia(m[1]);
    if (!d) return no(404, 'no-existe', 'Esa plantilla ya no está.');
    const malPara = flujosLib.formaDePara(c.para);
    if (malPara) return no(400, 'para', `«Para qué sirve» ${malPara}.`);
    let marcas = null;
    if (c.marcas !== undefined && c.marcas !== null) {
      marcas = marcasValidas(c.marcas);
      if (!marcas) return no(400, 'marcas', 'marcas tiene que ser { prompt?, negativo? } con ids de nodo.');
    }
    const v = flujosLib.validarPropia(d.resumen, marcas);
    if (!v.ok) return { ...no(400, v.necesita.length ? 'marcas' : 'grafo', `El refinador no la puede elegir: ${v.motivo}.`), necesita: v.necesita };
    return biblio.con((b) => {
      // El tope cuenta solo las propias que existen (detalle 5).
      const otras = Object.entries(b.items).filter(([k, it]) => k !== c.id && it.elegible && k.startsWith('propia:') && fs.existsSync(rutaPropia(k.slice(7)))).length;
      if (otras >= flujosLib.TOPE_FLUJOS) return no(409, 'tope', `El refinador ya puede elegir ${flujosLib.TOPE_FLUJOS} plantillas: desmarcá alguna.`);
      const it = biblio.itemSiCabe(b, c.id);
      if (!it) return no(409, 'tope', `La biblioteca ya recuerda ${TOPE_ITEMS} entradas.`);
      it.elegible = true;
      it.para = c.para.trim();
      if (marcas) it.marcas = marcas; else delete it.marcas;
      if (c.conLoras === false) it.sinLoras = true; else if (c.conLoras === true) delete it.sinLoras;
      return { ok: true, id: c.id, elegible: true, para: it.para, conLoras: !it.sinLoras };
    }, { critico: true });
  }

  function guardarPlantilla(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const nombre = typeof c.nombre === 'string' ? c.nombre.trim() : '';
    if (!nombre || nombre.length > 80 || CONTROLES.test(nombre)) return no(400, 'nombre', 'El nombre tiene que tener de 1 a 80 caracteres.');
    const forma = flujosLib.formaDeGrafo(c.grafo);
    if (!forma.ok) return no(400, 'grafo', forma.motivo);
    if (cuantasPropias() >= TOPE_PLANTILLAS) return no(409, 'tope', `Ya hay ${TOPE_PLANTILLAS} plantillas: borrá alguna.`);
    // FEAT-217 — «Siempre» no depende de un tope visual: si la disposición no vale, la plantilla se guarda sin ella.
    let disposicion = null;
    let sinDisposicion = null;
    if (c.disposicion !== undefined && c.disposicion !== null) {
      const v = disposicionLib.validarDisposicion(c.disposicion);
      if (v.ok) disposicion = v.disposicion; else sinDisposicion = `${v.campo} ${v.motivo}`;
    }
    // FEAT-219 — El workflow entero (formato UI): si no vale, se guarda sin él. El prefijo del taller no queda guardado (§4.2).
    let workflow = null;
    let sinWorkflow = null;
    if (c.workflow !== undefined && c.workflow !== null) {
      const f = workflowLib.formaDeWorkflow(c.workflow);
      if (f.ok) workflow = workflowLib.sinPrefijoEnWorkflow(c.workflow); else sinWorkflow = String(f.motivo || 'no vale').replace(/\.$/, '');
    }
    // Un origen que no vale se descarta: la plantilla se guarda igual.
    const origen = origenValido(c.origen);
    const grafo = workflowLib.sinPrefijoEnGrafo(c.grafo);
    const id = id16();
    const creada = ahora().toISOString();
    // En este orden y cada campo solo si existe (las aserciones de orden de FEAT-217 siguen valiendo).
    const armarTexto = () => textoDePropia({ nombre, grafo, ...(workflow ? { workflow } : {}), ...(disposicion ? { disposicion } : {}), creada, ...(origen ? { origen } : {}) });
    let texto = armarTexto();
    // El archivo nunca pasa el tope con que se lee: primero se saca el workflow y después la disposición (el grafo va hasta
    // 2 MB, por formaDeGrafo).
    if (workflow && Buffer.byteLength(texto) > TP) { workflow = null; sinWorkflow = `la plantilla con su workflow pasaría los ${mbDe(TP)} MB`; texto = armarTexto(); }
    if (disposicion && Buffer.byteLength(texto) > TP) { disposicion = null; sinDisposicion = `la plantilla con su disposición pasaría los ${mbDe(TP)} MB`; texto = armarTexto(); }
    // Una que ni así entra no se escribe: quedaría en disco sin que se pueda leer.
    if (Buffer.byteLength(texto) > TP) return no(413, 'grande', `La plantilla pasaría los ${mbDe(TP)} MB: no se guardó.`);
    fs.mkdirSync(dirPlantillas, { recursive: true });
    archivos.escribirAtomico(path.join(dirPlantillas, `${id}.json`), texto);
    // `motivo` es el de la disposición (como en FEAT-217) o, si solo faltó el workflow, el del workflow; cada uno va además
    // en su propio campo.
    const motivoDisposicion = sinDisposicion ? `La disposición no vale (${sinDisposicion}): se guardó sin ella.` : null;
    const motivoWorkflow = sinWorkflow ? `El workflow no vale (${sinWorkflow}): se guardó sin él.` : null;
    return {
      ok: true, id: `propia:${id}`,
      ...(motivoDisposicion || motivoWorkflow ? { motivo: motivoDisposicion || motivoWorkflow } : {}),
      ...(sinDisposicion ? { sinDisposicion: true, motivoDisposicion } : {}),
      ...(sinWorkflow ? { sinWorkflow: true, motivoWorkflow } : {})
    };
  }

  function borrarPlantilla(c = {}) {
    const ap = activo(); if (ap) return ap;
    const m = esObjeto(c) ? /^propia:([a-z0-9]{16})$/.exec(String(c.id || '')) : null;
    if (!m || !RE_PROPIA.test(m[1])) return no(400, 'id', 'No es una plantilla propia.');
    const ruta = path.join(dirPlantillas, `${m[1]}.json`);
    if (!fs.existsSync(ruta)) return no(404, 'no-existe', 'Esa plantilla ya no está.');
    fs.rmSync(ruta, { force: true });
    cacheDisposicionPropia.delete(m[1]);
    cacheFilas.delete(m[1]);
    cacheGrafos.delete(m[1]);
    // FEAT-219 — Y su entrada de la biblioteca.
    biblio.con((b) => { if (!b.items[`propia:${m[1]}`]) return { ok: false }; delete b.items[`propia:${m[1]}`]; return { ok: true }; });
    return { ok: true };
  }

  // ---------------------------------------------------------------- FEAT-219 — La biblioteca.
  function cuantasPropias() {
    try { return fs.readdirSync(dirPlantillas).filter((f) => /^[a-z0-9]{16}\.json$/.test(f)).length; } catch { return 0; }
  }
  /** Una propia por su id de la lista (`propia:<id16>`): `{ ok, pid, o }` o un error. */
  function propiaDe(id) {
    const m = /^propia:([a-z0-9]{16})$/.exec(String(id || ''));
    if (!m) return no(400, 'id', 'No es una plantilla propia.');
    const o = leerPropia(m[1]);
    return o && esObjeto(o.grafo) ? { ok: true, pid: m[1], o } : no(404, 'no-existe', 'Esa plantilla ya no está.');
  }
  const nombreDePlantilla = (n) => { const t = typeof n === 'string' ? n.trim() : ''; return t && t.length <= 80 && !CONTROLES.test(t) ? t : null; };

  /** `POST /taller/plantillas:renombrar` con `{ id, nombre }`, solo propias. */
  function renombrarPlantilla(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const p = propiaDe(c.id);
    if (!p.ok) return p;
    const nombre = nombreDePlantilla(c.nombre);
    if (!nombre) return no(400, 'nombre', 'El nombre tiene que tener de 1 a 80 caracteres.');
    if (Buffer.byteLength(textoDePropia({ ...p.o, nombre })) > TP) return no(413, 'grande', `La plantilla pasaría los ${mbDe(TP)} MB: no se renombró.`);
    escribirPropia(p.pid, { ...p.o, nombre });
    return { ok: true, id: `propia:${p.pid}`, nombre };
  }

  /** `POST /taller/plantillas:duplicar` con `{ id }`, solo propias: «<nombre> (copia)», en su misma carpeta y sin usos. */
  function duplicarPlantilla(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const p = propiaDe(c.id);
    if (!p.ok) return p;
    if (cuantasPropias() >= TOPE_PLANTILLAS) return no(409, 'tope', `Ya hay ${TOPE_PLANTILLAS} plantillas: borrá alguna.`);
    const o = p.o;
    const nombre = `${String(o.nombre || 'plantilla').slice(0, 80)} (copia)`.slice(0, 80).trim();
    const workflow = o.workflow !== undefined && workflowLib.formaDeWorkflow(o.workflow).ok ? o.workflow : null;
    const disposicion = validada(o.disposicion);
    const origen = origenValido(o.origen);
    const copia = { nombre, grafo: o.grafo, ...(workflow ? { workflow } : {}), ...(disposicion ? { disposicion } : {}), creada: ahora().toISOString(), ...(origen ? { origen } : {}) };
    if (Buffer.byteLength(textoDePropia(copia)) > TP) return no(413, 'grande', `La copia pasaría los ${mbDe(TP)} MB: no se duplicó.`);
    const id = id16();
    escribirPropia(id, copia);
    biblio.con((b) => {
      const vieja = b.items[`propia:${p.pid}`];
      if (!vieja || !vieja.carpeta) return { ok: false };
      const it = biblio.itemSiCabe(b, `propia:${id}`);
      if (!it) return { ok: false };
      it.carpeta = vieja.carpeta;
      return { ok: true };
    });
    return { ok: true, id: `propia:${id}`, nombre };
  }

  /** `POST /taller/biblioteca:carpeta` con `{ accion: 'crear' | 'renombrar' | 'borrar', id?, nombre? }`. */
  function carpeta(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c) || !['crear', 'renombrar', 'borrar'].includes(c.accion)) return no(400, 'accion', 'accion tiene que ser crear, renombrar o borrar.');
    return biblio.con((b) => {
      if (c.accion === 'borrar') {
        const i = b.carpetas.findIndex((x) => x.id === c.id);
        if (i < 0) return no(404, 'no-existe', 'Esa carpeta ya no está.');
        b.carpetas.splice(i, 1);
        // Sus entradas pasan a «Sin carpeta».
        for (const it of Object.values(b.items)) if (it.carpeta === c.id) it.carpeta = null;
        return { ok: true, carpetas: b.carpetas };
      }
      const nombre = nombreDeCarpeta(c.nombre);
      if (!nombre) return no(400, 'nombre', 'El nombre de la carpeta tiene que tener de 1 a 40 caracteres.');
      const k = c.accion === 'renombrar' ? b.carpetas.find((x) => x.id === c.id) : null;
      if (c.accion === 'renombrar' && !k) return no(404, 'no-existe', 'Esa carpeta ya no está.');
      if (b.carpetas.some((x) => x !== k && x.nombre.toLowerCase() === nombre.toLowerCase())) return no(409, 'repetida', 'Ya hay una carpeta con ese nombre.');
      if (k) { k.nombre = nombre; return { ok: true, id: k.id, carpetas: b.carpetas }; }
      if (b.carpetas.length >= TOPE_CARPETAS) return no(409, 'tope', `Ya hay ${TOPE_CARPETAS} carpetas: borrá alguna.`);
      const id = biblio.nuevaCarpeta();
      b.carpetas.push({ id, nombre });
      return { ok: true, id, carpetas: b.carpetas };
    }, { critico: true });
  }

  /**
   * `POST /taller/biblioteca:mover` con `{ clave, carpeta }` (`carpeta: null` es «Sin carpeta»). Solo para claves que existen:
   * una del plugin, una propia cuyo archivo está, o un workflow que salió en la última lista de ComfyUI.
   */
  function mover(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c) || !claveDeBiblioteca(c.clave)) return no(400, 'clave', 'No es una entrada de la biblioteca.');
    if (c.carpeta !== null && typeof c.carpeta !== 'string') return no(400, 'carpeta', 'carpeta tiene que ser el id de una carpeta o null.');
    const existe = c.clave.startsWith('plugin:') || (c.clave.startsWith('propia:') ? fs.existsSync(rutaPropia(c.clave.slice(7))) : listaComfy.has(c.clave));
    if (!existe) return no(404, 'no-existe', 'Esa entrada ya no está.');
    return biblio.con((b) => {
      if (c.carpeta !== null && !b.carpetas.some((x) => x.id === c.carpeta)) return no(404, 'no-existe', 'Esa carpeta ya no está.');
      const it = biblio.itemSiCabe(b, c.clave);
      if (!it) return no(409, 'tope', `La biblioteca ya recuerda ${TOPE_ITEMS} entradas.`);
      it.carpeta = c.carpeta;
      return { ok: true };
    }, { critico: true });
  }

  /** Los workflows que salieron en la última lista de ComfyUI (para `mover`). */
  let listaComfy = new Set();

  /** La lista de `workflows/` de ComfyUI: `{ ok, lista: [{ path, size, modified }], sinCarpeta? }` o 503 `sin-comfy`. */
  async function listaDeUserdata(config) {
    const apagado = () => no(503, 'sin-comfy', 'ComfyUI está apagado: sus workflows no se ven.');
    let r;
    try { r = await pedir(config, '/api/userdata?dir=workflows&recurse=true&full_info=true'); } catch { return apagado(); }
    // Sin `workflows/` todavía (uno recién instalado): 404 «Directory not found».
    if (r.status === 404) return { ok: true, lista: [], sinCarpeta: true };
    if (!r.ok) return apagado();
    let v = null;
    try { const bytes = await leerHasta(r, TOPE_LISTA_BYTES); v = bytes ? JSON.parse(bytes.toString('utf8')) : null; } catch {}
    if (!Array.isArray(v)) return no(503, 'sin-comfy', 'ComfyUI no dio la lista de sus workflows.');
    const lista = v.filter((f) => esObjeto(f) && workflowLib.rutaWorkflowValida(f.path))
      .map((f) => ({ path: f.path, size: Number.isFinite(f.size) ? f.size : null, modified: Number.isFinite(f.modified) && f.modified > 0 && f.modified <= 8.64e15 ? f.modified : 0 }));
    return { ok: true, lista };
  }

  /**
   * `GET /taller/workflows`: los de `workflows/` de ComfyUI, en vivo y sin copiarlos. No levanta ComfyUI. Ordenados por
   * fecha, hasta 500 (`truncada` si había más). Las entradas `comfyui:` de la biblioteca cuyo archivo ya no está se podan
   * solo con una lista que salió bien y entera.
   */
  async function listarWorkflows() {
    const ap = activo(); if (ap) return ap;
    const config = leerConfig();
    if (!esLoopbackDe(config)) return no(409, 'no-loopback', 'ComfyUI tiene que estar en esta máquina.');
    const l = await listaDeUserdata(config);
    if (!l.ok) return l;
    const todas = l.lista.slice().sort((x, y) => y.modified - x.modified);
    const truncada = todas.length > TOPE_LISTA_WORKFLOWS;
    const vistas = todas.slice(0, TOPE_LISTA_WORKFLOWS);
    listaComfy = new Set(vistas.map((f) => `comfyui:${f.path}`));
    if (!truncada && !l.sinCarpeta) {
      biblio.con((b) => {
        const fuera = Object.keys(b.items).filter((k) => k.startsWith('comfyui:') && !listaComfy.has(k));
        for (const k of fuera) delete b.items[k];
        return fuera.length ? { ok: true } : { ok: false };
      });
    }
    const b = biblio.leer();
    const workflows = vistas.map((f) => {
      const i = f.path.lastIndexOf('/');
      return {
        id: `comfyui:${f.path}`, ruta: f.path, nombre: workflowLib.nombreDeRuta(f.path).slice(0, 80), carpetaComfy: i < 0 ? '' : f.path.slice(0, i),
        tamano: f.size, modificado: f.modified > 0 ? new Date(f.modified).toISOString() : null, ...biblio.datosDe(b, `comfyui:${f.path}`)
      };
    });
    return { ok: true, workflows, truncada };
  }

  /**
   * Exporta un workflow a `workflows/` de ComfyUI (§5): nunca pisa sin `reemplazar`. Mira primero la lista (así un nombre
   * que ya está no sube 2 MB para recibir el 409) y después escribe con `overwrite=false`.
   */
  async function exportarWorkflow(config, nombre, workflow, reemplazar) {
    if (!esLoopbackDe(config)) return no(409, 'no-loopback', 'ComfyUI tiene que estar en esta máquina.');
    if (reemplazar !== undefined && typeof reemplazar !== 'boolean') return no(400, 'reemplazar', 'reemplazar tiene que ser true o false.');
    const n = workflowLib.nombreDeExportacion(nombre);
    if (!n.ok) return no(400, 'nombre', n.motivo);
    const yaExiste = () => no(409, 'ya-existe', `Ya hay un workflow «${n.archivo.replace(/\.json$/i, '')}» en ComfyUI.`);
    const existe = async () => { const l = await listaDeUserdata(config); return l.ok ? l.lista.some((f) => f.path.toLowerCase() === n.archivo.toLowerCase()) : null; };
    if (!reemplazar) {
      const e = await existe();
      if (e === null) return no(503, 'sin-comfy', 'ComfyUI está apagado: no se puede exportar.');
      if (e) return yaExiste();
    }
    const cuerpo = JSON.stringify(workflowLib.sinPrefijoEnWorkflow(workflow));
    let r;
    try {
      r = await pedir(config, `/api/userdata/${encodeURIComponent(`workflows/${n.archivo}`)}?overwrite=${reemplazar ? 'true' : 'false'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cuerpo });
    } catch {
      // Un corte: si la lista lo muestra, ya está (o se creó en el medio). También con `reemplazar`: no se sabe si es el
      // nuestro, y la barra vuelve a preguntar.
      return (await existe()) ? yaExiste() : no(503, 'sin-comfy', 'ComfyUI no respondió al exportar.');
    }
    if (r.status === 409) return yaExiste();
    if (r.status === 400) return no(400, 'nombre', 'ComfyUI no aceptó ese nombre.');
    if (!r.ok) return no(503, 'sin-comfy', `ComfyUI respondió ${r.status} al exportar.`);
    return { ok: true, nombre: n.archivo.replace(/\.json$/i, ''), ruta: n.archivo };
  }

  /** `POST /taller/plantillas:exportar` con `{ id, nombre, reemplazar? }`: una propia con su workflow, sin abrirla. */
  async function exportarPlantilla(c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const p = propiaDe(c.id);
    if (!p.ok) return p;
    if (p.o.workflow === undefined || !workflowLib.formaDeWorkflow(p.o.workflow).ok) return no(409, 'sin-workflow', 'Esta plantilla no tiene su workflow guardado: abrila y exportala desde la barra.');
    return exportarWorkflow(leerConfig(), c.nombre, p.o.workflow, c.reemplazar);
  }

  /** `POST /taller/<sesion>:exportar` con `{ nombre, workflow, reemplazar? }`: la página, como está. */
  async function exportarSesion(id, c = {}) {
    const ap = activo(); if (ap) return ap;
    if (!RE_SESION.test(String(id))) return no(400, 'sesion', 'No es una sesión.');
    if (!sesiones.get(id)) return no(404, 'no-existe', 'Esa sesión no está.');
    if (!esObjeto(c)) return no(400, 'cuerpo', 'Falta el pedido.');
    const f = workflowLib.formaDeWorkflow(c.workflow);
    if (!f.ok) return no(400, 'workflow', f.motivo);
    return exportarWorkflow(leerConfig(), c.nombre, c.workflow, c.reemplazar);
  }

  /** `GET /taller/<sesion>/workflow`: el workflow de esa sesión (para «Volver al original»), o 404. */
  function workflowDeLaSesion(id) {
    const ap = activo(); if (ap) return ap;
    if (!RE_SESION.test(String(id))) return no(400, 'sesion', 'No es una sesión.');
    const s = sesiones.get(id);
    if (!s) return no(404, 'no-existe', 'Esa sesión no está.');
    const w = workflowDeSesion(s);
    return w ? { ok: true, workflow: w } : no(404, 'sin-workflow', 'Esa sesión no tiene workflow.');
  }

  // ---------------------------------------------------------------- «Que lo prepare el alma».
  /** Lo deja la cola en lugar de generar. `{ ok, id }`. */
  function preparar(datos) {
    const id = `p-${id16()}`;
    // La semilla se elige al prepararlo: abrirlo dos veces da el mismo flujo.
    const semilla = Number.isInteger(datos.semilla) ? datos.semilla : crypto.randomInt(0, 2 ** 31);
    fs.mkdirSync(dirPreparados, { recursive: true });
    archivos.escribirAtomico(path.join(dirPreparados, `${id}.json`), `${JSON.stringify({ ...datos, semilla, id, creada: ahora().toISOString() })}\n`);
    publicar(`sujeto:${datos.clave}`, 'taller.preparado', { id, alma: datos.clave, tareaId: datos.tareaId, ok: true });
    return { ok: true, id };
  }

  function fallo({ tareaId, clave, codigo }) {
    fallos.set(tareaId, { codigo: String(codigo || 'error').slice(0, 40), alma: clave });
    while (fallos.size > TOPE_FALLOS) fallos.delete(fallos.keys().next().value);
    try { fs.mkdirSync(dirPreparados, { recursive: true }); archivos.escribirAtomico(rutaFallos, `${JSON.stringify([...fallos])}\n`); } catch {}
    publicar(`sujeto:${clave}`, 'taller.preparado', { alma: clave, tareaId, ok: false, codigo: String(codigo || 'error').slice(0, 40) });
  }

  function leerPreparados() {
    let nombres = [];
    try { nombres = fs.readdirSync(dirPreparados); } catch { return []; }
    return nombres.filter((f) => /^p-[a-z0-9]{16}\.json$/.test(f)).map((f) => leerJsonSeguro(path.join(dirPreparados, f))).filter((p) => p && RE_PREPARADO.test(String(p.id)));
  }
  const vigente = (p) => ms() - Date.parse(p.creada || 0) < PREPARADO_MS;

  /** `GET /taller/preparados?tareaId=`: el preparado de ese turno (o su fallo), sin depender del evento. */
  function preparadoDe(tareaId) {
    const ap = activo(); if (ap) return ap;
    if (typeof tareaId !== 'string' || !indice.RE_TAREA.test(tareaId)) return no(400, 'tareaId', 'tareaId inválido.');
    const p = leerPreparados().find((x) => x.tareaId === tareaId && vigente(x));
    if (p) return { ok: true, preparado: { id: p.id, alma: p.clave, tareaId, ok: true } };
    const f = fallos.get(tareaId);
    if (f) return { ok: true, preparado: { alma: f.alma, tareaId, ok: false, codigo: f.codigo } };
    return no(404, 'no-existe', 'Ese turno no dejó nada para el taller.');
  }

  // ---------------------------------------------------------------- Lo que mira el resto del daemon.
  /** Las bases de las sesiones vivas y de los preparados: la poda y Borrar no las tocan. */
  function fotosEnUso() {
    return [...vivas().map((s) => s.baseRuta), ...leerPreparados().filter(vigente).map((p) => p.base && p.base.ruta)].filter((r) => typeof r === 'string' && r);
  }

  /** Cuántas sesiones vivas hay (Apagar y Reiniciar no tiran ComfyUI con el taller abierto). */
  const abiertas = () => vivas().length;

  /**
   * 2.26.3 — La carpeta de una sesión en la salida de ComfyUI (`output/lagrange-taller/s-…`): solo las del plugin, con
   * `limpiar_salida` prendido. Las de la ventana (`v-…`) guardan donde diga el flujo del usuario: no se tocan.
   */
  function borrarSalida(salida, id) {
    if (!salida || !RE_SESION.test(String(id))) return;
    const base = path.join(salida, 'lagrange-taller');
    const ruta = indice.rutaDentroDe(base, path.join(base, id));
    if (ruta) { try { fs.rmSync(ruta, { recursive: true, force: true }); } catch {} }
  }

  function barrer() {
    let config = null;
    try { config = leerConfig(); } catch {}
    const salida = config && config.taller && config.taller.limpiar_salida !== false ? carpetaSalida(config) : null;
    for (const s of [...sesiones.values()]) {
      if (s.abierta || ms() - (s.ultimaSenal || 0) < CERRADA_MS) continue;
      try { fs.rmSync(dirDe(s.id), { recursive: true, force: true }); } catch {}
      borrarSalida(salida, s.id);
      sesiones.delete(s.id);
    }
    // Las de sesiones que ya no están (borradas antes de 2.26.3): por su fecha.
    if (salida) {
      const base = path.join(salida, 'lagrange-taller');
      let nombres = [];
      try { nombres = fs.readdirSync(base); } catch {}
      for (const id of nombres) {
        if (!RE_SESION.test(id) || sesiones.has(id)) continue;
        let st = null;
        try { st = fs.statSync(path.join(base, id)); } catch {}
        if (st && st.isDirectory() && ms() - st.mtimeMs >= CERRADA_MS) borrarSalida(salida, id);
      }
    }
    for (const p of leerPreparados()) {
      if (ms() - Date.parse(p.creada || 0) < PREPARADO_MS) continue;
      try { fs.rmSync(path.join(dirPreparados, `${p.id}.json`), { force: true }); } catch {}
    }
  }

  cargar();
  try { barrer(); } catch {}
  relojBarrido = setInterval(() => { try { barrer(); } catch {} }, BARRIDO_MS);
  relojBarrido.unref?.();
  if (vivas().length) arrancarMirada();

  function parar() { clearInterval(reloj); reloj = null; clearInterval(relojBarrido); relojBarrido = null; }

  return {
    abrir, sigue, estado, bytes, quedar, descartar, cerrar, plantillas, listarPlantillas, guardarPlantilla, borrarPlantilla, guardarDisposicion, borrarDisposicion, preparar, fallo, preparadoDe, fotosEnUso, abiertas, barrer, parar,
    // FEAT-219 — La biblioteca y los workflows de ComfyUI.
    renombrarPlantilla, duplicarPlantilla, carpeta, mover, listarWorkflows, exportarPlantilla, exportarSesion, workflowDeLaSesion,
    // FEAT-221 — Lo que el refinador puede elegir.
    elegible, flujosElegibles,
    _vuelta: vuelta, _sesiones: sesiones, _cacheFilas: cacheFilas
  };
}
