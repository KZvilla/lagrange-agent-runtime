/**
 * SEC-011 — Defensas de un servidor HTTP que solo atiende por loopback.
 *
 * Las usan la API v2 del bridge y el enlace local. Escuchar en 127.0.0.1 no alcanza: cualquier pestaña del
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

module.exports = { HOSTS_LOOPBACK, tokenCoincide, hostEsLoopback };
