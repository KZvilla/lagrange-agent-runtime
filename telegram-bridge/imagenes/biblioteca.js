/**
 * FEAT-219 — Los datos de la biblioteca del taller: `<taller>/biblioteca.json`, con las carpetas del usuario y, por cada
 * entrada de la lista (`plugin:<caso>`, `propia:<id16>` o `comfyui:<ruta>`), su carpeta, cuántas veces se abrió, cuándo y
 * la última imagen que el usuario se quedó de una sesión abierta desde ella.
 *
 * Todo cambio pasa por `con(fn)`, que lee, aplica y escribe de forma sincrónica (sin un `await` en el medio): así dos
 * pedidos a la vez no pierden lo que escribió el otro. Un error al escribir no hace fallar la operación principal: queda
 * en el log.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const perezoso = (ruta) => { let m = null; return new Proxy({}, { get: (_, k) => (m ||= require(ruta))[k] }); };
const archivos = perezoso('../../mcp-server/almas/archivos.js');
const disposicionLib = perezoso('../../mcp-server/imagenes/disposicion.js');
const workflowLib = perezoso('../../mcp-server/imagenes/workflow.js');
const flujosLib = perezoso('../../mcp-server/imagenes/flujos.js');
const nodosLib = perezoso('../../mcp-server/imagenes/nodos.js');

export const TOPE_CARPETAS = 50;
export const TOPE_ITEMS = 1000;
const TOPE_ARCHIVO = 1024 * 1024;
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;
const RE_CARPETA = /^c-[0-9a-f]{8}$/;
const RE_PLANTILLA = /^(plugin:(nueva|variacion|retoque|edicion|retoque-a-mano|ampliar|restaurar|reparar)|propia:[a-z0-9]{16})$/;
const RE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Una clave de la biblioteca que vale: una plantilla del plugin, una propia o un workflow de ComfyUI. */
export function claveValida(k) {
  if (typeof k !== 'string') return false;
  if (RE_PLANTILLA.test(k)) return true;
  return k.startsWith('comfyui:') && workflowLib.rutaWorkflowValida(k.slice(8));
}

/** Un nombre de carpeta: de 1 a 40 caracteres (recortado), sin controles. El recortado, o `null`. */
export function nombreDeCarpeta(n) {
  const t = typeof n === 'string' ? n.trim() : '';
  return t && t.length <= 40 && !CONTROLES.test(t) ? t : null;
}

const vacia = () => ({ v: 1, carpetas: [], items: Object.create(null) });

/**
 * FEAT-221 — Las marcas de una propia (`{ prompt?, negativo? }`, con ids de nodo; `negativo: null` es «ninguno»), o `null` si
 * no valen. Que el nodo exista en el grafo lo comprueba `validarPropia`.
 */
export function marcasValidas(m) {
  if (!esObjeto(m)) return null;
  const salida = {};
  for (const k of Object.keys(m)) if (k !== 'prompt' && k !== 'negativo') return null;
  if (m.prompt !== undefined) { if (typeof m.prompt !== 'string' || !nodosLib.RE_NODO.test(m.prompt)) return null; salida.prompt = m.prompt; }
  if (m.negativo !== undefined) { if (m.negativo !== null && (typeof m.negativo !== 'string' || !nodosLib.RE_NODO.test(m.negativo))) return null; salida.negativo = m.negativo; }
  return Object.keys(salida).length ? salida : null;
}

/** `refValida` del taller: `{ alma, tareaId, n, intento }` con su forma (se inyecta, para no duplicar la regla). */
export function crearBiblioteca({ dir, log = () => {}, refValida }) {
  const ruta = path.join(dir, 'biblioteca.json');
  // FEAT-221 — Las claves ya avisadas de `elegible` sin `para` (una sola vez cada una).
  const avisadas = new Set();

  /** La biblioteca leída y validada valor por valor (§2.2). Un archivo corrupto cuenta como vacío. */
  function leer() {
    let o = null;
    let existe = false;
    try { existe = fs.statSync(ruta).isFile(); } catch {}
    if (existe) {
      o = disposicionLib.leerJsonHasta(ruta, TOPE_ARCHIVO);
      if (!o) log('[taller] biblioteca.json no se pudo leer: cuenta como vacía y se reescribe con el próximo cambio.');
    }
    const b = vacia();
    if (!o) return b;
    const ids = new Set();
    const nombres = new Set();
    for (const c of Array.isArray(o.carpetas) ? o.carpetas : []) {
      if (b.carpetas.length >= TOPE_CARPETAS) break;
      if (!esObjeto(c) || typeof c.id !== 'string' || !RE_CARPETA.test(c.id) || ids.has(c.id)) continue;
      const nombre = nombreDeCarpeta(c.nombre);
      if (!nombre || nombres.has(nombre.toLowerCase())) continue;
      ids.add(c.id);
      nombres.add(nombre.toLowerCase());
      b.carpetas.push({ id: c.id, nombre });
    }
    let cuantos = 0;
    for (const [k, it] of Object.entries(esObjeto(o.items) ? o.items : {})) {
      if (cuantos >= TOPE_ITEMS) break;
      if (!claveValida(k) || !esObjeto(it)) continue;
      // `usos`: un número o un texto decimal (un array o un booleano no cuentan).
      const usos = typeof it.usos === 'number' || (typeof it.usos === 'string' && /^\d+(\.\d+)?$/.test(it.usos.trim())) ? Number(it.usos) : 0;
      b.items[k] = {
        carpeta: typeof it.carpeta === 'string' && ids.has(it.carpeta) ? it.carpeta : null,
        usos: Number.isFinite(usos) && usos > 0 ? Math.floor(usos) : 0,
        usada: typeof it.usada === 'string' && RE_ISO.test(it.usada) && !Number.isNaN(Date.parse(it.usada)) ? it.usada : null,
        ultima: refValida(it.ultima) ? { alma: it.ultima.alma, tareaId: it.ultima.tareaId, n: it.ultima.n, intento: it.ultima.intento } : null
      };
      // FEAT-221 — Lo que el refinador puede elegir: solo en una propia (una `plugin:` editada a mano no cuenta para el tope).
      if (k.startsWith('propia:')) {
        const para = typeof it.para === 'string' && flujosLib.formaDePara(it.para) === null ? it.para.trim() : null;
        if (para) b.items[k].para = para;
        if (it.elegible === true) {
          if (para) b.items[k].elegible = true;
          else if (!avisadas.has(k)) { avisadas.add(k); log(`[taller] ${k} estaba marcada para el refinador sin «para qué sirve»: se desmarca.`); }
        }
        const marcas = marcasValidas(it.marcas);
        if (marcas && b.items[k].elegible) b.items[k].marcas = marcas;
        // FEAT-222 — Solo `true` cuenta: sin el campo, la plantilla va con las LoRAs de Ajustes.
        if (it.sinLoras === true) b.items[k].sinLoras = true;
      }
      cuantos++;
    }
    return b;
  }

  /** Lo que se escribe: sin las entradas que no dicen nada. */
  function escribir(b) {
    const items = {};
    for (const [k, it] of Object.entries(b.items)) {
      if (!it.carpeta && !it.usos && !it.usada && !it.ultima && !it.elegible && !it.para && !it.marcas && !it.sinLoras) continue;
      items[k] = it;
    }
    fs.mkdirSync(dir, { recursive: true });
    archivos.escribirAtomico(ruta, `${JSON.stringify({ v: 1, carpetas: b.carpetas, items })}\n`);
  }

  /**
   * Lee, aplica `fn(b)` y escribe, todo sincrónico. `fn` devuelve lo que se responde; si devuelve un objeto con
   * `ok: false`, no se escribe. Un error al escribir queda en el log y no cambia la respuesta: la biblioteca acompaña a la
   * operación principal (abrir, quedarse una imagen). Con `critico` (las carpetas y mover, donde escribir es la operación),
   * el error se responde.
   */
  function con(fn, { critico = false } = {}) {
    const b = leer();
    const r = fn(b);
    if (r && r.ok === false) return r;
    try { escribir(b); } catch (err) {
      log(`[taller] no se pudo escribir biblioteca.json: ${String(err && err.message).slice(0, 200)}`);
      if (critico) return { ok: false, status: 500, motivo: 'escritura', mensaje: 'No se pudo guardar la biblioteca.' };
    }
    return r;
  }

  /** La entrada de una clave (la crea vacía). */
  const item = (b, k) => (b.items[k] ||= { carpeta: null, usos: 0, usada: null, ultima: null });
  /** La entrada de una clave, o `null` si es nueva y ya hay TOPE_ITEMS. */
  const itemSiCabe = (b, k) => (b.items[k] || Object.keys(b.items).length < TOPE_ITEMS ? item(b, k) : null);

  /** Lo que dice la lista de una clave. */
  const datosDe = (b, k) => {
    const it = b.items[k];
    return {
      carpeta: it ? it.carpeta : null, usos: it ? it.usos : 0, usada: it ? it.usada : null, ultima: it ? it.ultima : null,
      // FEAT-221 — Si el refinador puede elegirla, para qué sirve y los nodos que eligió el usuario.
      elegible: Boolean(it && it.elegible), para: it && it.para ? it.para : null, marcas: it && it.marcas ? it.marcas : null
    };
  };

  return {
    leer, con, item, itemSiCabe, datosDe,
    nuevaCarpeta: () => `c-${crypto.randomBytes(4).toString('hex')}`
  };
}
