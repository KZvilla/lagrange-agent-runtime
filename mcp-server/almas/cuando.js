'use strict';

/**
 * FEAT-244 D3 — Cuándo dispara un aviso, sin modelo. La idea de `horarios.js` (tag `v3.15.0`): un horario mal entendido
 * no avisa, dispara. Por eso hay dos formas y ninguna más, y lo demás («mañana a las 9») lo traduce el alma, que sabe la
 * fecha y la hora. Puro: no toca disco y el instante se inyecta.
 *
 *   `en 20m`, `en 2h`, `en 3d` (también `min`, `minutos`, `horas`, `días`)   → dentro de ese rato
 *   `2026-12-12 09:00` (o con `T`)                                          → ese día a esa hora, en hora local
 *
 * S0 (2026-12-11): con estas dos formas, 6/6 horas exactas.
 */

const MIN_MS = 2 * 60000;
const MAX_DIAS = 400;
const MAX_MS = MAX_DIAS * 86400000;
const FORMAS = '"en 20m", "en 2h", "en 3d" o "AAAA-MM-DD HH:MM"';

const UNIDADES = [
  [/^(m|min|mins|minuto|minutos)$/, 60000],
  [/^(h|hs|hora|horas)$/, 3600000],
  [/^(d|dia|dias|día|días)$/, 86400000]
];

/** `{ ok: true, fecha }` o `{ ok: false, motivo }`, con un motivo que el alma pueda corregir. */
function interpretar(texto, ahora = new Date()) {
  const t = String(texto ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return { ok: false, motivo: `falta cuándo: ${FORMAS}` };
  let fecha = null;
  let m = /^en (\d{1,6}) ?([a-zíá]+)$/.exec(t);
  if (m) {
    const u = UNIDADES.find(([re]) => re.test(m[2]));
    if (!u) return { ok: false, motivo: `no entiendo «${String(texto).trim().slice(0, 40)}»: usá ${FORMAS}` };
    fecha = new Date(ahora.getTime() + Number(m[1]) * u[1]);
  } else {
    m = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(t);
    if (!m) return { ok: false, motivo: `no entiendo «${String(texto).trim().slice(0, 40)}»: usá ${FORMAS}` };
    const [a, mes, dia, h, min] = m.slice(1).map(Number);
    if (h > 23 || min > 59) return { ok: false, motivo: 'esa hora no existe' };
    fecha = new Date(a, mes - 1, dia, h, min);
    if (fecha.getFullYear() !== a || fecha.getMonth() !== mes - 1 || fecha.getDate() !== dia) return { ok: false, motivo: 'esa fecha no existe' };
  }
  const falta = fecha.getTime() - ahora.getTime();
  if (falta < 0) return { ok: false, motivo: 'esa hora ya pasó' };
  if (falta < MIN_MS) return { ok: false, motivo: 'es dentro de menos de 2 minutos' };
  if (falta > MAX_MS) return { ok: false, motivo: `es a más de ${MAX_DIAS} días` };
  return { ok: true, fecha };
}

const dosDigitos = (n) => String(n).padStart(2, '0');
const hora = (d) => `${dosDigitos(d.getHours())}:${dosDigitos(d.getMinutes())}`;

/** «en 9 h 20 min», «en 3 días», «en 5 min». */
function falta(fecha, ahora = new Date()) {
  const min = Math.max(0, Math.round((fecha.getTime() - ahora.getTime()) / 60000));
  if (min < 60) return `en ${min} min`;
  if (min < 48 * 60) {
    const h = Math.floor(min / 60);
    const resto = min % 60;
    return `en ${h} h${resto ? ` ${resto} min` : ''}`;
  }
  return `en ${Math.round(min / 1440)} días`;
}

/** «sábado 12 de diciembre, 09:00 (en 9 h 20 min)»: lo que se le devuelve al alma para que lo confirme. */
function enPalabras(fecha, ahora = new Date()) {
  const dia = fecha.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', ...(fecha.getFullYear() !== ahora.getFullYear() ? { year: 'numeric' } : {}) });
  return `${dia}, ${hora(fecha)} (${falta(fecha, ahora)})`;
}

/** «sáb 12/12 09:00»: para el pie y las listas. */
function corto(fecha) {
  const dia = fecha.toLocaleDateString('es-AR', { weekday: 'short' }).replace(/\.$/, '');
  return `${dia} ${fecha.getDate()}/${fecha.getMonth() + 1} ${hora(fecha)}`;
}

module.exports = { interpretar, enPalabras, corto, falta, MIN_MS, MAX_DIAS, FORMAS };
