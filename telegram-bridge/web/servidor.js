/**
 * El servidor HTTP del daemon: `/api/v2`, la API que usa Lagrange Desktop.
 *
 * Solo transporte y seguridad: cada ruta llega armada desde `bot.js`
 * (`v2/lecturas.js`, `v2/mutaciones.js`). No importa `bot.js`, así los tests lo
 * levantan con rutas falsas y no hay import circular.
 *
 * Seguridad: escucha en loopback, exige un `Host` de loopback (anti DNS
 * rebinding), no responde preflight y no manda CORS. La credencial (Bearer) y
 * el rechazo de todo lo que venga de un navegador están en `v2/rutas.js`.
 *
 * BE-192 — Hasta 3.15 este servidor también daba la consola web (FEAT-052) y la
 * del teléfono (FEAT-170). Se retiraron en 4.0.0: lo que no es `/api/v2` da 404.
 */

import http from 'node:http';
import { createRequire } from 'node:module';
import { redactSecrets } from '../policy.js';
import { RE_FUERA_DE_V2, crearAtenderV2 } from './v2/rutas.js';

const require = createRequire(import.meta.url);
const { tokenCoincide, hostEsLoopback } = require('../../mcp-server/lib/seguridad-http.js');

export const PUERTO_WEB_POR_DEFECTO = 4518;
// BE-052 — Con WSL mirrored, Windows y WSL comparten el loopback: cada lado
// tiene su puerto, así un daemon no le toma el lugar al otro.
export const PUERTO_WEB_WSL = 4519;
// Un cliente corta un SSE mudo; el comentario lo mantiene vivo.
const LATIDO_MS = 25_000;

/** BE-052 — Puerto por defecto según dónde corre el daemon. */
export function puertoWebPorDefecto({ wsl = false } = {}) {
  return wsl ? PUERTO_WEB_WSL : PUERTO_WEB_POR_DEFECTO;
}

function cabecerasBase(extra = {}) {
  return {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    ...extra
  };
}

/**
 * @param {object} v2  `{ token, capacidades, almacen?, rutas?, secretos? }` (ver `crearAtenderV2`)
 */
export function crearServidorV2({ v2, latidoMs = LATIDO_MS } = {}) {
  if (!v2) throw new Error('crearServidorV2 necesita la rama v2.');
  const atenderV2 = crearAtenderV2({
    token: v2.token, tokenCoincide, capacidades: v2.capacidades, almacen: v2.almacen || null, latidoMs,
    rutasExtra: v2.rutas || [], secretos: v2.secretos || null
  });
  const flujos = new Set();

  // Los flujos SSE se cortan al cerrar el servidor.
  const registrarFlujo = (res, cerrarFlujo) => {
    const flujo = { res, cerrar: () => { cerrarFlujo(); flujos.delete(flujo); } };
    flujos.add(flujo);
    res.on('close', () => flujos.delete(flujo));
  };

  async function atender(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (codigo, datos) => {
      res.writeHead(codigo, cabecerasBase({ 'content-type': 'application/json; charset=utf-8' }));
      res.end(JSON.stringify(datos));
    };
    if (!hostEsLoopback(req)) return json(403, { ok: false, error: 'Solo se atiende por loopback.' });
    // Sin preflight no hay forma de mandar cabeceras propias ni JSON cruzando orígenes.
    if (req.method === 'OPTIONS') return json(405, { ok: false, error: 'Método no permitido.' });
    if (!RE_FUERA_DE_V2.test(url.pathname)) return json(404, { ok: false, error: 'No existe.' });
    return atenderV2(req, url, { json, res, registrarFlujo, cabeceras: cabecerasBase });
  }

  const servidor = http.createServer((req, res) => {
    atender(req, res).catch((err) => {
      console.error(`[web] ${req.method} ${req.url?.split('?')[0]}: ${redactSecrets(err?.stack || String(err))}`);
      if (res.headersSent) return res.end();
      res.writeHead(500, cabecerasBase({ 'content-type': 'application/json; charset=utf-8', connection: 'close' }));
      res.end(JSON.stringify({ ok: false, error: 'Error interno (ver daemon.log).' }));
    });
  });

  // Un SSE abierto impide que `close()` termine: se cortan a mano.
  const cerrarOriginal = servidor.close.bind(servidor);
  servidor.close = (cb) => {
    for (const flujo of [...flujos]) {
      flujo.cerrar();
      flujo.res.end();
    }
    return cerrarOriginal(cb);
  };
  return servidor;
}
