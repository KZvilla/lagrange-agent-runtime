/**
 * SEC-011 — Defensas de un servidor HTTP que solo atiende por loopback.
 *
 * Las usan la consola web del bridge (FEAT-052) y la API v2. Escuchar en 127.0.0.1 no alcanza: cualquier pestaña del
 * navegador puede pedirle cosas a loopback, y un dominio del atacante puede
 * resolver a 127.0.0.1 (DNS rebinding).
 */

const crypto = require('node:crypto');

const HOSTS_LOOPBACK = Object.freeze(['127.0.0.1', 'localhost', '::1']);

/**
 * Comparación en tiempo constante. Un `===` sobre el token filtra, por cuánto
 * tarda en fallar, cuántos caracteres acertó quien prueba.
 */
function tokenCoincide(esperado, recibido) {
  if (typeof esperado !== 'string' || typeof recibido !== 'string' || recibido.length !== esperado.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(recibido), Buffer.from(esperado));
  } catch {
    return false;
  }
}

/**
 * Anti DNS rebinding: el navegador trataría la página del atacante como
 * mismo-origen nuestro. Lo que delata el intento es el `Host`.
 */
function hostEsLoopback(req) {
  const host = String(req.headers.host || '');
  const soloHost = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return HOSTS_LOOPBACK.includes(soloHost);
}

/**
 * Para las mutaciones. `Sec-Fetch-Site` lo pone el navegador y no se puede
 * falsear desde JavaScript; `Origin` cubre a los clientes que no lo mandan.
 * Un cliente sin navegador (curl, un test) no manda ninguno de los dos: eso
 * se acepta, porque ahí el token es toda la autenticación que hay y no existe
 * el problema de la petición cruzada involuntaria.
 *
 * BE-052 — `Origin` tiene que ser el mismo origen que el `Host` (estos
 * servidores son `http` y nada más), no solo un nombre de loopback: con dos
 * consolas en la misma PC (Windows y WSL mirrored), la página de otro puerto
 * de loopback es otro sitio. `URL.origin` normaliza el puerto por defecto.
 *
 * FEAT-170 — `origenes`: orígenes exactos que se aceptan sin compararlos con
 * el `Host` (la consola del teléfono llega por `https://<pc>.ts.net` detrás de
 * Tailscale Serve). Por defecto ninguno: todo sigue igual.
 */
function origenAceptable(req, { origenes = [] } = {}) {
  const sitio = req.headers['sec-fetch-site'];
  if (sitio && sitio !== 'same-origin' && sitio !== 'none') return false;

  const origen = req.headers.origin;
  if (!origen) return true;
  try {
    const deOrigen = new URL(origen);
    if (origenes.length && origenes.some((o) => { try { return new URL(o).origin === deOrigen.origin; } catch { return false; } })) return true;
    if (!HOSTS_LOOPBACK.includes(deOrigen.hostname.replace(/^\[|\]$/g, ''))) return false;
    return deOrigen.origin === new URL(`http://${String(req.headers.host || '')}`).origin;
  } catch {
    return false;
  }
}

/** ¿Es una IP de loopback? Todo 127.0.0.0/8 (también mapeada en IPv6, `::ffff:127.0.0.1`), o ::1. */
function esLoopback(ip) {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(String(ip));
  if (m && m.slice(1).every((x) => Number(x) <= 255)) return Number(m[1]) === 127;
  return String(ip).toLowerCase() === '::1';
}

module.exports = { HOSTS_LOOPBACK, tokenCoincide, hostEsLoopback, origenAceptable, esLoopback };
