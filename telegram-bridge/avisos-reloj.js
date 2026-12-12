/**
 * FEAT-244 D3 — El reloj de los avisos de las almas.
 *
 * Cada `INTERVALO_MS` recorre las almas y lee sus `avisos.json` sin lock (la escritura es atómica). Un `activo` vencido
 * pasa a `disparando` con el lock sin espera (si está tomado, espera a la pasada siguiente: `conLock` duerme el proceso
 * mientras espera) y recién después se despacha el turno. El cierre lo avisa el turno en memoria (`alCerrar`), una sola
 * vez: no depende del registro de tareas, que al arrancar pasa todo lo abierto a `interrumpida`.
 *
 * Al arrancar: todo `disparando` es un turno que el reinicio cortó → `fallido` y el texto sin modelo. Un `activo`
 * vencido hace más de 6 horas → `tarde` y el texto sin modelo; uno más reciente dispara con «llega tarde».
 *
 * El aviso nunca se pierde: si el turno falla o no hay a quién escribirle, el texto se manda igual, sin modelo.
 *
 * Todo se inyecta (`dependencias`): las claves, el almacén, cómo despachar y cómo notificar. Así se prueba sin daemon.
 */

import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);

export const INTERVALO_MS = 30_000;
/** Pasado esto de su hora, la consigna dice que llega tarde. */
export const TOLERANCIA_MS = 5 * 60_000;

const pendientesReal = () => requireCjs('../mcp-server/almas/pendientes.js');
const rutasReal = () => requireCjs('../mcp-server/almas/rutas.js');
const cuandoReal = () => requireCjs('../mcp-server/almas/cuando.js');

/** «⏰ Vera te quería avisar: «sacar la pizza» (no pudo escribirte: …)». */
export function textoSinModelo(voz, aviso, motivo) {
  return `⏰ ${voz || 'Tu alma'} te quería avisar: «${aviso.texto}»${motivo ? ` (${motivo})` : ''}`;
}

export function textoTarde(voz, aviso, cuando = cuandoReal()) {
  return `⏰ ${voz || 'Tu alma'} no pudo avisarte a tiempo (era para ${cuando.corto(new Date(aviso.cuando))}): «${aviso.texto}»`;
}

/** La consigna del turno: lo que el alma lee. No es algo que dijo el usuario (R2 F8). */
export function consigna(aviso, ahora = Date.now(), cuando = cuandoReal()) {
  const de = cuando.corto(new Date(aviso.creado));
  const para = cuando.corto(new Date(aviso.cuando));
  const tarde = ahora - Date.parse(aviso.cuando) > TOLERANCIA_MS ? ` Llega tarde: era para ${para}.` : '';
  return `[Aviso que agendaste el ${de} para ${para}: «${aviso.texto}». Escribile al usuario.${tarde}]`;
}

/**
 * @param {object} d
 * @param {() => string[]} [d.claves]
 * @param {object} [d.pendientes]  `almas/pendientes.js`
 * @param {(clave: string, aviso: object, o: { alCerrar: Function, texto: string }) => Promise<{ok: boolean, tareaId?: string|null, motivo?: string}>} d.despachar
 * @param {(clave: string, texto: string) => Promise<unknown>|unknown} d.notificar   el texto sin modelo
 * @param {(clave: string) => string|null} [d.vozDe]
 * @param {() => number} [d.ahora]
 */
export function crearReloj({ claves = () => rutasReal().listarClaves(), pendientes = pendientesReal(), despachar, notificar, vozDe = () => null, ahora = Date.now, log = console } = {}) {
  let timer = null;
  let corriendo = false;
  const enVuelo = new Set();
  // Un cierre que no se pudo escribir (el archivo estaba tomado) se reintenta en cada pasada: si no, el aviso quedaría
  // `disparando` hasta el próximo reinicio y ahí se mandaría otra vez su texto.
  const cierresPendientes = new Map();

  const avisar = async (clave, texto) => {
    try { await notificar(clave, texto); } catch (err) { log.error?.(`[avisos] No se pudo mandar el aviso de ${clave}: ${err?.message || err}`); }
  };
  const leerAvisos = (clave) => {
    try { return pendientes.leer(clave, 'avisos').lista; } catch (err) {
      log.error?.(`[avisos] No pude leer los avisos de ${clave}: ${err?.message || err}`);
      return [];
    }
  };

  /** El cierre de un turno de aviso: una sola vez, venga de donde venga (fin, falla, excepción o cancelación). */
  const alCerrarDe = (clave, aviso) => {
    let hecho = false;
    return async ({ estado, motivo = null } = {}) => {
      if (hecho) return;
      hecho = true;
      enVuelo.delete(`${clave}/${aviso.id}`);
      const final = estado === 'hecho' || estado === 'cancelado' ? estado : 'fallido';
      const r = pendientes.cerrarAviso(clave, aviso.id, { estado: final, detalle: motivo }, undefined, ahora());
      if (!r.ok) {
        log.error?.(`[avisos] No se pudo cerrar ${clave}/${aviso.id}: ${r.motivo}`);
        if (r.codigo === 503) cierresPendientes.set(`${clave}/${aviso.id}`, { clave, id: aviso.id, estado: final, detalle: motivo });
      }
      // Un cancelado no se manda: el usuario pidió cortar.
      if (final === 'fallido') await avisar(clave, textoSinModelo(vozDe(clave), aviso, motivo ? `no pudo escribirte: ${motivo}` : 'no pudo escribirte'));
    };
  };

  const disparar = async (clave, aviso) => {
    const id = `${clave}/${aviso.id}`;
    if (enVuelo.has(id)) return;
    const m = pendientes.marcarDisparando(clave, aviso.id, undefined, ahora());
    if (!m.ok) return; // 503: lock tomado, a la pasada siguiente. 409: otro lo tomó o ya no está activo.
    enVuelo.add(id);
    const alCerrar = alCerrarDe(clave, m.item);
    try {
      const r = await despachar(clave, m.item, { alCerrar, texto: consigna(m.item, ahora()) });
      if (!r || !r.ok) await alCerrar({ estado: 'fallido', motivo: (r && r.motivo) || 'no se pudo encolar' });
      else if (r.tareaId) pendientes.anotarTurno(clave, aviso.id, r.tareaId, undefined, ahora());
    } catch (err) {
      await alCerrar({ estado: 'fallido', motivo: err?.message || String(err) });
    }
  };

  const reintentarCierres = () => {
    for (const [k, c] of cierresPendientes) {
      const r = pendientes.cerrarAviso(c.clave, c.id, { estado: c.estado, detalle: c.detalle }, undefined, ahora());
      if (r.ok || r.codigo !== 503) cierresPendientes.delete(k);
    }
  };

  /** Una pasada. Devuelve cuántos despachó. */
  const pasada = async () => {
    if (corriendo) return 0;
    corriendo = true;
    let n = 0;
    try {
      reintentarCierres();
      const t = ahora();
      for (const clave of claves()) {
        for (const a of leerAvisos(clave)) {
          if (a.estado !== 'activo' || Date.parse(a.cuando) > t) continue;
          if (t - Date.parse(a.cuando) > pendientes.TARDE_MS) {
            const r = pendientes.cerrarAviso(clave, a.id, { estado: 'tarde', detalle: 'el daemon no estaba a esa hora' }, undefined, t);
            if (r.ok) await avisar(clave, textoTarde(vozDe(clave), a));
            continue;
          }
          await disparar(clave, a);
          n += 1;
        }
      }
    } finally {
      corriendo = false;
    }
    return n;
  };

  /** Al arrancar, antes de la primera pasada: los `disparando` son turnos que el reinicio cortó. */
  const recuperar = async () => {
    let n = 0;
    for (const clave of claves()) {
      for (const a of leerAvisos(clave)) {
        if (a.estado !== 'disparando' || enVuelo.has(`${clave}/${a.id}`)) continue;
        const r = pendientes.cerrarAviso(clave, a.id, { estado: 'fallido', detalle: 'se reinició el daemon durante el turno' }, undefined, ahora());
        if (r.ok) { n += 1; await avisar(clave, textoSinModelo(vozDe(clave), a, 'se cortó al reiniciarse el daemon')); }
      }
    }
    return n;
  };

  return {
    pasada,
    recuperar,
    alCerrarDe,
    /** Para las pruebas: los cierres que esperan el lock. */
    cierresPendientes: () => cierresPendientes.size,
    arrancar() {
      if (timer) return;
      recuperar().catch((err) => log.error?.(`[avisos] Al recuperar: ${err?.message || err}`)).finally(() => {
        pasada().catch(() => {});
        timer = setInterval(() => { pasada().catch((err) => log.error?.(`[avisos] ${err?.message || err}`)); }, INTERVALO_MS);
        timer.unref?.();
      });
    },
    parar() { if (timer) clearInterval(timer); timer = null; }
  };
}
