'use strict';

/**
 * FEAT-266 S3 (§3.5 y §8) — Las descargas del inventario, en el daemon.
 *
 * - Solo lo que el inventario recién armado da como `falta` con `descarga` (una fuente de `fuentes.json`, con sha256).
 * - De a una; las demás esperan en una cola de hasta `TOPE_COLA`. Un id (o su destino) que ya está en la cola o bajando
 *   responde 409 (§8 F2): no hay tabla de idempotencia.
 * - A `<destino>.parcial`, con el sha256 calculado mientras llega; al terminar, tamaño (si se sabe) y hash, y un rename
 *   que no pisa nada. Cancelar, un error o un hash distinto borran el parcial.
 * - El destino está dentro de la carpeta de modelos de ComfyUI, sin enlaces en ningún tramo.
 * - Espacio libre ≥ tamaño + 1 GB antes de empezar.
 * - El token (si hace falta) se resuelve al empezar con `resolverToken` (en el daemon, `secretos.resolver`, que avisa a
 *   la redacción), va solo en la cabecera y nunca en un evento ni en un error. Las redirecciones se siguen a mano,
 *   solo por HTTPS, y sin la autorización si cambia de host. Las URL no viajan en los eventos.
 * - El progreso se publica (tema `instalacion`, evento `instalacion.descarga`) a lo sumo una vez por segundo.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CARPETAS } = require('./imagenes.js');
const { tramos, dentroSinEnlaces, esCarpeta } = require('./comun.js');
const { buscar } = require('./index.js');

const TOPE_COLA = 10;
const MARGEN_LIBRE = 1024 ** 3;
const MAX_REDIRECCIONES = 5;
const CADA_MS = 1000;
const TIEMPO_CABECERAS_MS = 60 * 1000;
const VARIABLE_TOKEN = Object.freeze({ huggingface: 'HF_TOKEN', civitai: 'CIVITAI_TOKEN' });
const REF_POR_DEFECTO = Object.freeze({ huggingface: 'keepassxc:huggingface', civitai: 'keepassxc:civitai' });
const NOMBRE_TOKEN = Object.freeze({ huggingface: 'Hugging Face', civitai: 'Civitai' });

class ErrorDescarga extends Error {}

/** Lo que el daemon necesita para bajar un elemento: destino absoluto, la fuente y la carpeta de modelos. */
function planDe(inv, id, fuentes) {
  const e = buscar(inv, id);
  if (!e) return { codigo: 404, error: 'Ese elemento no está en el inventario.' };
  if (e.estado !== 'falta') return { codigo: 409, error: `Ese elemento no falta (está ${e.estado}).` };
  if (!e.descarga) return { codigo: 409, error: 'Ese elemento no tiene una fuente de descarga.' };
  const m = /^imagenes:([a-z0-9-]+)\/(.+)$/.exec(id);
  if (!m || !CARPETAS[m[1]]) return { codigo: 409, error: 'Solo se bajan modelos de imágenes.' };
  const t = tramos(m[2]);
  if (!t) return { codigo: 400, error: 'Nombre inválido.' };
  const rel = [CARPETAS[m[1]][0], ...t].join('/');
  const f = fuentes.get(rel.toLowerCase());
  if (!f) return { codigo: 409, error: 'Esa fuente ya no está en fuentes.json.' };
  const g = inv.grupos.find((x) => x.id === 'imagenes');
  // La que contiene la ruta del elemento, y la más honda: la raíz de ComfyUI también puede llamarse «models».
  const carpeta = g && g.carpetas
    .filter((c) => c.existe && path.basename(c.ruta).toLowerCase() === 'models' && dentroDe(c.ruta, e.ruta))
    .sort((a, b) => b.ruta.length - a.ruta.length)[0];
  if (!carpeta) return { codigo: 409, error: 'No se encontró la carpeta de modelos de ComfyUI.' };
  const destino = dentroSinEnlaces(carpeta.ruta, rel.split('/'));
  if (!destino || path.resolve(destino) !== path.resolve(e.ruta)) return { codigo: 409, error: 'El destino tiene un enlace o no coincide con el inventario.' };
  return { ok: true, id, nombre: e.nombre, destino, modelos: carpeta.ruta, fuente: f };
}

/** Crea las carpetas que falten hasta `dir`, dentro de `base`, sin seguir enlaces. */
function crearCarpetas(base, dir) {
  const rel = path.relative(base, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new ErrorDescarga('El destino queda fuera de la carpeta de modelos.');
  let p = base;
  for (const parte of rel.split(path.sep).filter(Boolean)) {
    p = path.join(p, parte);
    let m = null;
    try { m = fs.lstatSync(p); } catch {}
    if (m && (m.isSymbolicLink() || !m.isDirectory())) throw new ErrorDescarga('Hay un enlace o un archivo donde va la carpeta.');
    if (!m) fs.mkdirSync(p);
  }
}

function libreEn(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

/** Para comparar rutas: en Windows sin mayúsculas. */
const clave = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

function dentroDe(base, ruta) {
  const rel = path.relative(base, ruta);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Hay algo en `p`, también un enlace colgante (que `existsSync` no ve). */
function hayAlgo(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

/**
 * Pone el parcial en su destino sin pisar: el enlace duro falla con EEXIST de forma atómica. En un disco sin enlaces
 * duros (exFAT) queda mirar y renombrar.
 */
function colocar(parcial, destino) {
  try {
    fs.linkSync(parcial, destino);
  } catch (e) {
    if ((e && e.code === 'EEXIST') || hayAlgo(destino)) throw new ErrorDescarga('El archivo apareció mientras bajaba: no se pisa.');
    fs.renameSync(parcial, destino);
    return;
  }
  fs.rmSync(parcial, { force: true });
}

/**
 * `inventario`: arma el inventario (`index.armar`). `fuentes`: `() => Map` (de `fuentes.cargar`). `publicar(datos)`: el
 * evento. `resolverToken(ref, variable)` → `{ valor, codigo, motivo }`. `env`: para las variables de los tokens.
 */
function crearDescargas({ inventario, fuentes, publicar = () => {}, resolverToken, env = process.env, fetchImpl = globalThis.fetch, libre = libreEn, ahora = Date.now, log = () => {} }) {
  const cola = []; // { id, plan, estado, bytes, total, abort }
  let activa = null;

  const vista = (x) => ({ id: x.id, nombre: x.plan.nombre, estado: x.estado, bytes: x.bytes, total: x.total, error: x.error || null });
  const avisar = (x) => { try { publicar(vista(x)); } catch {} };

  async function bajar(x) {
    const { destino, modelos, fuente } = x.plan;
    const parcial = `${destino}.parcial`;
    x.estado = 'bajando';
    x.total = fuente.bytes || (fuente.mb ? Math.round(fuente.mb * 1024 * 1024) : null);
    avisar(x);
    crearCarpetas(modelos, path.dirname(destino));
    if (hayAlgo(destino)) throw new ErrorDescarga('El archivo ya existe: no se pisa.');
    const disponible = libre(path.dirname(destino));
    if (disponible != null && disponible < (x.total || 0) + MARGEN_LIBRE) throw new ErrorDescarga(`No hay espacio: hacen falta ${Math.ceil(((x.total || 0) + MARGEN_LIBRE) / 1e9)} GB libres.`);

    let token = null;
    if (fuente.token) {
      const variable = VARIABLE_TOKEN[fuente.token];
      const ref = (typeof env[variable] === 'string' && env[variable].trim()) || REF_POR_DEFECTO[fuente.token];
      // Con KeePassXC bloqueado la lectura puede tardar: cancelar no la espera.
      const cancelada = new Promise((_, no) => x.abort.signal.addEventListener('abort', () => no(new ErrorDescarga('cancelada')), { once: true }));
      cancelada.catch(() => {});
      const r = await Promise.race([resolverToken(ref, variable), cancelada]);
      if (!r || !r.valor) {
        const n = NOMBRE_TOKEN[fuente.token];
        throw new ErrorDescarga(r && r.codigo === 'sin-entrada'
          ? `Falta el token de ${n} (${variable} o la entrada lagrange://${fuente.token} de KeePassXC).`
          : `No se pudo leer el token de ${n}: ${(r && (r.motivo || r.codigo)) || 'KeePassXC no respondió'}.`);
      }
      token = r.valor;
    }
    if (x.cancelada) throw new ErrorDescarga('cancelada');

    // Redirecciones a mano: solo https, y la autorización solo en el host de la fuente.
    const origen = new URL(fuente.url);
    let url = origen;
    let r = null;
    for (let i = 0; i <= MAX_REDIRECCIONES; i++) {
      const cabeceras = { 'user-agent': 'lagrange-inventario' };
      if (token && url.origin === origen.origin) cabeceras.authorization = `Bearer ${token}`;
      const corte = setTimeout(() => x.abort.abort(), TIEMPO_CABECERAS_MS);
      try {
        r = await fetchImpl(url.href, { redirect: 'manual', headers: cabeceras, signal: x.abort.signal });
      } finally {
        clearTimeout(corte);
      }
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        try { if (r.body) await r.body.cancel(); } catch {}
        if (!loc) throw new ErrorDescarga(`Redirección sin destino (${r.status}).`);
        const sig = new URL(loc, url);
        if (sig.protocol !== 'https:') throw new ErrorDescarga('La fuente redirigió a una dirección que no es https.');
        url = sig;
        continue;
      }
      break;
    }
    if (r.status >= 300 && r.status < 400) throw new ErrorDescarga('Demasiadas redirecciones.');
    if (r.status === 401 || r.status === 403) {
      try { if (r.body) await r.body.cancel(); } catch {}
      throw new ErrorDescarga(fuente.token
        ? `${NOMBRE_TOKEN[fuente.token]} rechazó el token (${r.status}): puede haber caducado; regeneralo y guardalo en KeePassXC.`
        : `La fuente pide permiso (${r.status}).`);
    }
    if (!r.ok || !r.body) throw new ErrorDescarga(`La fuente respondió ${r.status}.`);
    const largo = Number(r.headers.get('content-length'));
    const anunciado = Number.isFinite(largo) && largo > 0 ? largo : null;
    if (fuente.bytes && anunciado && anunciado !== fuente.bytes) throw new ErrorDescarga(`El tamaño no coincide (${anunciado} en vez de ${fuente.bytes}).`);
    if (!fuente.bytes && anunciado) {
      // La fuente solo traía una estimación (Civitai): manda lo anunciado, también para el espacio.
      x.total = anunciado;
      const hay = libre(path.dirname(destino));
      if (hay != null && hay < anunciado + MARGEN_LIBRE) {
        try { await r.body.cancel(); } catch {}
        throw new ErrorDescarga(`No hay espacio: hacen falta ${Math.ceil((anunciado + MARGEN_LIBRE) / 1e9)} GB libres.`);
      }
    }
    const esperado = fuente.bytes || anunciado;

    try { fs.rmSync(parcial, { force: true }); } catch {}
    const fh = await fs.promises.open(parcial, 'wx');
    const hash = crypto.createHash('sha256');
    let ultimo = 0;
    try {
      const lector = r.body.getReader();
      for (;;) {
        const { done, value } = await lector.read();
        if (done) break;
        hash.update(value);
        await fh.write(value);
        x.bytes += value.byteLength;
        if (esperado && x.bytes > esperado) throw new ErrorDescarga('Llegó más de lo esperado.');
        if (ahora() - ultimo >= CADA_MS) { ultimo = ahora(); avisar(x); }
      }
    } finally {
      await fh.close();
    }
    if (x.cancelada) throw new ErrorDescarga('cancelada');
    x.estado = 'verificando';
    avisar(x);
    if (esperado && x.bytes !== esperado) throw new ErrorDescarga(`Llegaron ${x.bytes} bytes en vez de ${esperado}.`);
    if (hash.digest('hex') !== fuente.sha256) throw new ErrorDescarga('El sha256 no coincide: el archivo se descartó.');
    if (x.cancelada) throw new ErrorDescarga('cancelada');
    colocar(parcial, destino);
  }

  async function siguiente() {
    if (activa) return;
    const x = cola.find((c) => c.estado === 'en-cola');
    if (!x) return;
    activa = x;
    try {
      await bajar(x);
      x.estado = 'lista';
      log(`[inventario] bajado ${x.id} (${x.bytes} bytes)`);
    } catch (e) {
      try { fs.rmSync(`${x.plan.destino}.parcial`, { force: true }); } catch {}
      if (x.cancelada) x.estado = 'cancelada';
      else {
        x.estado = 'error';
        x.error = e instanceof ErrorDescarga ? e.message : e && e.name === 'AbortError' ? 'Se cortó la conexión.' : 'Falló la descarga.';
        log(`[inventario] no se pudo bajar ${x.id}: ${x.error}`);
      }
    } finally {
      avisar(x);
      cola.splice(cola.indexOf(x), 1);
      activa = null;
      setImmediate(siguiente);
    }
  }

  async function pedir(id) {
    if (typeof id !== 'string' || !id || id.length > 600) return { codigo: 400, ok: false, error: 'Falta el id del elemento.' };
    const ya = cola.find((c) => c.id === id);
    if (ya) return { codigo: 409, ok: false, error: 'Ya está en la cola o bajando.', descarga: vista(ya) };
    if (cola.length >= TOPE_COLA) return { codigo: 409, ok: false, error: `La cola está llena (${TOPE_COLA}).` };
    const inv = await inventario();
    const plan = planDe(inv, id, fuentes());
    if (!plan.ok) return { ok: false, ...plan };
    if (cola.some((c) => clave(c.plan.destino) === clave(plan.destino))) return { codigo: 409, ok: false, error: 'Ese destino ya se está bajando.' };
    if (!esCarpeta(plan.modelos)) return { codigo: 409, ok: false, error: 'La carpeta de modelos no existe.' };
    const x = { id, plan, estado: 'en-cola', bytes: 0, total: null, abort: new AbortController(), cancelada: false };
    cola.push(x);
    avisar(x);
    setImmediate(siguiente);
    return { ok: true, descarga: vista(x) };
  }

  function cancelar(id) {
    const x = cola.find((c) => c.id === id);
    if (!x) return { codigo: 404, ok: false, error: 'No hay una descarga con ese id.' };
    x.cancelada = true;
    if (x === activa) { x.abort.abort(); return { ok: true, descarga: { ...vista(x), estado: 'cancelando' } }; }
    x.estado = 'cancelada';
    cola.splice(cola.indexOf(x), 1);
    avisar(x);
    return { ok: true, descarga: vista(x) };
  }

  /** Para el cierre del daemon: corta la activa y vacía la cola (los parciales se borran). */
  function cerrar() {
    for (const x of [...cola]) cancelar(x.id);
  }

  return { pedir, cancelar, cerrar, lista: () => cola.map(vista) };
}

module.exports = { TOPE_COLA, MARGEN_LIBRE, VARIABLE_TOKEN, REF_POR_DEFECTO, planDe, crearCarpetas, crearDescargas };
