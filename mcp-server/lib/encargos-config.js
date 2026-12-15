'use strict';

/**
 * FEAT-249 — Las carpetas de los encargos: su forma (al cargar y al guardar) y la lista de archivos que un encargo puede
 * leer (H1), con `git ls-files` asíncrono. Nada sincrónico pesado: corre en el daemon.
 *
 * Una carpeta: `{ nombre, ruta, confianza? }`. El nombre es lo único que ve el alma (hasta 40 caracteres, único sin
 * mayúsculas). FEAT-250 D1 — `confianza: true` (apagada de fábrica): su entrega marca el hilo con nivel `local`. La
 * ruta, absoluta. Que sea una carpeta dentro de un repo git y que su lista no pase de `MAX_LISTA` se mira al guardar
 * (`verificarCarpeta`) y en cada corrida (`listarCarpeta`).
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { crearMatcher } = require('./glob-rutas.js');

/** Los deny_paths de fábrica: valen siempre, aunque la config no se haya podido leer (E3). */
const DENY_PATHS_DE_FABRICA = Object.freeze(['.env*', '**/*.key', '**/*.pem']);
/** Los de fábrica más los que lleguen (los del archivo GLOBAL), sin repetir. */
const denyDeEncargo = (lista) => [...new Set([...DENY_PATHS_DE_FABRICA, ...(Array.isArray(lista) ? lista : [])])];

const MAX_CARPETAS = 12;
const MAX_NOMBRE = 40;
const MAX_RUTA = 400;
/** H1 — Tope de la lista de archivos de una carpeta (la lectura es en el lugar: el tamaño en disco no importa). */
const MAX_LISTA = 200000;
const RESPALDOS = Object.freeze(['deepseek', 'opencode-go']);
const RE_ENV = /^\.env(\..*)?$/i;
const RE_NOMBRE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;

const porDiaValido = (n) => Number.isInteger(n) && n >= 1 && n <= 20;

/** `{ ok, carpetas }` o `{ ok: false, motivo }`. Solo la forma: no toca el disco. */
function normalizarCarpetas(v) {
  if (v === null || v === undefined) return { ok: true, carpetas: [] };
  if (!Array.isArray(v)) return { ok: false, motivo: 'tiene que ser una lista' };
  if (v.length > MAX_CARPETAS) return { ok: false, motivo: `son más de ${MAX_CARPETAS} carpetas` };
  const carpetas = [];
  const vistos = new Set();
  for (const c of v) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, motivo: 'cada carpeta es { nombre, ruta, confianza?, cambios? }' };
    const nombre = typeof c.nombre === 'string' ? c.nombre.trim() : '';
    const ruta = typeof c.ruta === 'string' ? c.ruta.trim() : '';
    if (!RE_NOMBRE.test(nombre)) return { ok: false, motivo: `el nombre «${nombre.slice(0, MAX_NOMBRE)}» no vale (letras, números, espacio, . _ -; hasta ${MAX_NOMBRE})` };
    if (!ruta || ruta.length > MAX_RUTA || !path.isAbsolute(ruta)) return { ok: false, motivo: `la ruta de «${nombre}» tiene que ser absoluta` };
    const k = nombre.toLocaleLowerCase();
    if (vistos.has(k)) return { ok: false, motivo: `el nombre «${nombre}» está repetido` };
    if (c.confianza !== undefined && c.confianza !== null && typeof c.confianza !== 'boolean') return { ok: false, motivo: `«confianza» de «${nombre}» es true o false` };
    if (c.cambios !== undefined && c.cambios !== null && typeof c.cambios !== 'boolean') return { ok: false, motivo: `«cambios» de «${nombre}» es true o false` };
    vistos.add(k);
    // Solo se guardan prendidas: una carpeta sin el campo no es de confianza ni acepta cambios (FEAT-252 D10).
    carpetas.push({ nombre, ruta, ...(c.confianza === true ? { confianza: true } : {}), ...(c.cambios === true ? { cambios: true } : {}) });
  }
  return { ok: true, carpetas };
}

/**
 * FEAT-250 D1 — ¿La carpeta de ese nombre sigue habilitada y marcada de confianza? Se mira al entregar, con la config
 * vigente: desmarcada, quitada o sin config, `false` (falla cerrado).
 */
function esDeConfianza(carpetas, nombre) {
  if (!nombre) return false;
  const c = carpetaDe(carpetas, nombre);
  return Boolean(c && c.confianza === true);
}

/** La carpeta de ese nombre (sin mayúsculas), o la única si no se dio nombre y hay una sola. */
function carpetaDe(carpetas, nombre) {
  const lista = Array.isArray(carpetas) ? carpetas : [];
  if (!nombre) return lista.length === 1 ? lista[0] : null;
  const k = String(nombre).trim().toLocaleLowerCase();
  return lista.find((c) => c.nombre.toLocaleLowerCase() === k) || null;
}

function git(args, cwd, { maxBuffer = 256 * 1024 * 1024, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer, timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout) => resolve(err ? { ok: false, error: err } : { ok: true, stdout }));
  });
}

/**
 * H1 — La lista de lo que un encargo puede leer en `ruta`: lo que lista git (con lo nuevo, sin lo ignorado), relativo a
 * la carpeta, sin `.env*` ni lo de `denyPaths`. `{ ok, permitidos: Set, total }` o `{ ok: false, motivo }`.
 */
async function listarCarpeta(ruta, { denyPaths = [], max = MAX_LISTA } = {}) {
  let real;
  try {
    real = fs.realpathSync(ruta);
    if (!fs.statSync(real).isDirectory()) return { ok: false, motivo: 'no es una carpeta' };
  } catch {
    return { ok: false, motivo: 'la carpeta no existe' };
  }
  const dentro = await git(['rev-parse', '--is-inside-work-tree'], real, { timeout: 10000 });
  if (!dentro.ok || dentro.stdout.trim() !== 'true') return { ok: false, motivo: 'no está dentro de un repo git (los encargos leen repos)' };
  // `ls-files` corrido desde la carpeta lista solo lo de adentro, relativo a ella. Sin pathspec: nada que interpretar.
  const ls = await git(['-c', 'core.quotepath=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], real);
  if (!ls.ok) return { ok: false, motivo: `git no pudo listar la carpeta (${String(ls.error && ls.error.message || '').slice(0, 120)})` };
  const excluido = crearMatcher(denyDeEncargo(denyPaths));
  const permitidos = new Set();
  let total = 0;
  for (const rel of ls.stdout.split('\0')) {
    if (!rel) continue;
    total += 1;
    if (total > max) return { ok: false, motivo: `la carpeta tiene más de ${max} archivos` };
    const base = rel.split('/').pop();
    if (RE_ENV.test(base) || excluido(rel)) continue;
    permitidos.add(rel);
  }
  return { ok: true, permitidos, total, raiz: real };
}

/** Al guardar: cada carpeta existe, está en un repo y no pasa el tope. `{ ok }` o `{ ok: false, motivo }` (con el nombre). */
async function verificarCarpetas(carpetas, opciones = {}) {
  for (const c of carpetas) {
    const r = await listarCarpeta(c.ruta, opciones);
    if (!r.ok) return { ok: false, motivo: `«${c.nombre}»: ${r.motivo}` };
  }
  return { ok: true };
}

module.exports = {
  DENY_PATHS_DE_FABRICA, denyDeEncargo, MAX_CARPETAS, MAX_NOMBRE, MAX_LISTA, RESPALDOS, porDiaValido, normalizarCarpetas, carpetaDe, esDeConfianza, listarCarpeta, verificarCarpetas };
