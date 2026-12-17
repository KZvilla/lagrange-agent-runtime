/**
 * FEAT-266 S3 — Las descargas del inventario por la API v2 (el motor está en `mcp-server/inventario/descargas.js`).
 *
 *   GET    /api/v2/instalacion/descargas        la cola y la activa
 *   POST   /api/v2/instalacion/descargas {id}   bajar un elemento que falta (409 si ya está en la cola o bajando)
 *   DELETE /api/v2/instalacion/descargas/<id>   cancelar (y borrar el parcial)
 *
 * El progreso va por el SSE, tema `instalacion`, evento `instalacion.descarga`. GET /api/v2/instalacion (el
 * inventario) vive en `lecturas.js`.
 */
export function rutasInstalacionV2({ descargas = null } = {}) {
  if (!descargas) return [];
  return [
    { metodo: 'GET', patron: /^\/api\/v2\/instalacion\/descargas\/?$/, fn: () => ({ ok: true, descargas: descargas.lista() }) },
    { metodo: 'POST', patron: /^\/api\/v2\/instalacion\/descargas\/?$/, fn: ({ cuerpo }) => descargas.pedir(cuerpo && cuerpo.id) },
    { metodo: 'DELETE', patron: /^\/api\/v2\/instalacion\/descargas\/(.+)$/, fn: ({ p }) => descargas.cancelar(p[0]) }
  ];
}
