/**
 * BE-186 — Preload de tests (`NODE_OPTIONS=--require`): hace que `os.userInfo().homedir` devuelva
 * `LAGRANGE_TEST_HOME_REAL_FALSO`. Así un MCP hijo cree que ese temporal es el home real del usuario, y el test puede
 * probar la guarda de `mcp-server/lib/ruta-config-global.js` sin tocar el home de verdad. Solo lo carga
 * `test/be-186-config-real.test.js`; el código de producción no lee esta variable.
 */
const os = require('node:os');

const falso = process.env.LAGRANGE_TEST_HOME_REAL_FALSO;
if (falso) {
  const original = os.userInfo;
  os.userInfo = (...args) => ({ ...original(...args), homedir: falso });
}
