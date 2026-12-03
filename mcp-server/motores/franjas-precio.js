'use strict';

/**
 * 3.3.0 — Las franjas de precio de un modelo, del catálogo de Go (`GET /openai/v1/models`, `cost.multipliers`).
 *
 * Go declara para algunos modelos un multiplicador por horario: el 2026-12-03, `deepseek-v4.1-flash` y `deepseek-v4-pro`
 * cuestan el doble de lunes a viernes, de 01 a 04 y de 06 a 10 UTC. La forma es genérica, y cualquier modelo que la
 * traiga queda cubierto sin tocar código:
 *
 *   { when: { utc_days: { in: ['mon', …] }, any: [ { all: [ { utc_hours: { gte: '01:00' } }, { utc_hours: { lt: '04:00' } } ] }, … ] },
 *     factor: 2 }
 *
 * Las claves de una condición se cumplen todas (`utc_days`, `utc_hours`, `any`, `all`). Una regla con una clave que no
 * se conoce se descarta entera: mejor no avisar que avisar mal. Solo informa (el badge de la terminal); el costo real
 * de cada turno sigue saliendo de `usage.opencode.allowance`, que ya trae el multiplicador aplicado.
 *
 * Es una hoja (sin dependencias).
 */

const DIAS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const RE_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OPERADORES = Object.freeze(['gte', 'gt', 'lt', 'lte']);
const MAX_REGLAS = 8;
const MAX_PROFUNDIDAD = 4;
const MINUTO = 60 * 1000;
// Una semana más un día: alcanza para encontrar el final y la próxima franja de cualquier regla por día y hora.
const HORIZONTE_MIN = 8 * 24 * 60;

function minutosDe(hhmm) {
  const m = RE_HORA.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** La condición validada (con las horas en minutos), o `null` si trae algo que no se conoce. */
function condicion(c, profundidad = 0) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || profundidad > MAX_PROFUNDIDAD) return null;
  const salida = {};
  for (const [clave, valor] of Object.entries(c)) {
    if (clave === 'utc_days') {
      const dias = valor && Array.isArray(valor.in) && Object.keys(valor).length === 1 ? valor.in : null;
      if (!dias || !dias.length || !dias.every((d) => DIAS.includes(d))) return null;
      salida.dias = [...new Set(dias)];
    } else if (clave === 'utc_hours') {
      if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null;
      const horas = {};
      for (const [op, hhmm] of Object.entries(valor)) {
        const min = OPERADORES.includes(op) ? minutosDe(hhmm) : null;
        if (min === null) return null;
        horas[op] = min;
      }
      if (!Object.keys(horas).length) return null;
      salida.horas = horas;
    } else if (clave === 'any' || clave === 'all') {
      if (!Array.isArray(valor) || !valor.length) return null;
      const hijas = valor.map((h) => condicion(h, profundidad + 1));
      if (hijas.some((h) => h === null)) return null;
      salida[clave] = hijas;
    } else {
      return null;
    }
  }
  return Object.keys(salida).length ? salida : null;
}

/** `cost.multipliers` de un modelo del catálogo → `[{ factor, cuando }]` válidas (las otras, afuera). */
function normalizar(multipliers) {
  if (!Array.isArray(multipliers)) return [];
  const reglas = [];
  for (const m of multipliers.slice(0, MAX_REGLAS)) {
    const factor = m && typeof m.factor === 'number' && Number.isFinite(m.factor) && m.factor > 0 && m.factor <= 100 ? m.factor : null;
    const cuando = m ? condicion(m.when) : null;
    if (factor !== null && factor !== 1 && cuando) reglas.push({ factor, cuando });
  }
  return reglas;
}

function cumple(c, fecha) {
  if (c.dias && !c.dias.includes(DIAS[fecha.getUTCDay()])) return false;
  if (c.horas) {
    const min = fecha.getUTCHours() * 60 + fecha.getUTCMinutes();
    const h = c.horas;
    if ('gte' in h && !(min >= h.gte)) return false;
    if ('gt' in h && !(min > h.gt)) return false;
    if ('lt' in h && !(min < h.lt)) return false;
    if ('lte' in h && !(min <= h.lte)) return false;
  }
  if (c.all && !c.all.every((x) => cumple(x, fecha))) return false;
  if (c.any && !c.any.some((x) => cumple(x, fecha))) return false;
  return true;
}

/** El factor en `fecha`: el producto de las reglas que se cumplen (1 si ninguna). */
function factorEn(reglas, fecha) {
  let f = 1;
  for (const r of reglas) if (cumple(r.cuando, fecha)) f *= r.factor;
  return f;
}

/**
 * `{ factor, hasta, proxima }` en `ahora`, o `null` sin reglas. `hasta` es cuándo cambia el factor (ISO, al minuto);
 * `proxima` es la próxima franja con un factor distinto de 1 que empieza después de `ahora`: `{ desde, hasta, factor }`.
 * Se recorre de a un minuto: las reglas son por día y hora en punto o al minuto.
 */
function estado(reglas, ahora = new Date()) {
  if (!Array.isArray(reglas) || !reglas.length) return null;
  const inicio = new Date(Math.floor(new Date(ahora).getTime() / MINUTO) * MINUTO);
  const factor = factorEn(reglas, inicio);
  const en = (i) => new Date(inicio.getTime() + i * MINUTO);
  let i = 1;
  while (i <= HORIZONTE_MIN && factorEn(reglas, en(i)) === factor) i++;
  const hasta = i <= HORIZONTE_MIN ? en(i).toISOString() : null;
  let proxima = null;
  for (let j = i; j <= HORIZONTE_MIN; j++) {
    const f = factorEn(reglas, en(j));
    if (f === 1) continue;
    let k = j + 1;
    while (k <= HORIZONTE_MIN && factorEn(reglas, en(k)) === f) k++;
    proxima = { desde: en(j).toISOString(), hasta: k <= HORIZONTE_MIN ? en(k).toISOString() : null, factor: f };
    break;
  }
  return { factor, hasta, proxima };
}

module.exports = { DIAS, normalizar, factorEn, estado };
