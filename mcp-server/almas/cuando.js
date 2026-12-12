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

// ── FEAT-245 D1 — Avisos que se repiten ──────────────────────────────────────────────────────────────────────────────
//
// La regla vive en el aviso como `repite`: `{ cada: 'dia'|'semana'|'mes', dias?: [0..6], dia?: 1..31, hora: 'HH:MM' }`.
// La hora sale siempre de `cuando` (R1 F4): nadie la manda de afuera. Todo es en hora local y con el constructor local
// de `Date`, así una hora que no existe por un salto de horario cae una después y la vez siguiente vuelve a `hora`.

const CADAS = Object.freeze(['dia', 'semana', 'mes']);
const NOMBRES_DIA = Object.freeze(['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']);
const PLURAL_DIA = Object.freeze(['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados']);
const ABREV = Object.freeze({ dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 });
const RE_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const FORMAS_REPITE = '"diario", "lun-vie", "lun,mie,vie", "semanal" o "mensual"';

const horaDe = (fecha) => hora(fecha);
const ordenSemana = (d) => (d + 6) % 7; // lunes primero, para decirlo

/**
 * Una regla guardada, validada y copiada; `null` si no es válida (un `avisos.json` editado a mano, R2 F4). Lo que no es de
 * la regla se descarta.
 */
function normalizarRepite(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (!CADAS.includes(r.cada) || typeof r.hora !== 'string' || !RE_HORA.test(r.hora)) return null;
  if (r.cada === 'dia') return { cada: 'dia', hora: r.hora };
  if (r.cada === 'semana') {
    if (!Array.isArray(r.dias) || !r.dias.length || r.dias.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return null;
    return { cada: 'semana', dias: [...new Set(r.dias)].sort((a, b) => a - b), hora: r.hora };
  }
  if (!Number.isInteger(r.dia) || r.dia < 1 || r.dia > 31) return null;
  return { cada: 'mes', dia: r.dia, hora: r.hora };
}

/** La primera vez **estrictamente posterior** a `despuesDe` que cumple la regla; `null` si la regla no es válida. */
function siguiente(repite, despuesDe) {
  const r = normalizarRepite(repite);
  const base = despuesDe instanceof Date ? despuesDe : new Date(despuesDe);
  if (!r || !Number.isFinite(base.getTime())) return null;
  const [h, m] = r.hora.split(':').map(Number);
  const y = base.getFullYear();
  const mes = base.getMonth();
  const d0 = base.getDate();
  if (r.cada === 'mes') {
    for (let k = 0; k <= 13; k += 1) {
      const ultimo = new Date(y, mes + k + 1, 0).getDate();
      const c = new Date(y, mes + k, Math.min(r.dia, ultimo), h, m);
      if (c > base) return c;
    }
    return null;
  }
  for (let i = 0; i <= 8; i += 1) {
    const c = new Date(y, mes, d0 + i, h, m);
    if (c > base && (r.cada === 'dia' || r.dias.includes(c.getDay()))) return c;
  }
  return null;
}

/**
 * La primera vez de una regla que arranca en `fecha`: `fecha` misma si la cumple, si no la que viene (D1). Se compara al
 * minuto: «en 2h» trae los segundos del pedido, y la vez de las 01:40:00 no tiene que quedar atrás de las 01:40:30 (impl R1 F2).
 */
const primeraVez = (repite, fecha) => siguiente(repite, new Date(Math.floor(fecha.getTime() / 60000) * 60000 - 1));

/** «todos los lunes», «de lunes a viernes», «los martes y jueves», «todos los días», «todos los meses el 15». */
function describir(repite, { conHora = true } = {}) {
  const r = normalizarRepite(repite);
  if (!r) return 'una regla que no se entiende';
  let t;
  if (r.cada === 'dia' || (r.cada === 'semana' && r.dias.length === 7)) t = 'todos los días';
  else if (r.cada === 'mes') t = `todos los meses el ${r.dia}`;
  else if (r.dias.join() === '1,2,3,4,5') t = 'de lunes a viernes';
  else if (r.dias.length === 1) t = `todos los ${PLURAL_DIA[r.dias[0]]}`;
  else {
    const n = [...r.dias].sort((a, b) => ordenSemana(a) - ordenSemana(b)).map((d) => PLURAL_DIA[d]);
    t = `los ${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}`;
  }
  return conHora ? `${t}, ${r.hora}` : t;
}

const sinTildes = (t) => String(t ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

/**
 * D3 — `repite` de la herramienta, en texto, a una regla. `fecha` es la de `cuando` (de ahí salen la hora, el día de la
 * semana de «semanal» y el del mes de «mensual»). `{ ok: true, repite }` o `{ ok: false, motivo }`.
 */
function repeticion(texto, fecha) {
  const t = sinTildes(texto);
  const no = { ok: false, motivo: `no entiendo repite «${String(texto ?? '').trim().slice(0, 40)}»: usá ${FORMAS_REPITE}` };
  if (!t) return no;
  const h = horaDe(fecha);
  if (t === 'diario' || t === 'todos los dias' || t === 'cada dia') return { ok: true, repite: { cada: 'dia', hora: h } };
  if (t === 'lun-vie' || t === 'dias de semana' || t === 'de lunes a viernes' || t === 'dias habiles') return { ok: true, repite: { cada: 'semana', dias: [1, 2, 3, 4, 5], hora: h } };
  if (t === 'semanal' || t === 'todas las semanas' || t === 'cada semana') return { ok: true, repite: { cada: 'semana', dias: [fecha.getDay()], hora: h } };
  if (t === 'mensual' || t === 'todos los meses' || t === 'cada mes') return { ok: true, repite: { cada: 'mes', dia: fecha.getDate(), hora: h } };
  // R2 F1 — Abreviaturas o nombres enteros, separados por coma o «y», con «todos los» o «los» adelante.
  const partes = t.replace(/^(todos |todas )?(los |las )?/, '').split(/\s*(?:,|\sy\s)\s*/).filter(Boolean);
  const dias = partes.map((p) => {
    const n = NOMBRES_DIA.findIndex((x, i) => sinTildes(x) === p || sinTildes(PLURAL_DIA[i]) === p);
    return n >= 0 ? n : (p.length === 3 && Object.hasOwn(ABREV, p) ? ABREV[p] : -1);
  });
  if (!dias.length || dias.some((d) => d < 0)) return no;
  return { ok: true, repite: { cada: 'semana', dias: [...new Set(dias)].sort((a, b) => a - b), hora: h } };
}

/**
 * D5 — `repite` de la API v2, ya armado: `{ cada, dias?, dia? }`. Sin `hora` (sale de `cuando`); sin `dias`, el día de
 * `cuando`; sin `dia`, el del mes de `cuando`. `{ ok: true, repite }` o `{ ok: false, motivo }`.
 */
function repeticionDeApi(obj, fecha) {
  if (obj === null || obj === undefined) return { ok: true, repite: null };
  if (typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, motivo: 'repite tiene que ser un objeto o null' };
  const extra = Object.keys(obj).filter((k) => !['cada', 'dias', 'dia'].includes(k));
  if (extra.length) return { ok: false, motivo: `repite no lleva ${extra.join(', ')}${extra.includes('hora') ? ': la hora sale de cuando' : ''}` };
  if (!CADAS.includes(obj.cada)) return { ok: false, motivo: `repite.cada tiene que ser ${CADAS.join(', ')}` };
  const h = horaDe(fecha);
  if (obj.cada === 'dia') return obj.dias === undefined && obj.dia === undefined ? { ok: true, repite: { cada: 'dia', hora: h } } : { ok: false, motivo: 'repite «dia» no lleva días' };
  if (obj.cada === 'semana') {
    if (obj.dia !== undefined) return { ok: false, motivo: 'repite «semana» lleva dias, no dia' };
    const dias = obj.dias === undefined ? [fecha.getDay()] : obj.dias;
    const r = normalizarRepite({ cada: 'semana', dias, hora: h });
    return r ? { ok: true, repite: r } : { ok: false, motivo: 'repite.dias tiene que ser una lista de 0 (domingo) a 6 (sábado), con al menos uno' };
  }
  if (obj.dias !== undefined) return { ok: false, motivo: 'repite «mes» lleva dia, no dias' };
  const r = normalizarRepite({ cada: 'mes', dia: obj.dia === undefined ? fecha.getDate() : obj.dia, hora: h });
  return r ? { ok: true, repite: r } : { ok: false, motivo: 'repite.dia tiene que ser de 1 a 31' };
}

Object.assign(module.exports, { CADAS, FORMAS_REPITE, horaDe, normalizarRepite, siguiente, primeraVez, describir, repeticion, repeticionDeApi });
