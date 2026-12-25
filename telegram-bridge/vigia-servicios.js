/**
 * FEAT-263 — Los servicios caídos, para la barra de Lagrange Terminal (tema `salud` de la API v2).
 *
 * - Los bots de Telegram: se mira lo que contestan los `getUpdates` que el long polling de grammy ya hace. Un bot está
 *   caído si lleva 2 min o más con fallos sin un `ok` en el medio, o con un `getUpdates` en vuelo (el long polling
 *   contesta cada 30 s: 2 min es una conexión colgada).
 * - FEAT-277: los bots de almas que esperan su token porque KeePassXC está bloqueado o cerrado (en memoria).
 * - La cuarentena de las almas: cuántas entradas espera cada alma (archivos locales, caché de 30 s).
 * - Las versiones: las cuentas con el plugin instalado y este daemon; avisa cada copia detrás de la mayor (caché de 60 s).
 *
 * **Ninguna consulta nueva:** el transformer nunca llama a la API por su cuenta, y la lista la arma `saludV2` cuando ya
 * publica (cada 5 s, solo con suscriptores) o cuando alguien pide `GET /salud`. Sin temporizadores.
 *
 * Plan: lagrange-desktop, docs/future-implementations/feat-263-servicios-caidos.md.
 */
import { createRequire } from 'node:module';
import { redactSecrets } from './policy.js';

const requireCjs = createRequire(import.meta.url);

export const CAIDO_MS = 2 * 60 * 1000;
export const CACHE_CUARENTENA_MS = 30 * 1000;
export const CACHE_VERSIONES_MS = 60 * 1000;
export const TOPE_MOTIVO = 200;
export const TOPE_AVISOS = 20;
const TOPE_NOMBRE = 64;

const corto = (t, n) => String(t ?? '').slice(0, n);

/** El motivo de un fallo, redactado y en una línea. */
export function motivoDe(error) {
  const inner = error?.error ?? error;
  const crudo = inner?.description || error?.description || error?.message || String(error ?? 'error');
  return corto(redactSecrets(String(crudo).replace(/\s+/g, ' ').trim()), TOPE_MOTIVO) || 'error';
}

/// El `stop` del bot: solo un AbortError de verdad (o el que grammy envuelve en `HttpError.error`). Auditoría F1: un
/// mensaje que dice «aborted» (un socket cortado) es una caída, no un stop.
function esAborto(error) {
  const es = (e) => !!e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
  return es(error) || es(error?.error);
}

/**
 * El vigía de los bots: el estado de cada uno en memoria, por nombre. `ahora` se inyecta en los tests.
 */
export function crearVigia({ ahora = Date.now } = {}) {
  const bots = new Map();
  const de = (nombre) => {
    const k = corto(nombre, TOPE_NOMBRE) || 'general';
    if (!bots.has(k)) bots.set(k, { ultimoOk: null, falloDesde: null, motivo: null, enVuelo: 0, enVueloDesde: null });
    return bots.get(k);
  };
  const fallo = (e, motivo) => {
    if (e.falloDesde === null) e.falloDesde = ahora();
    e.motivo = motivo;
  };
  const bien = (e) => { e.ultimoOk = ahora(); e.falloDesde = null; e.motivo = null; };

  /**
   * El transformer de `bot.api.config.use`. Solo mira `getUpdates`; lo demás pasa sin tocarse. Devuelve lo que devolvió
   * `prev` o relanza lo mismo: lo suyo va en `try`, así nunca corta el polling.
   */
  function observarPolling(nombre) {
    return async (prev, method, payload, signal) => {
      if (method !== 'getUpdates') return prev(method, payload, signal);
      let e = null;
      try { e = de(nombre); e.enVuelo += 1; if (e.enVueloDesde === null) e.enVueloDesde = ahora(); } catch { /* el vigía nunca corta */ }
      let r;
      try {
        r = await prev(method, payload, signal);
      } catch (error) {
        try { if (e) { cerrarVuelo(e); if (!esAborto(error)) fallo(e, motivoDe(error)); } } catch { /* idem */ }
        throw error;
      }
      try {
        if (e) {
          cerrarVuelo(e);
          if (r && r.ok === false) fallo(e, motivoDe(r)); else bien(e);
        }
      } catch { /* idem */ }
      return r;
    };
  }
  function cerrarVuelo(e) {
    e.enVuelo = Math.max(0, e.enVuelo - 1);
    if (e.enVuelo === 0) e.enVueloDesde = null;
  }

  /** `arrancarBotExtra`: el arranque no pudo (401, 409, red) o pudo. */
  function arranqueFallido(nombre, motivo) { fallo(de(nombre), corto(redactSecrets(motivo), TOPE_MOTIVO) || 'error'); }
  function arranqueBueno(nombre) { bien(de(nombre)); }
  /** FEAT-276 — Un bot que se quitó: sin esto, uno que estaba caído lo seguiría estando hasta reiniciar. */
  function olvidar(nombre) { bots.delete(corto(nombre, TOPE_NOMBRE) || 'general'); }

  /** Los bots caídos: `{ nombre, motivo, desde }`. */
  function caidos(t = ahora()) {
    const out = [];
    for (const [nombre, e] of bots) {
      if (e.falloDesde !== null && t - e.falloDesde >= CAIDO_MS) out.push({ nombre, motivo: e.motivo || 'error', desde: e.falloDesde });
      else if (e.enVueloDesde !== null && t - e.enVueloDesde >= CAIDO_MS) out.push({ nombre, motivo: 'Telegram no contesta', desde: e.enVueloDesde });
    }
    return out;
  }

  return { observarPolling, arranqueFallido, arranqueBueno, olvidar, caidos, _bots: bots };
}

/** Lo que vale `fn()` por `ms`; un fallo también se guarda (no se reintenta en cada `salud`). */
export function conCache(fn, ms, ahora = Date.now) {
  let hasta = -Infinity;
  let valor;
  return () => {
    const t = ahora();
    if (t < hasta) return valor;
    try { valor = fn(); } catch { valor = []; }
    hasta = t + ms;
    return valor;
  };
}

/** Las almas con entradas en cuarentena: `[{ nombre, cantidad }]`. */
export function cuarentenaPorAlma(env = process.env, cuarentena = requireCjs('../mcp-server/almas/cuarentena.js')) {
  return cuarentena.contarPorAlma(env).filter((x) => x.cantidad > 0);
}

/**
 * Las copias detrás de la mayor: `[{ nombre, version, esperada }]`. Las copias son las cuentas con el plugin instalado
 * y este daemon. Solo cuentan las versiones canónicas `x.y.z`.
 */
export function versionesAtrasadas({ version, cwd = process.cwd(), env = process.env, instaladas = null } = {}) {
  const inst = requireCjs('../mcp-server/lib/instalaciones.js');
  const { compararVersiones } = requireCjs('../mcp-server/lib/versiones.js');
  let lista = instaladas;
  if (!lista) {
    const { loadConfig } = requireCjs('../mcp-server/lib/config.js');
    const recall = requireCjs('../mcp-server/recall.js');
    const config = loadConfig(cwd);
    const f = recall.fuentes({ cuentas: (config.motores && config.motores.cuentas) || {}, env: { ...env, CLAUDECODE: '1' } });
    lista = inst.versionesInstaladas({ todas: f.todas });
  }
  const copias = lista.filter((i) => i.estado === 'instalado' && inst.comparable(i.version)).map((i) => ({ nombre: i.cuenta, version: i.version }));
  if (inst.comparable(version)) copias.push({ nombre: 'daemon', version });
  let max = null;
  for (const c of copias) if (max === null || compararVersiones(c.version, max) > 0) max = c.version;
  return copias.filter((c) => compararVersiones(c.version, max) < 0).map((c) => ({ ...c, esperada: max }));
}

/**
 * La lista de `servicios` de `saludV2`: solo lo que falla. Cada parte va en su `try`: una que lanza no muestra nada.
 */
export function crearServicios({ vigia, esperas = () => [], version = null, env = process.env, cwd = process.cwd(), ahora = Date.now,
  cuarentena = () => cuarentenaPorAlma(env), versiones = () => versionesAtrasadas({ version, cwd, env }) } = {}) {
  const enCacheCuarentena = conCache(cuarentena, CACHE_CUARENTENA_MS, ahora);
  const enCacheVersiones = conCache(versiones, CACHE_VERSIONES_MS, ahora);
  return function servicios() {
    const out = [];
    try { for (const b of vigia ? vigia.caidos(ahora()) : []) out.push({ tipo: 'telegram', nombre: corto(b.nombre, TOPE_NOMBRE), motivo: corto(b.motivo, TOPE_MOTIVO), desde: Math.trunc(b.desde) }); } catch { /* sigue */ }
    try { for (const e of esperas() || []) out.push({ tipo: 'keepassxc', nombre: corto(e.nombre, TOPE_NOMBRE), codigo: e.codigo, motivo: corto(e.motivo, TOPE_MOTIVO), desde: Math.trunc(e.desde) }); } catch { /* sigue */ }
    try { for (const v of enCacheVersiones() || []) out.push({ tipo: 'version', nombre: corto(v.nombre, TOPE_NOMBRE), version: corto(v.version, TOPE_NOMBRE), esperada: corto(v.esperada, TOPE_NOMBRE) }); } catch { /* sigue */ }
    try { for (const c of enCacheCuarentena() || []) out.push({ tipo: 'cuarentena', nombre: corto(c.nombre, TOPE_NOMBRE), cantidad: Math.max(0, Math.trunc(c.cantidad) || 0) }); } catch { /* sigue */ }
    return out.slice(0, TOPE_AVISOS);
  };
}
