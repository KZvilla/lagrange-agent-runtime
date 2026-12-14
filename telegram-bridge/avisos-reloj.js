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
const CORTADO = Symbol('cortado');
/** Pasado esto de su hora, la consigna dice que llega tarde. */
export const TOLERANCIA_MS = 5 * 60_000;
/** FEAT-245 (R2 F9) — Un envío que no resuelve no bloquea la pasada: pasado esto cuenta como no mandado. */
export const CORTE_ENVIO_MS = 30_000;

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

/** FEAT-245 D4 — Lo que llega en `modo: "texto"`: el texto tal cual, sin turno. */
export function textoSolo(aviso) {
  return `⏰ ${aviso.texto}`;
}

/**
 * La consigna del turno: lo que el alma lee. No es algo que dijo el usuario (R2 F8). FEAT-245 — Uno que se repite dice la
 * regla (así no lo trata como algo nuevo) y uno del usuario dice que lo pidió él, no que lo agendó ella (R1 F5).
 */
export function consigna(aviso, ahora = Date.now(), cuando = cuandoReal(), { conTarea = true } = {}) {
  const de = cuando.corto(new Date(aviso.creado));
  const para = cuando.corto(new Date(aviso.cuando));
  const tarde = ahora - Date.parse(aviso.cuando) > TOLERANCIA_MS ? ` Llega tarde: era para ${para}.` : '';
  const delUsuario = aviso.por === 'usuario';
  // FEAT-251 D2 — Con tarea vigente, la cabeza dice «con tarea» y la consigna pide hacerla. Sin tarea vigente, la de siempre,
  // carácter por carácter (la caché de los avisos de antes).
  const tarea = tareaVigente(aviso, conTarea);
  const con = tarea ? ' con tarea' : '';
  let cabeza;
  if (aviso.repite) cabeza = `Aviso${con} que se repite (${cuando.describir(aviso.repite)}), ${delUsuario ? 'que te pidió el usuario' : `agendado el ${de}`}`;
  else cabeza = delUsuario ? `Aviso${con} que te pidió el usuario para ${para}` : `Aviso${con} que agendaste el ${de} para ${para}`;
  if (tarea) return `[${cabeza}: «${aviso.texto}». La tarea: «${aviso.tarea}». Hacela con tus herramientas y después contale al usuario lo que encontraste. Si no se puede, decile por qué.${tarde}]`;
  return `[${cabeza}: «${aviso.texto}». Escribile al usuario.${tarde}]`;
}

/**
 * FEAT-251 D4 (R2 F3) — La tarea corre si es del usuario o la casilla del alma está prendida. La misma regla que
 * `pendientes.tareaVigente`, sin depender del almacén.
 */
export const tareaVigente = (aviso, conTarea = true) => Boolean(aviso && typeof aviso.tarea === 'string' && aviso.tarea && (aviso.por === 'usuario' || conTarea));

/**
 * @param {object} d
 * @param {() => string[]} [d.claves]
 * @param {object} [d.pendientes]  `almas/pendientes.js`
 * @param {(clave: string, aviso: object, o: { alCerrar: Function, texto: string }) => Promise<{ok: boolean, tareaId?: string|null, motivo?: string}>} d.despachar
 * @param {(clave: string, texto: string) => Promise<unknown>|unknown} d.notificar   el texto sin modelo
 * @param {(clave: string) => string|null} [d.vozDe]
 * @param {(clave: string) => boolean} [d.conTarea]  FEAT-251 D4: si los avisos con tarea del alma están prendidos
 * @param {() => number} [d.ahora]
 */
export function crearReloj({ claves = () => rutasReal().listarClaves(), pendientes = pendientesReal(), despachar, notificar, vozDe = () => null, conTarea = () => true, ahora = Date.now, log = console, corteEnvioMs = CORTE_ENVIO_MS } = {}) {
  let timer = null;
  let corriendo = false;
  const enVuelo = new Set();
  // Un cierre que no se pudo escribir (el archivo estaba tomado) se reintenta en cada pasada: si no, el aviso quedaría
  // `disparando` hasta el próximo reinicio y ahí se mandaría otra vez su texto.
  const cierresPendientes = new Map();

  /**
   * Manda un texto sin modelo. Devuelve si salió: `false` o `null` de `notificar` (no hay a quién), una excepción o el
   * corte de 30 s cuentan como no mandado (FEAT-245, R1 F7 y R2 F9).
   */
  const avisar = async (clave, texto) => {
    let reloj = null;
    try {
      const corte = new Promise((ok) => { reloj = setTimeout(() => ok(CORTADO), corteEnvioMs); reloj.unref?.(); });
      const r = await Promise.race([Promise.resolve().then(() => notificar(clave, texto)), corte]);
      if (r === CORTADO) { log.error?.(`[avisos] El aviso de ${clave} no salió en ${corteEnvioMs / 1000} s.`); return false; }
      return r !== false && r !== null;
    } catch (err) {
      log.error?.(`[avisos] No se pudo mandar el aviso de ${clave}: ${err?.message || err}`);
      return false;
    } finally {
      if (reloj) clearTimeout(reloj);
    }
  };
  /** FEAT-245 — El cierre de una vez. Si no se pudo escribir, se reintenta en cada pasada salvo que ya haya terminado (R2 F9). */
  const cerrar = (clave, id, estado, detalle, t = ahora()) => {
    const r = pendientes.cerrarVez(clave, id, { estado, detalle }, undefined, t);
    if (!r.ok) {
      log.error?.(`[avisos] No se pudo cerrar ${clave}/${id}: ${r.motivo}`);
      // Solo lo que puede andar después (el archivo tomado o ilegible); un 404 o un 409 no se arreglan solos (impl R1 F3).
      if (r.codigo === 503 || r.codigo >= 500) cierresPendientes.set(`${clave}/${id}`, { clave, id, estado, detalle });
    }
    return r;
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
      // FEAT-245 (R1 F9) — Uno que se repite: esto cierra **esta vez**; la serie sigue.
      cerrar(clave, aviso.id, final, motivo);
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
    // FEAT-245 D4 (R1 F7) — `modo: "texto"`: el texto tal cual, sin turno ni freno de cupo. Ya está en `disparando`, así
    // que un cierre que no se pudo escribir no lo vuelve a mandar en la pasada siguiente.
    if (pendientes.modoDe(m.item) === 'texto') {
      try {
        const ok = await avisar(clave, textoSolo(m.item));
        cerrar(clave, aviso.id, ok ? 'hecho' : 'fallido', ok ? null : 'no hay a quién avisarle');
      } finally {
        enVuelo.delete(id);
      }
      return;
    }
    const alCerrar = alCerrarDe(clave, m.item);
    try {
      // FEAT-251 — La casilla se lee una vez por disparo: la consigna y lo que se le pasa al turno (D3) dicen lo mismo.
      let prendida = true;
      try { prendida = conTarea(clave) !== false; } catch {}
      const r = await despachar(clave, m.item, { alCerrar, texto: consigna(m.item, ahora(), undefined, { conTarea: prendida }), tareaVigente: tareaVigente(m.item, prendida) });
      if (!r || !r.ok) await alCerrar({ estado: 'fallido', motivo: (r && r.motivo) || 'no se pudo encolar' });
      else if (r.tareaId) pendientes.anotarTurno(clave, aviso.id, r.tareaId, undefined, ahora());
    } catch (err) {
      await alCerrar({ estado: 'fallido', motivo: err?.message || String(err) });
    }
  };

  const reintentarCierres = () => {
    for (const [k, c] of cierresPendientes) {
      const r = pendientes.cerrarVez(c.clave, c.id, { estado: c.estado, detalle: c.detalle }, undefined, ahora());
      if (r.ok || (r.codigo >= 400 && r.codigo < 500)) cierresPendientes.delete(k);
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
            // FEAT-245 D2 — Uno que se repite se reagenda para la próxima vez futura: un solo texto, por más días perdidos.
            const r = pendientes.cerrarVez(clave, a.id, { estado: 'tarde', detalle: 'el daemon no estaba a esa hora' }, undefined, t);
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
        // FEAT-245 (impl R1 F6) — Uno en `modo: "texto"` se manda apenas pasa a `disparando`: si el reinicio lo cortó, lo más
        // probable es que ya haya salido. Se cierra sin mandarlo otra vez (mandarlo dos veces es lo que no puede pasar).
        if (pendientes.modoDe(a) === 'texto') {
          const r = pendientes.cerrarVez(clave, a.id, { estado: 'fallido', detalle: 'se reinició el daemon mientras lo mandaba: puede que no haya llegado' }, undefined, ahora());
          if (r.ok) n += 1;
          continue;
        }
        const r = pendientes.cerrarVez(clave, a.id, { estado: 'fallido', detalle: 'se reinició el daemon durante el turno' }, undefined, ahora());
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
