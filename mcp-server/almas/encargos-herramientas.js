'use strict';

/**
 * FEAT-249 (C4) — Lo que hacen `encargar` y `cancelar_encargo` dentro del turno (el bucle de FEAT-242 las llama por
 * `ejecutarHerramienta` de `charla.js`). Devuelven la forma del bucle, `{ herramienta, texto }`, y nunca lanzan.
 *
 * `encargar` solo encola (E7): quien corre los encargos (`telegram-bridge/encargos-cola.js`) se entera por
 * `encargos.alCambiar`. El turno del alma nunca espera al encargo.
 */

const encargos = require('./encargos.js');
const { carpetaDe } = require('../lib/encargos-config.js');
const { procedencia } = require('./pendientes-herramientas.js');
const { encargosDeLaConfig, avisosEncarganDeLaConfig } = require('./herramientas.js');

const MAX_EN_PIE = 60;
/** Un encargo no se encadena: ni desde un aviso ni desde la entrega de otro encargo (los dos llegan con `origen: 'aviso'`). */
const DESDE_UN_AVISO = 'no se encarga nada desde un aviso ni desde el resultado de otro encargo';
/** FEAT-251 D3 — Un aviso con tarea vigente podría encargar, pero la casilla está apagada (lo dice: la lección de H9). */
const AVISOS_NO_ENCARGAN = 'los avisos no pueden encargar: lo apagó el usuario en Ajustes (Los avisos con tarea pueden encargar)';
const ESPERA_OK = '[Quedó esperando el OK del usuario: este hilo trajo contenido de afuera. Decíselo: lo aprueba en Desktop → Pendientes o con /pendientes.]';

const corto = (t) => (t.length > MAX_EN_PIE ? `${t.slice(0, MAX_EN_PIE - 1).trimEnd()}…` : t);
const no = (tipo, motivo, consulta = null) => ({
  herramienta: { tipo, ...(consulta ? { consulta } : {}), n: 0, rechazo: motivo }, texto: `[No lo hice: ${motivo}.]`
});

/**
 * Corre una. `ctx`: `{ clave, env, hilo, externo, origen, ahora, config, avisoInfo }`. `null` si el nombre no es de las dos.
 * FEAT-251 D3 — `avisoInfo` (`{ tareaVigente, encargo }`) solo llega en un turno de aviso.
 */
function ejecutar(nombre, args, { clave, env = process.env, hilo = null, externo = null, origen = 'usuario', ahora = Date.now(), config = null, avisoInfo = null } = {}) {
  try {
    if (nombre === 'encargar') {
      // FEAT-251 D3 — Desde un aviso, solo uno con tarea vigente que no sea la entrega de un encargo, y con la casilla
      // prendida. Sin `avisoInfo` (o sin alguno de sus datos), falla cerrado como antes (R1 F1, R2 F5).
      if (origen === 'aviso') {
        const conTarea = Boolean(avisoInfo && avisoInfo.tareaVigente === true && avisoInfo.encargo !== true);
        if (!conTarea) return no('encargo', DESDE_UN_AVISO);
        if (!avisosEncarganDeLaConfig(config)) return no('encargo', AVISOS_NO_ENCARGAN);
      }
      if (!config || config.almasEncargos === false) return no('encargo', 'los encargos están apagados en Ajustes');
      const carpetas = Array.isArray(config.almasEncargosCarpetas) ? config.almasEncargosCarpetas : [];
      if (!carpetas.length) return no('encargo', 'no hay carpetas habilitadas para encargos');
      const c = carpetaDe(carpetas, args.carpeta);
      if (!c) {
        const nombres = carpetas.map((x) => `«${x.nombre}»`).join(', ');
        return no('encargo', args.carpeta ? `no hay una carpeta «${args.carpeta}» (las habilitadas: ${nombres})` : `hay varias carpetas: decí cuál (${nombres})`);
      }
      const p = procedencia(clave, { hilo, externo }, env);
      const r = encargos.crear(clave, { tarea: args.tarea, carpeta: c.nombre, porDia: Number.isInteger(config.almasEncargosPorDia) && config.almasEncargosPorDia >= 1 ? config.almasEncargosPorDia : 5, ...p }, env, ahora);
      if (!r.ok) return no('encargo', r.motivo);
      const espera = r.item.estado === 'espera-ok';
      return {
        herramienta: { tipo: 'encargo', consulta: `${r.item.id} · ${c.nombre}: ${corto(r.item.tarea)}${espera ? ' (espera tu OK)' : ''}`, n: 1 },
        texto: espera
          ? `[Encargado ${r.item.id} sobre «${c.nombre}».]\n${ESPERA_OK}`
          : `[Encargado ${r.item.id} sobre «${c.nombre}»: quedó en cola. El resultado llega después, en otro mensaje; decíselo al usuario y seguí la charla.]`
      };
    }
    if (nombre === 'cancelar_encargo') {
      const id = `e${args.numero}`;
      const r = encargos.cancelar(clave, id, { por: 'alma' }, env, ahora);
      if (!r.ok) return no('cancelar-encargo', r.motivo, id);
      return { herramienta: { tipo: 'cancelar-encargo', consulta: `${id}: ${corto(r.item.tarea)}`, n: 1 }, texto: `[Cancelado ${id}.]` };
    }
  } catch (err) {
    return no(nombre === 'cancelar_encargo' ? 'cancelar-encargo' : 'encargo', `falló (${err.message})`);
  }
  return null;
}

const NOMBRES = Object.freeze(['encargar', 'cancelar_encargo']);

/**
 * H9 — Por qué esta alma no puede encargar en este turno, o `null`. Solo si ya tuvo algún encargo: a quien nunca los
 * usó no se le nombra lo que no conoce. Sin esto, con la casilla apagada inventaba un motivo y hasta un `e4`.
 * `nativas`: si este turno lleva herramientas nativas (los encargos solo existen como herramienta nativa).
 */
function motivoSinEncargos(clave, config, env = process.env, { nativas = true } = {}) {
  if (!config) return null;
  const fuera = Array.isArray(config.almasHerramientasFuera) && config.almasHerramientasFuera.includes('encargar');
  if (encargosDeLaConfig(config) && !fuera && config.almasHerramientas === 'nativas' && nativas) return null;
  try { if (!encargos.leer(clave, env).lista.length) return null; } catch { return null; }
  if (config.almasEncargos === false) return 'los encargos están apagados en Ajustes';
  if (!encargosDeLaConfig(config)) return 'no hay carpetas habilitadas para encargos';
  if (fuera) return 'la herramienta de encargar está apagada en Ajustes';
  if (config.almasHerramientas !== 'nativas') return 'tus herramientas están en modo texto, y los encargos solo andan con las nativas';
  return 'este turno corre con un modelo sin herramientas';
}

module.exports = { ejecutar, motivoSinEncargos, NOMBRES, DESDE_UN_AVISO, AVISOS_NO_ENCARGAN, ESPERA_OK };
