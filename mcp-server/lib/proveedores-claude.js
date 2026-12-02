/**
 * FEAT-137 — Lo que la tarjeta de Claude Code en Proveedores lee del equipo: la versión del binario que usa Lagrange.
 * Solo lectura; un error da `''` (la tarjeta muestra «no se pudo consultar»).
 *
 * BE-185 — Sin la versión que fijaba la imagen de lotes ni las sondas de lotes: se retiraron en 3.0.0.
 */

/**
 * Las dependencias de `crearProveedores` para Claude Code.
 * @param {object} o
 * @param {Function} o.cargarConfig  () => config de Lagrange (para `motores.claude.bin`), o null
 */
function depsDeClaude({ cargarConfig = () => null } = {}) {
  const { resolverBinario, versionClaude } = require('../motores/claude-ejecutar.js');
  return {
    versionClaude: () => {
      let config = null;
      try { config = cargarConfig(); } catch {}
      const b = resolverBinario(config);
      return b.ok ? (versionClaude(b.bin) || '') : '';
    }
  };
}

module.exports = { depsDeClaude };
