'use strict';

/**
 * FEAT-252 D2 — Los encargos de cambio armados: `<carpeta>/.lagrange/encargos/<nombre>.md`.
 *
 * Los escribe el usuario (o Claude Code en una sesión). Se leen del árbol vivo, aunque no estén commiteados, y al
 * tomarlos se congelan en el encargo: si después se edita el archivo, el encargo que ya corre no cambia.
 *
 *   ---
 *   encargo: json-en-estado          # igual al nombre del archivo
 *   titulo: Agregar --json al comando estado
 *   carpeta: lagrange-cli            # opcional; si está, es la carpeta donde vive
 *   base: main                       # opcional: rama o commit
 *   revision: true                   # opcional
 *   ---
 *   Contexto para todas las tareas (≤2000).
 *
 *   ## 1. Título de la tarea
 *   Detalle (≤2000).
 *   Listo cuando: …
 *   Archivos: …
 *
 * El parser es estricto: lo que no cumple sale en la lista con su motivo y no se puede tomar. El contenido pasa por
 * `escanearPreparado` (R2 F8): un archivo del árbol vivo pudo llegar con un `git pull` o con el merge de un cambio.
 */

const fs = require('node:fs');
const path = require('node:path');
const { escanearPreparado } = require('./escaneo.js');

const DIR = path.join('.lagrange', 'encargos');
const RE_NOMBRE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RE_BASE = /^(?!.*\.\.)(?!-)[A-Za-z0-9._/-]{1,100}$/;
const MAX_ARCHIVO = 16 * 1024;
const MAX_CONTEXTO = 2000;
const MAX_DETALLE = 2000;
const MAX_TITULO = 80;
const MAX_LISTO = 300;
const MAX_ARCHIVOS_LINEA = 300;
// Provisorio (R1 N7): lo calibra el uso; S0 no lo pudo medir.
const MAX_TAREAS = 12;
const MAX_EN_LISTA = 20;
const MAX_POR_CARPETA = 200;
const CLAVES = Object.freeze(['encargo', 'titulo', 'carpeta', 'base', 'revision']);

const mal = (motivo) => ({ ok: false, motivo });

/** `{ ok, preparado }` o `{ ok: false, motivo }`. `nombre`: el del archivo, sin `.md`. */
function parsear(texto, nombre) {
  const crudo = String(texto ?? '').replace(/\r\n/g, '\n');
  if (Buffer.byteLength(crudo, 'utf8') > MAX_ARCHIVO) return mal(`pasa de ${MAX_ARCHIVO / 1024} KB`);
  if (!RE_NOMBRE.test(nombre)) return mal('el nombre del archivo tiene que ser [a-z0-9-], hasta 40');
  const m = crudo.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return mal('falta el encabezado entre --- y ---');
  const cab = {};
  const lineasCab = m[1].split('\n');
  for (let i = 0; i < lineasCab.length; i++) {
    const l = lineasCab[i].replace(/\s+#\s.*$/, '').trim(); // `# comentario`; un «#12» pegado queda
    if (!l || l.startsWith('#')) continue;
    const k = l.match(/^([a-z]+):\s*(.*)$/);
    if (!k) return mal(`encabezado, línea ${i + 2}: se esperaba «clave: valor»`);
    if (!CLAVES.includes(k[1])) return mal(`encabezado: «${k[1]}» no es una clave (${CLAVES.join(', ')})`);
    if (Object.hasOwn(cab, k[1])) return mal(`encabezado: «${k[1]}» está repetida`);
    cab[k[1]] = k[2].trim();
  }
  if (cab.encargo !== nombre) return mal(`«encargo:» tiene que ser «${nombre}», el nombre del archivo`);
  const titulo = (cab.titulo || '').replace(/\s+/g, ' ');
  if (!titulo) return mal('falta «titulo:»');
  if (titulo.length > MAX_TITULO) return mal(`el título tiene ${titulo.length} caracteres y el tope es ${MAX_TITULO}`);
  if (cab.base !== undefined && !RE_BASE.test(cab.base)) return mal('«base:» tiene que ser el nombre de una rama o un commit');
  let revision = null;
  if (cab.revision !== undefined) {
    if (cab.revision !== 'true' && cab.revision !== 'false') return mal('«revision:» es true o false');
    revision = cab.revision === 'true';
  }
  // El cuerpo: el contexto hasta la primera tarea, y las tareas «## N. título».
  const cuerpo = m[2];
  const partes = cuerpo.split(/^##[ \t]+/m);
  const contexto = partes.shift().trim();
  if (contexto.length > MAX_CONTEXTO) return mal(`el contexto tiene ${contexto.length} caracteres y el tope es ${MAX_CONTEXTO}`);
  if (!partes.length) return mal('no tiene tareas («## 1. título»)');
  if (partes.length > MAX_TAREAS) return mal(`son ${partes.length} tareas y el tope es ${MAX_TAREAS}`);
  const tareas = [];
  for (let i = 0; i < partes.length; i++) {
    const [primera, ...resto] = partes[i].split('\n');
    const t = primera.match(/^(\d{1,2})\.\s+(.+)$/);
    if (!t) return mal(`la tarea ${i + 1} tiene que empezar con «## ${i + 1}. título»`);
    if (Number(t[1]) !== i + 1) return mal(`las tareas van numeradas en orden: se esperaba la ${i + 1} y vino la ${t[1]}`);
    const tt = t[2].trim().replace(/\s+/g, ' ');
    if (!tt) return mal(`falta el título de la tarea ${i + 1}`);
    if (tt.length > MAX_TITULO) return mal(`el título de la tarea ${i + 1} tiene ${tt.length} caracteres y el tope es ${MAX_TITULO}`);
    let listo = '';
    let archivos = '';
    const detalle = [];
    for (const l of resto) {
      const ll = l.match(/^\s*listo cuando:\s*(.*)$/i);
      const la = l.match(/^\s*archivos:\s*(.*)$/i);
      if (ll) { if (listo) return mal(`la tarea ${i + 1} tiene dos «Listo cuando:»`); listo = ll[1].trim(); }
      else if (la) { if (archivos) return mal(`la tarea ${i + 1} tiene dos «Archivos:»`); archivos = la[1].trim(); }
      else detalle.push(l);
    }
    const d = detalle.join('\n').trim();
    if (!d) return mal(`falta el detalle de la tarea ${i + 1}`);
    if (d.length > MAX_DETALLE) return mal(`el detalle de la tarea ${i + 1} tiene ${d.length} caracteres y el tope es ${MAX_DETALLE}`);
    if (listo.length > MAX_LISTO) return mal(`el «Listo cuando» de la tarea ${i + 1} tiene ${listo.length} caracteres y el tope es ${MAX_LISTO}`);
    if (archivos.length > MAX_ARCHIVOS_LINEA) return mal(`«Archivos» de la tarea ${i + 1} pasa de ${MAX_ARCHIVOS_LINEA} caracteres`);
    tareas.push({ titulo: tt, detalle: d, ...(listo ? { listo } : {}), ...(archivos ? { archivos } : {}) });
  }
  const e = escanearPreparado(crudo);
  if (!e.ok) return mal(`línea ${e.linea}: ${e.motivo}`);
  return {
    ok: true,
    preparado: {
      nombre, titulo, contexto, tareas,
      ...(cab.carpeta ? { carpeta: cab.carpeta } : {}), ...(cab.base ? { base: cab.base } : {}), ...(revision === null ? {} : { revision })
    }
  };
}

/** Los `.md` de la carpeta de preparados de una carpeta habilitada, sin enlaces. */
function archivosDe(ruta) {
  const dir = path.join(ruta, DIR);
  let entradas;
  try {
    // La carpeta misma y `.lagrange` no pueden ser enlaces: se lee solo lo que vive en el repo.
    for (const d of [path.join(ruta, '.lagrange'), dir]) if (!fs.lstatSync(d).isDirectory()) return [];
    entradas = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entradas.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort();
}

/** Lee y parsea uno. `{ ok, preparado }` o `{ ok: false, motivo }`. */
function leerUno(carpeta, archivo) {
  const nombre = archivo.slice(0, -3);
  const abs = path.join(carpeta.ruta, DIR, archivo);
  let st;
  try { st = fs.lstatSync(abs); } catch (err) { return mal(`no se pudo leer (${err.code || err.message})`); }
  if (!st.isFile()) return mal('no es un archivo regular');
  if (st.size > MAX_ARCHIVO) return mal(`pasa de ${MAX_ARCHIVO / 1024} KB`);
  let texto;
  try { texto = fs.readFileSync(abs, 'utf8'); } catch (err) { return mal(`no se pudo leer (${err.code || err.message})`); }
  const r = parsear(texto, nombre);
  if (!r.ok) return r;
  if (r.preparado.carpeta && r.preparado.carpeta.toLocaleLowerCase() !== carpeta.nombre.toLocaleLowerCase()) {
    return mal(`«carpeta:» dice «${r.preparado.carpeta}», pero vive en «${carpeta.nombre}»`);
  }
  return { ok: true, preparado: { ...r.preparado, carpeta: carpeta.nombre } };
}

/**
 * Todos los preparados de las carpetas que aceptan cambios: `[{ nombre, carpeta, ok, titulo?, tareas?, motivo?,
 * preparado? }]`. Los que no se pueden tomar salen con su motivo. Hasta `MAX_POR_CARPETA` por carpeta.
 */
function listar(carpetas) {
  const out = [];
  for (const c of Array.isArray(carpetas) ? carpetas : []) {
    if (!c || c.cambios !== true) continue;
    // impl R2 F4 — Sin el tope de 20 acá: `tomar` y Desktop ven todos (hasta MAX_POR_CARPETA); la herramienta muestra 20.
    for (const archivo of archivosDe(c.ruta).slice(0, MAX_POR_CARPETA)) {
      const nombre = archivo.slice(0, -3);
      const r = leerUno(c, archivo);
      out.push(r.ok
        ? { nombre, carpeta: c.nombre, ok: true, titulo: r.preparado.titulo, tareas: r.preparado.tareas.length, preparado: r.preparado, confianza: c.confianza === true }
        : { nombre, carpeta: c.nombre, ok: false, motivo: r.motivo });
    }
  }
  return out;
}

/**
 * El preparado `nombre` (y `carpeta`, si hay dos con el mismo nombre). `{ ok, preparado, carpeta }` o
 * `{ ok: false, motivo }`.
 */
function tomar(carpetas, nombre, carpeta = null) {
  const todos = listar(carpetas).filter((x) => x.nombre === String(nombre || '').trim().toLowerCase());
  const elegidos = carpeta ? todos.filter((x) => x.carpeta.toLocaleLowerCase() === String(carpeta).trim().toLocaleLowerCase()) : todos;
  if (!elegidos.length) return mal(`no hay un preparado «${String(nombre).slice(0, 40)}»${carpeta ? ` en «${carpeta}»` : ''} (mirá encargos_preparados)`);
  if (elegidos.length > 1) return mal(`hay un «${nombre}» en varias carpetas (${elegidos.map((x) => x.carpeta).join(', ')}): decí cuál`);
  const x = elegidos[0];
  if (!x.ok) return mal(`el preparado «${x.nombre}» no se puede tomar: ${x.motivo}`);
  const c = carpetas.find((y) => y.nombre === x.carpeta);
  return { ok: true, preparado: x.preparado, carpeta: c };
}

module.exports = { DIR, RE_NOMBRE, MAX_ARCHIVO, MAX_TAREAS, MAX_DETALLE, MAX_CONTEXTO, MAX_EN_LISTA, parsear, listar, tomar };
