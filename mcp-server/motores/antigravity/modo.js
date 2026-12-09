/**
 * FEAT-191 — Modo manual de agy: Lagrange nunca lanza agy para que el modelo trabaje.
 *
 * Para quien ya recibió un strike de Google (403 ToS, 2026-11-12): la reincidencia es suspensión permanente.
 * BE-185 (2026-12-01) — El motivo se precisó con los ToS nuevos: no es que todo lanzamiento esté prohibido, sino
 * protegerse de los falsos positivos del detector de uso automatizado y de la reincidencia después de un strike. Lo
 * que sí chocaba con la cláusula 6(a) (el contenedor que reinyectaba el token OAuth de agy) se retiró en 3.0.0. En
 * modo manual, agy lo maneja solo el usuario en su terminal (FEAT-192).
 *
 * Fuentes, fail-closed: `agy_modo` de la config GLOBAL (`~/.claude/antigravity.json`;
 * la del proyecto no cuenta: un repo clonado no le devuelve el modo automático a
 * nadie) y la variable `LAGRANGE_AGY_MODO`. Si cualquiera dice `manual`, es manual.
 *
 * Sin dependencias: lo carga `opcionesDeAgy` en cada lanzamiento. Lee el archivo cada vez
 * (es chico): un caché por mtime fallaba abierto si el cambio a manual no movía el mtime.
 * `LAGRANGE_AGY_MODO_CONFIG` cambia la ruta del archivo (solo tests: el `HOME` de la suite
 * es el real).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rutaGlobal = require('../../lib/ruta-config-global.js');

const MODOS = Object.freeze(['auto', 'manual']);
const CODIGO = 'AGY_MODO_MANUAL';
const MENSAJE = 'agy está en modo manual (agy_modo: "manual", FEAT-191): Lagrange no lanza agy. '
  + 'Corrélo vos en tu terminal, o usá otro motor (engine "opencode-go" o "deepseek" en audit/review/plan, '
  + 'o fallback_agy). Para volver: set_config agy_modo "auto" (y quitá LAGRANGE_AGY_MODO=manual si está en el entorno).';

class ErrorModoManual extends Error {
  constructor(que = null) {
    super(que ? `${que}: ${MENSAJE}` : MENSAJE);
    this.name = 'ErrorModoManual';
    this.code = CODIGO;
  }
}

function rutaConfig(env = process.env) {
  if (env.LAGRANGE_AGY_MODO_CONFIG) return env.LAGRANGE_AGY_MODO_CONFIG;
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return rutaGlobal.rutaConfigGlobal(home, { env });
}

/** `agy_modo` normalizado (`'auto'`, `'manual'`), o `null` si no es ninguno de los dos. Lo usa también Ajustes. */
function normalizarModo(v) {
  const m = typeof v === 'string' ? v.trim().toLowerCase() : null;
  return MODOS.includes(m) ? m : null;
}

/** `agy_modo` de la config global, normalizado, o `null`. Un archivo ilegible no decide nada. */
function modoDeConfig(env = process.env) {
  try {
    return normalizarModo(JSON.parse(fs.readFileSync(rutaConfig(env), 'utf8')).agy_modo);
  } catch {
    return null;
  }
}

/** `'manual'` si alguna fuente lo pide; si no, `'auto'`. */
function modoAgy(env = process.env) {
  const deEnv = String(env.LAGRANGE_AGY_MODO || '').trim().toLowerCase();
  if (deEnv === 'manual' || modoDeConfig(env) === 'manual') return 'manual';
  return 'auto';
}

const enModoManual = (env = process.env) => modoAgy(env) === 'manual';

/** Lanza `ErrorModoManual` en modo manual. `que` nombra lo que se iba a hacer. */
function exigirAgyAutomatico(que = null, env = process.env) {
  if (enModoManual(env)) throw new ErrorModoManual(que);
}

const esErrorModoManual = (err) => Boolean(err && err.code === CODIGO);

/**
 * FEAT-240 D2 — La única excepción al modo manual: la búsqueda web de las almas (`almas/web-agy.js`). Pasa solo si la
 * config GLOBAL se lee bien y dice `almas_web: "agy"`, **y** `LAGRANGE_AGY_MODO` no dice `manual` (el freno total
 * documentado, R2 F3). Solo saltea el `agy_modo: "manual"` de la config. Se lee en cada lanzamiento, sin caché; un
 * archivo ilegible no habilita nada.
 */
function webAlmasPermitida(env = process.env) {
  // El freno total vale si lo dice el entorno del proceso o el que llega con el pedido (impl R1 F11): un `env` inyectado
  // no puede saltearlo.
  const manualEn = (e) => String((e && e.LAGRANGE_AGY_MODO) || '').trim().toLowerCase() === 'manual';
  if (manualEn(env) || manualEn(process.env)) return false;
  try {
    const datos = JSON.parse(fs.readFileSync(rutaConfig(env), 'utf8'));
    return require('../../almas/web-config.js').normalizarAlmasWeb(datos && datos.almas_web) === 'agy';
  } catch {
    return false;
  }
}

function exigirWebAlmas(env = process.env) {
  if (!webAlmasPermitida(env)) throw new ErrorModoManual('la búsqueda web de las almas (almas_web no es "agy" en la config global, o LAGRANGE_AGY_MODO=manual)');
}

module.exports = { MODOS, MENSAJE, CODIGO, ErrorModoManual, modoAgy, enModoManual, exigirAgyAutomatico, esErrorModoManual, rutaConfig, normalizarModo, webAlmasPermitida, exigirWebAlmas };
