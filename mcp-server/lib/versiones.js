'use strict';

/**
 * Comparar versiones `x.y.z` (la propia, la del daemon, la de agy). CommonJS:
 * lo usan el MCP, los hooks y la barra de estado.
 */

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** <0, 0 o >0; `null` si alguna no es x.y.z. */
function compararVersiones(a, b) {
  const x = VERSION.exec(String(a || ''));
  const y = VERSION.exec(String(b || ''));
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d;
  }
  return 0;
}

module.exports = { compararVersiones };
