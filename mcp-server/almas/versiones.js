'use strict';

/**
 * FEAT-215 (parte B) — Cuál imagen es cuál: cómo se nombra cada una ante el alma, y qué dice el usuario cuando elige entre
 * varias versiones. Sin estado: los datos vienen del índice (`indice.candidatas`, `vistasPendientes`).
 */

const { normalizar } = require('./pide-imagen.js');
const { sanearParaInyeccion } = require('./escaneo.js');

const ENTERO = (v) => (Number.isInteger(v) && v > 0 ? v : null);
/** «#7», «#7 y #8», «#7, #8 y #9». */
const lista = (nums) => {
  const t = nums.map((n) => `#${n}`);
  return t.length < 2 ? t.join('') : `${t.slice(0, -1).join(', ')} y ${t[t.length - 1]}`;
};

/** «Imagen #8 · otra versión de la #7 (…) · partió de la #5», o «Tu imagen» si es de antes de que tuvieran número. */
function rotulo(v) {
  const num = ENTERO(v.num);
  // FEAT-214 — Una del taller no es suya: la hizo el usuario a mano.
  if (v.origen === 'taller') return num ? `Imagen #${num} · la hizo el usuario en el taller` : 'Una imagen que el usuario hizo en el taller';
  const partes = [num ? `Imagen #${num}, tuya` : 'Tu imagen'];
  const de = ENTERO(v.deNum);
  if (v.origen === 'version') partes.push(`otra versión${de ? ` de la #${de}` : ''} (mismo pedido, otra semilla): la pidió el usuario por su cuenta`);
  else if (v.origen === 'variante') partes.push(`una variación${de ? ` de la #${de}` : ''}: la pidió el usuario por su cuenta`);
  const base = ENTERO(v.baseNum);
  if (base && base !== de) partes.push(`partió de la #${base}`);
  return partes.join(' · ');
}

/** FEAT-236 (D1) — Cuánto del prompt de una imagen ve el alma: cada vista pesa en el contexto de cada turno. */
const TOPE_PROMPT_VISTO = 300;
/**
 * FEAT-236 (D1) — El prompt de una imagen tal como lo ve el alma: `{ texto, cortado }`. Cortado, termina en «…»: antes el
 * corte no se veía y el alma creyó que el modelo recibía el prompt cortado (FEAT-235 §7).
 */
function promptDe(v) {
  const t = sanearParaInyeccion(String(v.prompt || '')).replace(/\s+/g, ' ').trim();
  return t.length > TOPE_PROMPT_VISTO ? { texto: `${t.slice(0, TOPE_PROMPT_VISTO).trimEnd()}…`, cortado: true } : { texto: t, cortado: false };
}
/**
 * FEAT-236 (D1) — La frase con el prompt: dice quién lo escribió (el refinador, no la línea del alma) y, si está cortado,
 * que el modelo lo recibió entero.
 */
function frasePrompt(v) {
  const p = promptDe(v);
  return `El prompt que escribió el refinador a partir de tu pedido (no es tu línea)${p.cortado ? ` (acá ves los primeros ${TOPE_PROMPT_VISTO} caracteres; el modelo lo recibió entero)` : ''}: «${p.texto}»`;
}

/** Lo que antecede a las vistas de un turno si algunas son del mismo pedido, o `''`. */
function avisoDeGrupos(vistas) {
  const grupos = new Map();
  const raizDe = (v) => {
    let raiz = ENTERO(v.num);
    let actual = v;
    for (let i = 0; i < 4 && actual && actual.origen === 'version' && ENTERO(actual.deNum); i++) {
      raiz = actual.deNum;
      actual = vistas.find((x) => x.num === raiz);
    }
    return raiz;
  };
  for (const v of vistas) {
    const raiz = raizDe(v);
    if (!raiz || !ENTERO(v.num)) continue;
    if (!grupos.has(raiz)) grupos.set(raiz, []);
    grupos.get(raiz).push(v.num);
  }
  return [...grupos.values()].filter((g) => g.length > 1).map((g) => `[Las ${lista(g)} son versiones del mismo pedido: una sola corrida, no ${g.length}.]`).join('\n');
}

const ORDINALES = [['primera', 'primer', 'first'], ['segunda', 'second'], ['tercera', 'third'], ['cuarta', 'fourth']];

/*
 * FEAT-236 (D2, R2-F1) — Los números de imagen que nombra un mensaje, únicos y en orden. `estricto` (D2): solo «#N» y
 * «imagen / versión / número N»; «a la 1» o «el 2 de mayo» son horas y fechas. Amplio (`nombraVersion`, que después filtra
 * contra su lista cerrada): también «la N», «el N» y un número suelto.
 */
const RE_NUMEROS_ESTRICTO = /(?:#\s*|\b(?:version|imagen|numero)\s+#?)(\d{1,6})\b/g;
const RE_NUMEROS_AMPLIO = /(?:#|\bla |\bel |\bversion |\bimagen |\bnumero )\s*#?(\d{1,6})\b|^\s*(\d{1,6})\s*[.!]?\s*$/g;
function numerosNombrados(mensaje, { estricto = true } = {}) {
  const t = normalizar(String(mensaje || ''));
  const nums = [];
  for (const m of t.matchAll(estricto ? RE_NUMEROS_ESTRICTO : RE_NUMEROS_AMPLIO)) {
    const n = Number(m[1] || m[2]);
    if (Number.isInteger(n) && n > 0 && !nums.includes(n)) nums.push(n);
  }
  return nums;
}

/** ¿El usuario nombra una (o todas) de esas versiones? Solo para el recordatorio: no vale como pedido. */
function nombraVersion(mensaje, nums) {
  const t = normalizar(mensaje);
  if (numerosNombrados(mensaje, { estricto: false }).some((n) => nums.includes(n))) return true;
  if (/\b(?:las|los) (?:dos|tres|cuatro|\d)\b|\bambas\b|\bambos\b|\btodas\b|\btodos\b|\bcada una\b|\bboth\b|\ball of them\b/.test(t)) return true;
  if (/\bla (?:ultima|anterior|mas nueva|nueva)\b/.test(t)) return true;
  return ORDINALES.slice(0, nums.length).some((o) => o.some((p) => new RegExp(`\\b${p}\\b`).test(t)));
}

module.exports = { TOPE_PROMPT_VISTO, lista, rotulo, promptDe, frasePrompt, avisoDeGrupos, numerosNombrados, nombraVersion };
