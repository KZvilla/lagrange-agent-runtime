/**
 * FEAT-276 — El bot de Telegram de un alma por la API v2 (la lógica está en `telegram-bridge/bots-almas.js`).
 *
 *   GET    /api/v2/sujetos/<alma>/bot                        el estado, sin el token
 *   POST   /api/v2/sujetos/<alma>/bot {token} o {entrada}    ponerlo o cambiarlo: 202, y sigue por `bot.cambio`
 *   DELETE /api/v2/sujetos/<alma>/bot                        quitarlo
 *   POST   /api/v2/secretos:desbloquear                      FEAT-277: que KeePassXC muestre su ventana, a pedido del usuario
 *
 * El avance va por el SSE, tema `sujeto:<alma>`, evento `bot.cambio`.
 */
const PATRON = /^\/api\/v2\/sujetos\/([^/]+)\/bot\/?$/;

export function rutasBotsV2({ gestor }) {
  return [
    { metodo: 'GET', patron: PATRON, fn: ({ p }) => {
      const g = gestor();
      return g.existe(p[0]) ? { ok: true, bot: g.estado(p[0]) } : { codigo: 404, ok: false, error: 'Esa alma no existe.' };
    } },
    // `hecho` es la promesa del cambio: no va en la respuesta.
    { metodo: 'POST', patron: PATRON, fn: ({ p, cuerpo }) => { const { hecho, ...r } = gestor().poner(p[0], cuerpo); return r; } },
    { metodo: 'DELETE', patron: PATRON, fn: ({ p }) => gestor().quitar(p[0]) },
    { metodo: 'POST', patron: /^\/api\/v2\/secretos:desbloquear$/, fn: () => gestor().desbloquear() }
  ];
}
