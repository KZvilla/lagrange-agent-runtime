'use strict';

/**
 * BE-186 — La ruta de la configuración global (`<home>/.claude/antigravity.json`) y la guarda de los tests.
 *
 * Módulo hoja a propósito: solo `node:os` y `node:path`, para que lo carguen los scripts livianos (statusline, hooks,
 * `modo.js`) sin arrastrar el resto de `mcp-server/`. `telegram-bridge/policy.js` (ESM puro) lleva una copia de
 * `rutaConfigGlobal`; `test/be-186-config-real.test.js` verifica que las dos no se separen.
 *
 * La guarda: con `LAGRANGE_TESTS_HOME_CONFIG` (un directorio temporal de la corrida, lo fijan los arneses de tests) y
 * un home que es el home real del usuario, la ruta pasa a `<ese directorio>/.claude/antigravity.json`. Un test que
 * movió `HOME`/`USERPROFILE` a un temporal sigue leyendo el suyo. Sin la variable, nada cambia.
 */

const os = require('node:os');
const path = require('node:path');

const VARIABLE = 'LAGRANGE_TESTS_HOME_CONFIG';

/** El home real del usuario, aunque `HOME`/`USERPROFILE` apunten a otro lado. */
function homeReal() {
  try {
    return os.userInfo().homedir || os.homedir();
  } catch {
    return os.homedir();
  }
}

/** ¿`a` y `b` son el mismo directorio? `path.resolve` en los dos (barras, barra final) y, en win32, sin mayúsculas. */
function mismoDirectorio(a, b, plataforma = process.platform) {
  if (!a || !b) return false;
  const p = plataforma === 'win32' ? path.win32 : path.posix;
  const n = (x) => (plataforma === 'win32' ? p.resolve(x).toLowerCase() : p.resolve(x));
  return n(String(a)) === n(String(b));
}

/**
 * La ruta del archivo global para `home`. `home` vacío da la ruta relativa de siempre (`loadConfig` sin `HOME` ni
 * `USERPROFILE`). `real` y `plataforma` se inyectan solo en los tests.
 */
function rutaConfigGlobal(home, { env = process.env, real = homeReal, plataforma = process.platform } = {}) {
  const desvio = String((env && env[VARIABLE]) || '').trim();
  const base = desvio && home && mismoDirectorio(home, typeof real === 'function' ? real() : real, plataforma) ? desvio : home;
  return path.join(base || '', '.claude', 'antigravity.json');
}

module.exports = { VARIABLE, homeReal, mismoDirectorio, rutaConfigGlobal };
