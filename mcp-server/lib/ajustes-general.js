/**
 * FEAT-159 — La sección `general` de Ajustes: los valores por defecto de agy
 * (`model`, `effort`, `timeout_minutes`), los avisos de fondo del mod (`background_toasts`) y
 * el freno de cuota de cada motor con cupo por ventanas (`motores.<motor>.freno_cuota`; FEAT-203: antes
 * `freno_cuota_5h`, que se sigue leyendo donde el motor lo acepta).
 *
 * Una sola validación para el panel y para `set_config` (BE-117). `effort` se
 * valida solo: `esfuerzoParaCli` ya descarta en ejecución el que el modelo no
 * admite, y `set_config` recibe parches parciales (un `effort` sin `model`).
 *
 * BE-185 y BE-192 — Lo retirado (`CLAVES_RETIRADAS` de `config.js`) se ignora al leer, y pedirlo al guardar es un error
 * claro (no se ignora en silencio).
 */
'use strict';

const { tiposAvisosFondo, TIPOS_AVISOS_FONDO, timeoutValido, TIMEOUT_MAX, CLAVES_RETIRADAS, avisoRetirado } = require('./config.js');
const configMotores = require('../motores/config-motores.js');
const { CAPACIDADES } = require('../motores/capacidades.js');
const { CLAVES_DE_SECCION } = require('../motores/roles.js');
const { normalizarModo } = require('../motores/antigravity/modo.js');
const webConfig = require('../almas/web-config.js');
const encargosConfig = require('./encargos-config.js');

const ESFUERZOS = ['low', 'medium', 'high'];
// FEAT-203 S0 — Los motores con cupo por ventanas (antes, una lista fija de dos): Ajustes y la ficha de Motores no divergen.
const MOTORES_CON_FRENO = Object.freeze(Object.keys(CAPACIDADES).filter((m) => CAPACIDADES[m].cupo === 'ventanas'));
// FEAT-191 — `agy_modo`: auto (Lagrange lanza agy) o manual (nunca lo lanza; lo maneja el usuario).
const MODOS_AGY = ['auto', 'manual'];
const CLAVES = ['model', 'effort', 'timeout_minutes', 'background_toasts', 'frenos', 'agy_modo', 'agy_auto_recoger', 'agy_motores_en_agy', 'almas_traspaso', 'almas_en_vivo', 'almas_web', 'almas_web_tope', 'almas_web_apagada_por', 'almas_herramientas', 'almas_herramientas_fuera', 'almas_avisos_repetidos', 'almas_avisos_tarea', 'almas_avisos_encargan', 'almas_encargos_cambios', 'almas_encargos_revision', 'almas_encargos', 'almas_encargos_carpetas', 'almas_encargos_por_dia', 'almas_encargos_entrega', 'almas_encargos_respaldo', 'go_catalogo_completo', 'go_modelos_que_entrenan', 'go_modelos_traducidos', 'historial_motores', 'aviso_terminal', 'telegram_aviso_keepassxc', 'telegram_enriquecido'];
/**
 * FEAT-247 (D6) — Las dos casillas del catálogo de Go, en Ajustes → General → Motores; viven en `motores.opencode-go` y se
 * escriben con `fusionarMotores`. `null` es el valor de fábrica: «Todos los modelos» prendida, «Modelos que entrenan» apagada.
 */
// FEAT-248 (D5) — Y «Modelos de otras APIs», prendida de fábrica (`null`).
const CASILLAS_GO = Object.freeze({ go_catalogo_completo: 'catalogo_completo', go_modelos_que_entrenan: 'modelos_que_entrenan', go_modelos_traducidos: 'modelos_traducidos' });
const casillaGo = (datos, clave) => {
  const s = datos && esObjeto(datos.motores) && esObjeto(datos.motores['opencode-go']) ? datos.motores['opencode-go'] : {};
  return s[clave] ?? null;
};
const MAX_MODELO = 128;
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const { ErrorAjuste } = require('./error-ajuste.js');

// FEAT-202 S4 — `freno_cuota` (la clave nueva) gana a su alias, como en el freno.
// FEAT-203 S0 — El alias solo cuenta en los motores que lo aceptan (`CLAVES_DE_SECCION`): opencode-go no, y el runtime
// lo descarta (`config.js`); mostrarlo sería mostrar un freno que no frena.
const aceptaAlias = (motor) => Boolean(CLAVES_DE_SECCION[motor] && CLAVES_DE_SECCION[motor].includes('freno_cuota_5h'));
const frenoDe = (datos, motor) => {
  const m = esObjeto(datos.motores) && esObjeto(datos.motores[motor]) ? datos.motores[motor] : null;
  if (!m) return undefined;
  if (m.freno_cuota !== undefined && m.freno_cuota !== null) return m.freno_cuota;
  return aceptaAlias(motor) ? m.freno_cuota_5h : undefined;
};
const aliasIgnorado = (datos, motor) => {
  const m = esObjeto(datos.motores) && esObjeto(datos.motores[motor]) ? datos.motores[motor] : null;
  return Boolean(m && !aceptaAlias(motor) && m.freno_cuota_5h !== undefined && m.freno_cuota_5h !== null && (m.freno_cuota === undefined || m.freno_cuota === null));
};

/** Lo crudo de la sección, para su versión: cambia si cambia el archivo. */
function crudoGeneral(datos) {
  return {
    model: datos.model ?? null,
    effort: datos.effort ?? null,
    timeout_minutes: datos.timeout_minutes ?? null,
    background_toasts: datos.background_toasts ?? null,
    agy_modo: datos.agy_modo ?? null,
    agy_auto_recoger: datos.agy_auto_recoger ?? null,
    agy_motores_en_agy: datos.agy_motores_en_agy ?? null, // FEAT-283
    almas_traspaso: datos.almas_traspaso ?? null,
    almas_en_vivo: datos.almas_en_vivo ?? null, // FEAT-270
    telegram_aviso_keepassxc: datos.telegram_aviso_keepassxc ?? null, // FEAT-277
    telegram_enriquecido: datos.telegram_enriquecido ?? null, // FEAT-278
    // FEAT-240 — En la versión: si el runtime apaga la web, un Ajustes abierto antes recibe 409 (R1 F4).
    almas_web: datos.almas_web ?? null,
    almas_web_tope: datos.almas_web_tope ?? null,
    almas_web_apagada_por: datos.almas_web_apagada_por ?? null,
    almas_herramientas: datos.almas_herramientas ?? null,
    almas_herramientas_fuera: datos.almas_herramientas_fuera ?? null,
    almas_avisos_repetidos: datos.almas_avisos_repetidos ?? null,
    // FEAT-251 — Los avisos con tarea.
    almas_avisos_tarea: datos.almas_avisos_tarea ?? null,
    almas_avisos_encargan: datos.almas_avisos_encargan ?? null,
    // FEAT-252 — Los encargos de cambio y su revisión.
    almas_encargos_cambios: datos.almas_encargos_cambios ?? null,
    almas_encargos_revision: datos.almas_encargos_revision ?? null,
    // FEAT-259 — El historial de las corridas automáticas.
    historial_motores: datos.historial_motores ?? null,
    // FEAT-261 — El aviso a Lagrange Terminal de lo que corre.
    aviso_terminal: datos.aviso_terminal ?? null,
    // FEAT-249 — Los encargos de las almas.
    almas_encargos: datos.almas_encargos ?? null,
    almas_encargos_carpetas: datos.almas_encargos_carpetas ?? null,
    almas_encargos_por_dia: datos.almas_encargos_por_dia ?? null,
    almas_encargos_entrega: datos.almas_encargos_entrega ?? null,
    almas_encargos_respaldo: datos.almas_encargos_respaldo ?? null,
    go_catalogo_completo: casillaGo(datos, 'catalogo_completo'),
    go_modelos_que_entrenan: casillaGo(datos, 'modelos_que_entrenan'),
    go_modelos_traducidos: casillaGo(datos, 'modelos_traducidos'),
    frenos: Object.fromEntries(MOTORES_CON_FRENO.map((m) => [m, frenoDe(datos, m) ?? null]))
  };
}

/**
 * Para la pantalla: `null` es «no está en el archivo» (rige el valor por
 * defecto). Lo que no valida se devuelve como `null` con un aviso.
 */
function leerGeneral(datos) {
  const avisos = [];
  const c = crudoGeneral(datos);
  const general = { model: null, effort: null, timeout_minutes: null, background_toasts: null, agy_modo: null, agy_auto_recoger: null, agy_motores_en_agy: null, almas_traspaso: null, almas_en_vivo: null, almas_web: null, almas_web_tope: null, almas_web_apagada_por: null, almas_herramientas: null, almas_herramientas_fuera: [], almas_avisos_repetidos: null, almas_avisos_tarea: null, almas_avisos_encargan: null, almas_encargos_cambios: null, almas_encargos_revision: null, almas_encargos: null, almas_encargos_carpetas: [], almas_encargos_por_dia: null, almas_encargos_entrega: null, almas_encargos_respaldo: null, go_catalogo_completo: null, go_modelos_que_entrenan: null, go_modelos_traducidos: null, historial_motores: null, aviso_terminal: null, telegram_aviso_keepassxc: null, telegram_enriquecido: null, frenos: {} };
  // FEAT-191 — Con la misma regla que el runtime (motores/antigravity/modo.js): "Manual " es manual.
  if (c.agy_modo === null) general.agy_modo = null;
  else if (normalizarModo(c.agy_modo)) general.agy_modo = normalizarModo(c.agy_modo);
  else avisos.push(`agy_modo = ${JSON.stringify(c.agy_modo)} se ignora (rige auto)`);
  if (c.agy_auto_recoger === null || typeof c.agy_auto_recoger === 'boolean') general.agy_auto_recoger = c.agy_auto_recoger;
  else avisos.push(`agy_auto_recoger = ${JSON.stringify(c.agy_auto_recoger)} se ignora (rige false)`);
  // FEAT-283 — Igual: apagada de fábrica, en el archivo solo queda `true`.
  if (c.agy_motores_en_agy === null || typeof c.agy_motores_en_agy === 'boolean') general.agy_motores_en_agy = c.agy_motores_en_agy;
  else avisos.push(`agy_motores_en_agy = ${JSON.stringify(c.agy_motores_en_agy)} se ignora (rige false)`);
  // FEAT-228 — `null` es prendido (el valor por defecto); en el archivo solo queda `false`.
  if (c.almas_traspaso === null || typeof c.almas_traspaso === 'boolean') general.almas_traspaso = c.almas_traspaso;
  else avisos.push(`almas_traspaso = ${JSON.stringify(c.almas_traspaso)} se ignora (rige true)`);
  // FEAT-270 — Igual que la de arriba.
  if (c.almas_en_vivo === null || typeof c.almas_en_vivo === 'boolean') general.almas_en_vivo = c.almas_en_vivo;
  else avisos.push(`almas_en_vivo = ${JSON.stringify(c.almas_en_vivo)} se ignora (rige true)`);
  // FEAT-277 — Igual.
  if (c.telegram_aviso_keepassxc === null || typeof c.telegram_aviso_keepassxc === 'boolean') general.telegram_aviso_keepassxc = c.telegram_aviso_keepassxc;
  else avisos.push(`telegram_aviso_keepassxc = ${JSON.stringify(c.telegram_aviso_keepassxc)} se ignora (rige true)`);
  // FEAT-278 — Igual.
  if (c.telegram_enriquecido === null || typeof c.telegram_enriquecido === 'boolean') general.telegram_enriquecido = c.telegram_enriquecido;
  else avisos.push(`telegram_enriquecido = ${JSON.stringify(c.telegram_enriquecido)} se ignora (rige true)`);
  // FEAT-245 D3 — Igual: `null` es prendido y en el archivo solo queda `false`.
  // FEAT-259 — `historial_motores`: `null` es prendido (en el archivo solo queda `false`).
  if (c.historial_motores === null || c.historial_motores === undefined || typeof c.historial_motores === 'boolean') general.historial_motores = c.historial_motores ?? null;
  else avisos.push(`historial_motores = ${JSON.stringify(c.historial_motores).slice(0, 40)} se ignora (rige true)`);
  // FEAT-261 — `aviso_terminal`: igual, `null` es prendido.
  if (c.aviso_terminal === null || c.aviso_terminal === undefined || typeof c.aviso_terminal === 'boolean') general.aviso_terminal = c.aviso_terminal ?? null;
  else avisos.push(`aviso_terminal = ${JSON.stringify(c.aviso_terminal).slice(0, 40)} se ignora (rige true)`);
  if (c.almas_avisos_repetidos === null || typeof c.almas_avisos_repetidos === 'boolean') general.almas_avisos_repetidos = c.almas_avisos_repetidos;
  else avisos.push(`almas_avisos_repetidos = ${JSON.stringify(c.almas_avisos_repetidos)} se ignora (rige true)`);
  // FEAT-251 — `almas_avisos_tarea`: `null` es prendida (en el archivo solo queda `false`); `almas_avisos_encargan`: `null`
  // es apagada (en el archivo solo queda `true`).
  if (c.almas_avisos_tarea === null || typeof c.almas_avisos_tarea === 'boolean') general.almas_avisos_tarea = c.almas_avisos_tarea;
  else avisos.push(`almas_avisos_tarea = ${JSON.stringify(c.almas_avisos_tarea).slice(0, 40)} se ignora (rige true)`);
  if (c.almas_avisos_encargan === null || typeof c.almas_avisos_encargan === 'boolean') general.almas_avisos_encargan = c.almas_avisos_encargan;
  else avisos.push(`almas_avisos_encargan = ${JSON.stringify(c.almas_avisos_encargan).slice(0, 40)} se ignora (rige false)`);
  // FEAT-252 D10 — `almas_encargos_cambios`: `null` es apagada (solo queda `true`); `almas_encargos_revision`: `null` es
  // prendida (solo queda `false`).
  if (c.almas_encargos_cambios === null || typeof c.almas_encargos_cambios === 'boolean') general.almas_encargos_cambios = c.almas_encargos_cambios;
  else avisos.push(`almas_encargos_cambios = ${JSON.stringify(c.almas_encargos_cambios).slice(0, 40)} se ignora (rige false)`);
  if (c.almas_encargos_revision === null || typeof c.almas_encargos_revision === 'boolean') general.almas_encargos_revision = c.almas_encargos_revision;
  else avisos.push(`almas_encargos_revision = ${JSON.stringify(c.almas_encargos_revision).slice(0, 40)} se ignora (rige true)`);
  // FEAT-249 — Los encargos: `null` es el valor de fábrica (prendidos, 5 por día, sin respaldo).
  for (const k of ['almas_encargos', 'almas_encargos_entrega']) {
    if (c[k] === null || typeof c[k] === 'boolean') general[k] = c[k];
    else avisos.push(`${k} = ${JSON.stringify(c[k]).slice(0, 40)} se ignora (rige true)`);
  }
  {
    const r = encargosConfig.normalizarCarpetas(c.almas_encargos_carpetas);
    if (r.ok) general.almas_encargos_carpetas = r.carpetas;
    else avisos.push(`almas_encargos_carpetas se ignora: ${r.motivo}`);
  }
  if (c.almas_encargos_por_dia === null || encargosConfig.porDiaValido(c.almas_encargos_por_dia)) general.almas_encargos_por_dia = c.almas_encargos_por_dia;
  else avisos.push(`almas_encargos_por_dia = ${JSON.stringify(c.almas_encargos_por_dia)} se ignora (de 1 a 20)`);
  if (c.almas_encargos_respaldo === null || encargosConfig.RESPALDOS.includes(c.almas_encargos_respaldo)) general.almas_encargos_respaldo = c.almas_encargos_respaldo;
  else avisos.push(`almas_encargos_respaldo = ${JSON.stringify(c.almas_encargos_respaldo)} se ignora (deepseek, opencode-go o ninguno)`);
  // FEAT-247 (D6) — Las casillas de Go: `null` es el valor de fábrica.
  for (const [k, clave] of Object.entries(CASILLAS_GO)) {
    if (c[k] === null || typeof c[k] === 'boolean') general[k] = c[k];
    else avisos.push(`motores.opencode-go.${clave} = ${JSON.stringify(c[k]).slice(0, 40)} se ignora (va true o false)`);
  }
  // FEAT-240 — Con la misma regla que el runtime (`web-config.js`); el tope por defecto se muestra como null.
  const web = webConfig.desdeDatos(datos);
  general.almas_web = web.almasWeb;
  general.almas_web_tope = webConfig.topeValido(c.almas_web_tope) ? c.almas_web_tope : null;
  general.almas_web_apagada_por = web.apagadaPor;
  general.almas_herramientas = web.herramientas;
  general.almas_herramientas_fuera = web.fuera;
  avisos.push(...web.avisos);
  try { general.model = validarModelo(c.model); } catch (e) { avisos.push(`model no valida (${e.message}); se ignora`); }
  if (ESFUERZOS.includes(c.effort) || c.effort === null) general.effort = c.effort;
  else avisos.push(`effort = ${JSON.stringify(c.effort)} no es low, medium ni high`);
  if (c.timeout_minutes === null || timeoutValido(c.timeout_minutes)) general.timeout_minutes = c.timeout_minutes;
  else avisos.push(`timeout_minutes = ${JSON.stringify(c.timeout_minutes)} se ignora: tiene que ser un entero de 1 a ${TIMEOUT_MAX}`);
  if (c.background_toasts !== null) {
    // BE-185 — Al leer se filtran los tipos que ya no existen (el `lotes` de antes de 3.0.0).
    const t = tiposAvisosFondo(c.background_toasts, { filtrar: true });
    if (t) general.background_toasts = t;
    else avisos.push(`background_toasts = ${JSON.stringify(c.background_toasts)} se ignora (rigen todos)`);
  }
  for (const m of MOTORES_CON_FRENO) {
    const f = c.frenos[m];
    general.frenos[m] = Number.isFinite(f) && f >= 0 && f <= 1 ? f : null;
    if (f !== null && general.frenos[m] === null) avisos.push(`motores.${m}.freno_cuota = ${JSON.stringify(f)} se ignora (va de 0 a 1)`);
    if (aliasIgnorado(datos, m)) avisos.push(`motores.${m}.freno_cuota_5h se ignora: ${m} solo acepta freno_cuota`);
  }
  return { general, avisos };
}

function validarModelo(v) {
  if (v === null) return null;
  if (typeof v !== 'string' || !v.trim() || v.trim().length > MAX_MODELO || CONTROLES.test(v)) {
    throw new ErrorAjuste(`El modelo tiene que ser un nombre de hasta ${MAX_MODELO} caracteres, o ninguno (decide agy)`, 'general.model');
  }
  return v.trim();
}

/**
 * Los valores por defecto de agy que trae el pedido (las claves ausentes no se
 * miran). Devuelve los normalizados; lanza `ErrorAjuste`. Lo usa `set_config`.
 */
function validarDefectosAgy(pedido) {
  const salida = {};
  if (pedido.model !== undefined) salida.model = validarModelo(pedido.model);
  if (pedido.effort !== undefined) {
    if (pedido.effort !== null && !ESFUERZOS.includes(pedido.effort)) throw new ErrorAjuste(`El esfuerzo tiene que ser ${ESFUERZOS.join(', ')} o ninguno`, 'general.effort');
    salida.effort = pedido.effort;
  }
  if (pedido.timeout_minutes !== undefined) {
    if (pedido.timeout_minutes !== null && !timeoutValido(pedido.timeout_minutes)) throw new ErrorAjuste(`El timeout tiene que ser un entero de 1 a ${TIMEOUT_MAX} minutos`, 'general.timeout_minutes');
    salida.timeout_minutes = pedido.timeout_minutes;
  }
  return salida;
}

/** `background_toasts` en su forma canónica: `undefined` (todos, se borra la clave), `'none'` o la lista en orden. */
function toastsCanonicos(v) {
  const tipos = Array.isArray(v) && v.length === 0 ? [] : tiposAvisosFondo(v);
  const retirado = !tipos && avisoRetirado(v);
  if (retirado) throw new ErrorAjuste(retirado, 'general.background_toasts');
  if (!tipos) throw new ErrorAjuste(`Avisos de fondo: "all", "none" o una lista de ${TIPOS_AVISOS_FONDO.join(', ')}`, 'general.background_toasts');
  if (tipos.length === TIPOS_AVISOS_FONDO.length) return undefined;
  if (!tipos.length) return 'none';
  return TIPOS_AVISOS_FONDO.filter((t) => tipos.includes(t));
}

/** Aplica el pedido (solo las claves que trae) sobre `datos`. Lanza `ErrorAjuste`. */
function aplicarGeneral(datos, pedido) {
  if (!esObjeto(pedido)) throw new ErrorAjuste('general tiene que ser un objeto', 'general');
  for (const [k, motivo] of Object.entries(CLAVES_RETIRADAS)) {
    if (pedido[k] !== undefined) throw new ErrorAjuste(`${k} ${motivo}`, `general.${k}`);
  }
  for (const k of Object.keys(pedido)) {
    if (!CLAVES.includes(k)) throw new ErrorAjuste(`general.${k} no está permitido`, `general.${k}`);
  }
  const salida = { ...datos };
  const poner = (k, v) => { if (v === null || v === undefined) delete salida[k]; else salida[k] = v; };
  for (const [k, v] of Object.entries(validarDefectosAgy(pedido))) poner(k, v);

  if (pedido.agy_modo !== undefined) {
    if (pedido.agy_modo !== null && !MODOS_AGY.includes(pedido.agy_modo)) throw new ErrorAjuste(`El modo de agy es ${MODOS_AGY.join(' o ')}`, 'general.agy_modo');
    poner('agy_modo', pedido.agy_modo === 'auto' ? null : pedido.agy_modo);
  }
  if (pedido.agy_auto_recoger !== undefined) {
    if (pedido.agy_auto_recoger !== null && typeof pedido.agy_auto_recoger !== 'boolean') throw new ErrorAjuste('agy_auto_recoger tiene que ser booleano o null', 'general.agy_auto_recoger');
    poner('agy_auto_recoger', pedido.agy_auto_recoger ? true : null);
  }
  if (pedido.agy_motores_en_agy !== undefined) {
    if (pedido.agy_motores_en_agy !== null && typeof pedido.agy_motores_en_agy !== 'boolean') throw new ErrorAjuste('agy_motores_en_agy tiene que ser booleano o null', 'general.agy_motores_en_agy');
    poner('agy_motores_en_agy', pedido.agy_motores_en_agy ? true : null);
  }
  if (pedido.almas_traspaso !== undefined) {
    if (pedido.almas_traspaso !== null && typeof pedido.almas_traspaso !== 'boolean') throw new ErrorAjuste('almas_traspaso tiene que ser booleano o null', 'general.almas_traspaso');
    poner('almas_traspaso', pedido.almas_traspaso === false ? false : null);
  }
  if (pedido.almas_en_vivo !== undefined) {
    if (pedido.almas_en_vivo !== null && typeof pedido.almas_en_vivo !== 'boolean') throw new ErrorAjuste('almas_en_vivo tiene que ser booleano o null', 'general.almas_en_vivo');
    poner('almas_en_vivo', pedido.almas_en_vivo === false ? false : null);
  }
  if (pedido.telegram_aviso_keepassxc !== undefined) {
    if (pedido.telegram_aviso_keepassxc !== null && typeof pedido.telegram_aviso_keepassxc !== 'boolean') throw new ErrorAjuste('telegram_aviso_keepassxc tiene que ser booleano o null', 'general.telegram_aviso_keepassxc');
    poner('telegram_aviso_keepassxc', pedido.telegram_aviso_keepassxc === false ? false : null);
  }
  if (pedido.telegram_enriquecido !== undefined) {
    if (pedido.telegram_enriquecido !== null && typeof pedido.telegram_enriquecido !== 'boolean') throw new ErrorAjuste('telegram_enriquecido tiene que ser booleano o null', 'general.telegram_enriquecido');
    poner('telegram_enriquecido', pedido.telegram_enriquecido === false ? false : null);
  }
  if (pedido.almas_avisos_repetidos !== undefined) {
    if (pedido.almas_avisos_repetidos !== null && typeof pedido.almas_avisos_repetidos !== 'boolean') throw new ErrorAjuste('almas_avisos_repetidos tiene que ser booleano o null', 'general.almas_avisos_repetidos');
    poner('almas_avisos_repetidos', pedido.almas_avisos_repetidos === false ? false : null);
  }
  // FEAT-259 — Prendido de fábrica: solo `false` queda escrito.
  if (pedido.historial_motores !== undefined) {
    if (pedido.historial_motores !== null && typeof pedido.historial_motores !== 'boolean') throw new ErrorAjuste('historial_motores tiene que ser booleano o null', 'general.historial_motores');
    poner('historial_motores', pedido.historial_motores === false ? false : null);
  }
  // FEAT-261 — Prendido de fábrica: solo `false` queda escrito.
  if (pedido.aviso_terminal !== undefined) {
    if (pedido.aviso_terminal !== null && typeof pedido.aviso_terminal !== 'boolean') throw new ErrorAjuste('aviso_terminal tiene que ser booleano o null', 'general.aviso_terminal');
    poner('aviso_terminal', pedido.aviso_terminal === false ? false : null);
  }
  // FEAT-251 — Prendida de fábrica la tarea (solo `false` queda escrito) y apagada la de encargar (solo `true`).
  if (pedido.almas_avisos_tarea !== undefined) {
    if (pedido.almas_avisos_tarea !== null && typeof pedido.almas_avisos_tarea !== 'boolean') throw new ErrorAjuste('almas_avisos_tarea tiene que ser booleano o null', 'general.almas_avisos_tarea');
    poner('almas_avisos_tarea', pedido.almas_avisos_tarea === false ? false : null);
  }
  if (pedido.almas_avisos_encargan !== undefined) {
    if (pedido.almas_avisos_encargan !== null && typeof pedido.almas_avisos_encargan !== 'boolean') throw new ErrorAjuste('almas_avisos_encargan tiene que ser booleano o null', 'general.almas_avisos_encargan');
    poner('almas_avisos_encargan', pedido.almas_avisos_encargan === true ? true : null);
  }
  // FEAT-252 D10 — Apagados de fábrica los cambios (solo `true` queda escrito); prendida la revisión (solo `false`).
  if (pedido.almas_encargos_cambios !== undefined) {
    if (pedido.almas_encargos_cambios !== null && typeof pedido.almas_encargos_cambios !== 'boolean') throw new ErrorAjuste('almas_encargos_cambios tiene que ser booleano o null', 'general.almas_encargos_cambios');
    poner('almas_encargos_cambios', pedido.almas_encargos_cambios === true ? true : null);
  }
  if (pedido.almas_encargos_revision !== undefined) {
    if (pedido.almas_encargos_revision !== null && typeof pedido.almas_encargos_revision !== 'boolean') throw new ErrorAjuste('almas_encargos_revision tiene que ser booleano o null', 'general.almas_encargos_revision');
    poner('almas_encargos_revision', pedido.almas_encargos_revision === false ? false : null);
  }
  // FEAT-249 — Los encargos. La forma de las carpetas se valida acá; que cada ruta sea una carpeta de un repo lo mira
  // la API antes de guardar (`verificarCarpetas`, asíncrono).
  for (const k of ['almas_encargos', 'almas_encargos_entrega']) {
    if (pedido[k] === undefined) continue;
    if (pedido[k] !== null && typeof pedido[k] !== 'boolean') throw new ErrorAjuste(`${k} tiene que ser booleano o null`, `general.${k}`);
    poner(k, pedido[k] === false ? false : null);
  }
  if (pedido.almas_encargos_carpetas !== undefined) {
    const r = encargosConfig.normalizarCarpetas(pedido.almas_encargos_carpetas);
    if (!r.ok) throw new ErrorAjuste(`Las carpetas de los encargos: ${r.motivo}`, 'general.almas_encargos_carpetas');
    poner('almas_encargos_carpetas', r.carpetas.length ? r.carpetas : null);
  }
  if (pedido.almas_encargos_por_dia !== undefined) {
    if (pedido.almas_encargos_por_dia !== null && !encargosConfig.porDiaValido(pedido.almas_encargos_por_dia)) throw new ErrorAjuste('Los encargos por día son un entero de 1 a 20', 'general.almas_encargos_por_dia');
    poner('almas_encargos_por_dia', pedido.almas_encargos_por_dia === 5 ? null : pedido.almas_encargos_por_dia);
  }
  if (pedido.almas_encargos_respaldo !== undefined) {
    if (pedido.almas_encargos_respaldo !== null && !encargosConfig.RESPALDOS.includes(pedido.almas_encargos_respaldo)) throw new ErrorAjuste('El respaldo de los encargos es deepseek, opencode-go o ninguno', 'general.almas_encargos_respaldo');
    poner('almas_encargos_respaldo', pedido.almas_encargos_respaldo);
  }
  // FEAT-240 D1 — La web de las almas. `almas_web_apagada_por` es del runtime: un guardado que la trae se ignora (los
  // borradores reenvían la sección), y el que pasa a "agy" desde otro valor la borra.
  if (pedido.almas_web !== undefined) {
    const v = webConfig.normalizarAlmasWeb(pedido.almas_web);
    if (v === undefined) throw new ErrorAjuste(`La web de las almas es ${webConfig.VALORES.join(' o ')}, o ninguno (DeepSeek)`, 'general.almas_web');
    if (v === 'agy' && datos.almas_web !== 'agy') delete salida.almas_web_apagada_por;
    poner('almas_web', v);
  }
  if (pedido.almas_web_tope !== undefined) {
    if (pedido.almas_web_tope !== null && !webConfig.topeValido(pedido.almas_web_tope)) throw new ErrorAjuste(`Las búsquedas por día son un entero de ${webConfig.TOPE_MIN} a ${webConfig.TOPE_MAX}`, 'general.almas_web_tope');
    poner('almas_web_tope', pedido.almas_web_tope === webConfig.TOPE_DEFECTO ? null : pedido.almas_web_tope);
  }
  // FEAT-242 D1 — Las herramientas de las almas.
  if (pedido.almas_herramientas !== undefined) {
    const v = webConfig.normalizarHerramientas(pedido.almas_herramientas);
    if (v === undefined) throw new ErrorAjuste(`Las herramientas de las almas son ${webConfig.MODO_NATIVAS}, o ninguno (en texto)`, 'general.almas_herramientas');
    poner('almas_herramientas', v);
  }
  if (pedido.almas_herramientas_fuera !== undefined) {
    const v = webConfig.normalizarFuera(pedido.almas_herramientas_fuera);
    if (v === undefined) throw new ErrorAjuste(`Las herramientas apagadas son una lista de ${webConfig.APAGABLES.join(', ')}`, 'general.almas_herramientas_fuera');
    poner('almas_herramientas_fuera', v.length ? v : null);
  }
  if (pedido.background_toasts !== undefined) poner('background_toasts', pedido.background_toasts === null ? undefined : toastsCanonicos(pedido.background_toasts));
  // FEAT-247 (D6) — Las casillas de Go, en `motores.opencode-go`: en el archivo queda solo lo que no es de fábrica.
  const go = {};
  if (pedido.go_catalogo_completo !== undefined) {
    if (pedido.go_catalogo_completo !== null && typeof pedido.go_catalogo_completo !== 'boolean') throw new ErrorAjuste('go_catalogo_completo tiene que ser booleano o null', 'general.go_catalogo_completo');
    go.catalogo_completo = pedido.go_catalogo_completo === false ? false : null;
  }
  if (pedido.go_modelos_que_entrenan !== undefined) {
    if (pedido.go_modelos_que_entrenan !== null && typeof pedido.go_modelos_que_entrenan !== 'boolean') throw new ErrorAjuste('go_modelos_que_entrenan tiene que ser booleano o null', 'general.go_modelos_que_entrenan');
    go.modelos_que_entrenan = pedido.go_modelos_que_entrenan === true ? true : null;
  }
  if (pedido.go_modelos_traducidos !== undefined) {
    if (pedido.go_modelos_traducidos !== null && typeof pedido.go_modelos_traducidos !== 'boolean') throw new ErrorAjuste('go_modelos_traducidos tiene que ser booleano o null', 'general.go_modelos_traducidos');
    go.modelos_traducidos = pedido.go_modelos_traducidos === false ? false : null;
  }
  if (Object.keys(go).length) {
    try {
      salida.motores = configMotores.fusionarMotores(salida.motores, { 'opencode-go': go });
    } catch (e) {
      throw new ErrorAjuste(e.message, 'general.go_catalogo_completo');
    }
  }
  if (pedido.frenos !== undefined) {
    if (!esObjeto(pedido.frenos)) throw new ErrorAjuste(`frenos tiene que ser un objeto { ${MOTORES_CON_FRENO.join(', ')} }`, 'general.frenos');
    const cambios = {};
    for (const [m, f] of Object.entries(pedido.frenos)) {
      if (!MOTORES_CON_FRENO.includes(m)) throw new ErrorAjuste(`general.frenos.${m} no está permitido`, `general.frenos.${m}`);
      if (f !== null && !(Number.isFinite(f) && f >= 0 && f <= 1)) throw new ErrorAjuste('El freno va de 0 a 1 (0 % a 100 %), o ninguno', `general.frenos.${m}`);
      // Quitar un freno que no está es un no-op: no crea `motores.<m>` vacío.
      if (f === null && frenoDe(salida, m) === undefined) continue;
      // FEAT-203 S0 — La clave nueva, que aceptan los tres; `fusionarMotores` borra el alias al escribirla.
      cambios[m] = { freno_cuota: f };
    }
    if (Object.keys(cambios).length) {
      try {
        salida.motores = configMotores.fusionarMotores(salida.motores, cambios);
      } catch (e) {
        throw new ErrorAjuste(e.message, 'general.frenos');
      }
    }
  }
  return salida;
}

module.exports = {
  ErrorAjuste, ESFUERZOS, MODOS_AGY, MOTORES_CON_FRENO, crudoGeneral, leerGeneral, validarDefectosAgy, aplicarGeneral
};
