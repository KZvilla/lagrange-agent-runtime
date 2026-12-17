'use strict';

/**
 * FEAT-266 — Lo que comparten los grupos del inventario: leer sin seguir enlaces, sumar tamaños con tope y armar un
 * elemento con la forma de §3.2 del plan (docs/future-implementations/feat-266-inventario-de-lo-instalado.md, en el
 * repo de Desktop).
 *
 * Nada de esto consulta un servidor ni lee un secreto: solo el disco.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Las extensiones que cuentan como archivo de modelo en «Lagrange no lo usa». */
const EXT_MODELO = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf|onnx)$/i;
/** Entradas que se recorren como mucho por raíz (§7: el venv de OmniVoice tiene 33 000). */
const TOPE_ENTRADAS = 20000;
/** Filas de «Lagrange no lo usa» por grupo; el total se suma igual. */
const TOPE_SIN_USO = 500;
const ESTADOS = Object.freeze(['presente', 'falta', 'no-configurado', 'desconocido']);

/** `lstat` sin seguir enlaces: `null` si no existe o si es un enlace (un junction también lo es para Node). */
function sinEnlace(p) {
  try {
    const m = fs.lstatSync(p);
    return m.isSymbolicLink() ? null : m;
  } catch {
    return null;
  }
}

const esCarpeta = (p) => { const m = sinEnlace(p); return Boolean(m && m.isDirectory()); };
const esArchivo = (p) => { const m = sinEnlace(p); return Boolean(m && m.isFile()); };

/**
 * Lo que ocupa `raiz` (un archivo o una carpeta), sin seguir enlaces y con tope de entradas.
 * `{ bytes, archivos, cortado }`; `null` si no existe o es un enlace.
 */
function tamanoDe(raiz, { tope = TOPE_ENTRADAS } = {}) {
  const m = sinEnlace(raiz);
  if (!m) return null;
  if (m.isFile()) return { bytes: m.size, archivos: 1, cortado: false };
  let bytes = 0;
  let archivos = 0;
  let vistas = 0;
  const pila = [raiz];
  while (pila.length) {
    const dir = pila.pop();
    let entradas;
    try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entradas) {
      if (++vistas > tope) return { bytes, archivos, cortado: true };
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) pila.push(p);
      else if (e.isFile()) {
        const s = sinEnlace(p);
        if (s) { bytes += s.size; archivos += 1; }
      }
    }
  }
  return { bytes, archivos, cortado: false };
}

/**
 * Un nombre relativo seguro (`a/b.safetensors` o `a\b.safetensors`) partido en tramos: sin vacíos raros, sin `..`, sin
 * unidad ni ruta absoluta. `null` si no lo es.
 */
function tramos(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 512 || /[:\0]/.test(rel) || /^[\\/]/.test(rel)) return null;
  const t = rel.split(/[\\/]+/).filter((x) => x && x !== '.');
  return t.length && !t.includes('..') ? t : null;
}

/** Una ruta dentro de `base`, comprobando sin enlaces cada tramo que exista. `null` si alguno es un enlace. */
function dentroSinEnlaces(base, partes) {
  let p = base;
  for (const parte of partes) {
    p = path.join(p, parte);
    try {
      if (fs.lstatSync(p).isSymbolicLink()) return null;
    } catch {
      return path.join(base, ...partes); // desde acá no existe: no hay enlace que seguir
    }
  }
  return p;
}

/** Un elemento del inventario con la forma de §3.2. `id` = `<grupo>:<clave>`. */
function elemento({ grupo, clave, nombre, tipo, estado, ruta = null, tamano = null, usos = [], pista = null, descarga = null, detalle = null }) {
  if (!ESTADOS.includes(estado)) throw new Error(`estado inválido: ${estado}`);
  return { id: `${grupo}:${clave}`, nombre, tipo, estado, ruta, tamano, usos: [...new Set(usos)], pista, descarga, detalle };
}

/** Un grupo: ordena «Lagrange no lo usa» por tamaño, corta en `TOPE_SIN_USO` y suma el total. */
function grupo({ id, nombre, carpetas = [], elementos = [], sinUso = [], avisos = [] }) {
  const orden = [...sinUso].sort((a, b) => (b.tamano || 0) - (a.tamano || 0));
  return {
    id, nombre, carpetas, elementos,
    sin_uso: orden.slice(0, TOPE_SIN_USO),
    sin_uso_total: { cantidad: orden.length, bytes: orden.reduce((s, x) => s + (x.tamano || 0), 0) },
    avisos
  };
}

module.exports = { EXT_MODELO, TOPE_ENTRADAS, TOPE_SIN_USO, ESTADOS, sinEnlace, esCarpeta, esArchivo, tamanoDe, tramos, dentroSinEnlaces, elemento, grupo };
