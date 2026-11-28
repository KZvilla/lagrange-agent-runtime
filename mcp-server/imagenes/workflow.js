'use strict';

/**
 * FEAT-219 — El workflow de ComfyUI en formato UI (`app.rootGraph.serialize()`, el del menú Workflow): la forma que se
 * acepta, lo que se lee de él (tipos, cargadores, guardadores y su disposición), el prefijo del taller, y las rutas y
 * nombres de la carpeta `workflows/` de ComfyUI.
 *
 * Lo demás del workflow es de ComfyUI y no se valida: lo convierte el propio ComfyUI al cargarlo en la página.
 */

const disposicionLib = require('./disposicion.js');

const TOPE_BYTES = 2 * 1024 * 1024;
const TOPE_NODOS = 2000;
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;
const RESERVADAS = new Set(['__proto__', 'constructor', 'prototype']);
const RE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const LIMITE_POS = 1e6;
const LIMITE_TAM = 1e5;
/** Los nodos que viven solo en el frontend: no están en el catálogo de ComfyUI ni en `graphToPrompt`. */
const DEL_FRONTEND = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode']);
/** El prefijo con que el taller guarda en la carpeta de una sesión, y el de ComfyUI por defecto. */
const PREFIJO_TALLER = 'lagrange-taller/';
const PREFIJO_COMFYUI = 'ComfyUI';
/** Los nombres que Windows reserva, con o sin extensión. */
const RE_RESERVADO = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finito = (v) => typeof v === 'number' && Number.isFinite(v);
const texto = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && !CONTROLES.test(v);
const mal = (motivo) => ({ ok: false, motivo });

/** Un id de nodo del formato UI: un entero ≥ 0 o un texto de 1 a 100 sin controles ni claves reservadas. */
const idValido = (id) => (Number.isInteger(id) && id >= 0) || (texto(id, 1, 100) && !RESERVADAS.has(id));

/**
 * La forma de un workflow en formato UI. `{ ok: true }` o `{ ok: false, motivo }`. Hasta 2 MB en JSON y 2000 nodos; cada
 * nodo con `id` y `type`; `links` es una lista; `groups`, `extra` y `definitions` (con sus `subgraphs`) tienen su forma si
 * vienen.
 */
function formaDeWorkflow(w) {
  if (!esObjeto(w)) return mal('El workflow tiene que ser un objeto.');
  if (!Array.isArray(w.nodes) || !w.nodes.length) return mal('El workflow no tiene nodos (nodes).');
  if (w.nodes.length > TOPE_NODOS) return mal(`El workflow tiene más de ${TOPE_NODOS} nodos.`);
  for (const n of w.nodes) {
    if (!esObjeto(n)) return mal('Un nodo del workflow no es un objeto.');
    if (!idValido(n.id)) return mal('Un nodo del workflow tiene un id que no vale.');
    if (!texto(n.type, 1, 200)) return mal('Un nodo del workflow tiene un tipo que no vale.');
  }
  if (!Array.isArray(w.links)) return mal('El workflow no tiene sus conexiones (links).');
  if (w.groups !== undefined && !Array.isArray(w.groups)) return mal('Los grupos del workflow no son una lista.');
  if (w.extra !== undefined && !esObjeto(w.extra)) return mal('El extra del workflow no es un objeto.');
  if (w.definitions !== undefined) {
    if (!esObjeto(w.definitions)) return mal('Las definiciones del workflow no son un objeto.');
    const sg = w.definitions.subgraphs;
    if (sg !== undefined) {
      if (!Array.isArray(sg)) return mal('Los subgrafos del workflow no son una lista.');
      if (sg.some((s) => !esObjeto(s) || !Array.isArray(s.nodes))) return mal('Un subgrafo del workflow no tiene sus nodos.');
    }
  }
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(w), 'utf8'); } catch { return mal('El workflow no se puede leer.'); }
  if (bytes > TOPE_BYTES) return mal('El workflow pesa más de 2 MB.');
  return { ok: true };
}

const subgrafos = (w) => (esObjeto(w) && esObjeto(w.definitions) && Array.isArray(w.definitions.subgraphs) ? w.definitions.subgraphs.filter(esObjeto) : []);

/**
 * Los tipos de nodo de un workflow (los de nivel superior y los de sus subgrafos), sin los ids de los subgrafos (un nodo
 * cuyo `type` es un subgrafo) y sin los que viven solo en el frontend.
 */
function tiposDeWorkflow(w) {
  const sg = subgrafos(w);
  const ids = new Set(sg.map((s) => s.id).filter((x) => typeof x === 'string'));
  const tipos = new Set();
  for (const lista of [esObjeto(w) && Array.isArray(w.nodes) ? w.nodes : [], ...sg.map((s) => s.nodes)]) {
    for (const n of lista) if (esObjeto(n) && typeof n.type === 'string' && !ids.has(n.type) && !DEL_FRONTEND.has(n.type)) tipos.add(n.type);
  }
  return [...tipos];
}

const nivelSuperior = (w) => (esObjeto(w) && Array.isArray(w.nodes) ? w.nodes.filter(esObjeto) : []);
/** Un nodo activo: ni silenciado (modo 2) ni puenteado (modo 4). */
const activo = (n) => n.mode === undefined || n.mode === 0;

/** Los `LoadImage` de nivel superior y activos: sus ids, como texto. */
const cargadoresDeWorkflow = (w) => nivelSuperior(w).filter((n) => /LoadImage/.test(String(n.type)) && activo(n)).map((n) => String(n.id));

/** Los `SaveImage` de nivel superior y activos: sus ids, como texto. Vacío quiere decir que el workflow no guarda. */
const guardadoresDeWorkflow = (w) => nivelSuperior(w).filter((n) => n.type === 'SaveImage' && activo(n)).map((n) => String(n.id));

const acotar = (v, min, max) => Math.min(max, Math.max(min, v));
// Solo números de verdad: un null, un booleano o un texto no son una posición (se saltea el nodo o el grupo).
const parFinito = (v) => (Array.isArray(v) && v.length >= 2 && finito(v[0]) && finito(v[1]) ? [v[0], v[1]] : null);
/** Un título de una línea: los controles pasan a espacio y se recorta a 200. */
const unaLinea = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 200) : '');

/**
 * La disposición que trae un workflow (§3.3 del plan): posiciones, tamaños, plegado y colores de los nodos de nivel
 * superior, sus grupos y su vista, con la limpieza de `leer` de FEAT-217 (un nodo o grupo raro se saltea, los números se
 * acotan, los colores que no son #hex y los saltos de línea se limpian) y pasada por `validarDisposicion`. `null` si no
 * queda ninguna que valga (por ejemplo, más de 300 nodos).
 */
function disposicionDeWorkflow(w) {
  if (!esObjeto(w)) return null;
  const nodos = Object.create(null);
  for (const n of nivelSuperior(w)) {
    if (!idValido(n.id) || !texto(n.type, 1, 200)) continue;
    const pos = parFinito(n.pos);
    const tam = parFinito(n.size);
    if (!pos || !tam) continue;
    const id = String(n.id);
    if (RESERVADAS.has(id)) continue;
    const d = { tipo: n.type, pos: pos.map((x) => acotar(x, -LIMITE_POS, LIMITE_POS)), tam: tam.map((x) => acotar(x, 0, LIMITE_TAM)) };
    if (esObjeto(n.flags) && typeof n.flags.collapsed === 'boolean') d.plegado = n.flags.collapsed;
    if (typeof n.color === 'string' && RE_COLOR.test(n.color)) d.color = n.color;
    if (typeof n.bgcolor === 'string' && RE_COLOR.test(n.bgcolor)) d.fondo = n.bgcolor;
    nodos[id] = d;
  }
  const grupos = [];
  for (const g of Array.isArray(w.groups) ? w.groups : []) {
    if (!esObjeto(g) || !Array.isArray(g.bounding) || g.bounding.length !== 4 || !g.bounding.every(finito)) continue;
    const b = g.bounding;
    const grupo = { titulo: unaLinea(g.title), caja: [acotar(b[0], -LIMITE_POS, LIMITE_POS), acotar(b[1], -LIMITE_POS, LIMITE_POS), acotar(b[2], 0, LIMITE_TAM), acotar(b[3], 0, LIMITE_TAM)] };
    if (typeof g.color === 'string' && RE_COLOR.test(g.color)) grupo.color = g.color;
    if (finito(g.font_size)) grupo.letra = Math.round(acotar(g.font_size, 8, 200));
    grupos.push(grupo);
  }
  const d = {};
  if (Object.keys(nodos).length) d.nodos = nodos;
  if (grupos.length) d.grupos = grupos;
  const ds = esObjeto(w.extra) && esObjeto(w.extra.ds) ? w.extra.ds : null;
  const off = ds ? parFinito(ds.offset) : null;
  if (ds && finito(ds.scale) && off) d.vista = { zoom: acotar(ds.scale, 0.1, 10), desplazamiento: off.map((x) => acotar(x, -LIMITE_POS, LIMITE_POS)) };
  const v = disposicionLib.validarDisposicion(d);
  return v.ok ? v.disposicion : null;
}

const delTaller = (v) => typeof v === 'string' && v.startsWith(PREFIJO_TALLER);

/**
 * El prefijo del taller no queda guardado (§4.2): en los `SaveImage` de nivel superior de un grafo en formato API (ids sin
 * `:`), un `filename_prefix` que empieza con `lagrange-taller/` vuelve a `ComfyUI`. Devuelve una copia.
 */
function sinPrefijoEnGrafo(grafo) {
  if (!esObjeto(grafo)) return grafo;
  const g = JSON.parse(JSON.stringify(grafo));
  for (const [id, n] of Object.entries(g)) {
    if (id.includes(':') || !esObjeto(n) || n.class_type !== 'SaveImage' || !esObjeto(n.inputs)) continue;
    if (delTaller(n.inputs.filename_prefix)) n.inputs.filename_prefix = PREFIJO_COMFYUI;
  }
  return g;
}

/** Lo mismo en un workflow en formato UI: el widget del prefijo es `widgets_values[0]` (S0). Devuelve una copia. */
function sinPrefijoEnWorkflow(w) {
  if (!esObjeto(w)) return w;
  const c = JSON.parse(JSON.stringify(w));
  for (const n of nivelSuperior(c)) {
    if (n.type === 'SaveImage' && Array.isArray(n.widgets_values) && delTaller(n.widgets_values[0])) n.widgets_values[0] = PREFIJO_COMFYUI;
  }
  return c;
}

/**
 * Una ruta de `workflows/` que se puede pedir a ComfyUI (§3.1): relativa, de 1 a 300 caracteres, sin `\`, sin `:`, sin
 * controles, sin empezar con `/`, sin segmentos vacíos, `.` ni `..`, y terminada en `.json`. ComfyUI solo impide salir de
 * la carpeta de usuario (S0: `../x.json` se escribe fuera de `workflows/`), así que esta regla es la única defensa.
 */
function rutaWorkflowValida(r) {
  if (!texto(r, 1, 300) || /[\\:]/.test(r) || r.startsWith('/') || !/\.json$/i.test(r)) return false;
  return r.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/**
 * El nombre con que se exporta a `workflows/` (§5): de 1 a 80, sin `/ \ : * ? " < > |` ni controles, sin empezar con `.`,
 * sin terminar en `.` ni en espacio, y que no sea un nombre reservado de Windows. Si no termina en `.json`, se le agrega.
 * `{ ok, archivo }` o `{ ok: false, motivo }`.
 */
function nombreDeExportacion(n) {
  if (typeof n !== 'string' || !n.length || n.length > 80 || CONTROLES.test(n)) return mal('El nombre tiene que tener de 1 a 80 caracteres.');
  if (/[/\\:*?"<>|]/.test(n)) return mal('El nombre no puede tener / \\ : * ? " < > |.');
  if (n.startsWith('.') || /[. ]$/.test(n)) return mal('El nombre no puede empezar con punto ni terminar en punto o espacio.');
  if (RE_RESERVADO.test(n)) return mal('Ese nombre lo reserva Windows.');
  const archivo = /\.json$/i.test(n) ? n : `${n}.json`;
  if (archivo.length > 300) return mal('El nombre es muy largo.');
  return { ok: true, archivo };
}

/** El nombre que se muestra de una ruta de `workflows/`: el archivo sin `.json`. */
const nombreDeRuta = (r) => String(r).split('/').pop().replace(/\.json$/i, '');

module.exports = {
  TOPE_BYTES, TOPE_NODOS, DEL_FRONTEND, PREFIJO_TALLER, PREFIJO_COMFYUI,
  formaDeWorkflow, tiposDeWorkflow, cargadoresDeWorkflow, guardadoresDeWorkflow, disposicionDeWorkflow,
  sinPrefijoEnGrafo, sinPrefijoEnWorkflow, rutaWorkflowValida, nombreDeExportacion, nombreDeRuta
};
