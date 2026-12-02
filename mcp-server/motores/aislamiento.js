'use strict';

/**
 * FEAT-202 S3 (D2) — El aislamiento es un paso del núcleo, antes de `armar`: `prepararAislamiento(motor, pedido, …)`.
 *
 *   antigravity  BE-185 — en el host, siempre: el contenedor de solo lectura se retiró en 3.0.0 (reinyectaba el token
 *                OAuth de agy). Un `isolation` que no sea "host" se rechaza con un motivo claro, para que nadie crea
 *                que corrió confinado.
 *   motores sin `contenedor` (los de API)
 *                la instantánea del árbol de trabajo, siempre, con `deny_paths`. Un `isolation` pedido se rechaza
 *                antes de armar: no hay contenedor ni host a elegir.
 *
 * Devuelve `{ ok: true, modo, denyPaths, aviso }` o `{ ok: false, codigo: 'aislamiento', motivo }`. `modo` es
 * `host`, `instantanea` o, FEAT-202 S5 (D7), `vivo`: el perfil `edicion` de un motor de API escribe en el árbol vivo,
 * con el confinamiento de `edicion-api.js`.
 */

const AVISO_HOST_AGY = 'agy corre en el host';

async function prepararAislamiento(motor, pedido = {}) {
  const caps = (motor && motor.capacidades) || {};
  const denyPaths = Array.isArray(pedido.denyPaths) ? pedido.denyPaths : [];
  // BE-185 (ronda 2, F1) — agy va antes de `!caps.contenedor`: con `contenedor: false` caería en la rama de la
  // instantánea, que no es la suya.
  if (motor && motor.id === 'antigravity') {
    if (pedido.isolation !== undefined && pedido.isolation !== null && pedido.isolation !== 'host') {
      return {
        ok: false, codigo: 'aislamiento',
        motivo: `el contenedor se retiró en 3.0.0 (agy corre en el host): sacá isolation "${pedido.isolation}"`
      };
    }
    return { ok: true, modo: 'host', denyPaths, aviso: AVISO_HOST_AGY };
  }
  if (!caps.contenedor) {
    if (pedido.isolation) {
      return {
        ok: false, codigo: 'aislamiento',
        motivo: `el motor ${motor.id} no corre en contenedor ni en el host (son tools de Node sobre una instantánea), y el rol ${pedido.rol} pidió isolation "${pedido.isolation}": sacá isolation`
      };
    }
    return { ok: true, modo: pedido.perfil === 'edicion' ? 'vivo' : 'instantanea', denyPaths, aviso: null };
  }
  // Ningún motor declara `contenedor: true` desde 3.0.0.
  return { ok: false, codigo: 'aislamiento', motivo: `el motor ${motor.id} declara un contenedor, y el contenedor se retiró en 3.0.0` };
}

module.exports = { prepararAislamiento, AVISO_HOST_AGY };
