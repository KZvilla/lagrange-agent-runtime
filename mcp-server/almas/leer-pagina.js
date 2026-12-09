'use strict';

/**
 * FEAT-240 D5 — `leer-link:` (y la página que pide el mediador) leído en local, sin ningún proveedor, cuando la web de
 * las almas va por agy. Devuelve lo mismo que `web.leerLink`: `{ ok, titulo, texto, dominio }` o `{ ok: false, motivo }`.
 *
 * La página la pide la máquina del usuario, así que el resguardo es la dirección (SSRF): solo `http(s)` sin usuario ni
 * contraseña, y solo direcciones públicas. Se resuelve el nombre, se valida cada IP y la conexión usa la IP ya validada
 * (`lookup` fijo), así un rebinding de DNS no la cambia. Hasta 3 redirecciones, cada una validada de nuevo (las URL de la
 * búsqueda por agy son redirecciones de Google: la primera ya es un salto). Topes: 20 s, 2 MB, solo HTML o texto.
 * `validarLink` (en `web.js`) ya limita las URL a las que escribió el usuario o trajo una búsqueda del hilo.
 */

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');

const USER_AGENT = 'lagrange-almas';
const TIMEOUT_MS = 20000;
const MAX_CUERPO = 2 * 1024 * 1024;
const MAX_SALTOS = 3;
const TOPE_CONTENIDO = 30000;
const TIPOS = ['text/html', 'text/plain', 'application/xhtml+xml'];
const MOTIVO_PRIVADA = 'solo leo páginas públicas de internet';

const BLOQUEADAS = new net.BlockList();
for (const [red, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) BLOQUEADAS.addSubnet(red, bits, 'ipv4');
for (const [red, bits] of [
  ['::', 128], ['::1', 128], ['::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
]) BLOQUEADAS.addSubnet(red, bits, 'ipv6');

/** La IPv4 que lleva adentro una IPv6 mapeada (`::ffff:a.b.c.d`), NAT64 (`64:ff9b::/96`) o 6to4 (`2002::/16`), o null. */
function v4Adentro(ip) {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return m[1];
  const partes = expandirV6(ip);
  if (!partes) return null;
  const v4De = (a, b) => [a >> 8, a & 255, b >> 8, b & 255].join('.');
  if (partes.slice(0, 5).every((p) => p === 0) && partes[5] === 0xffff) return v4De(partes[6], partes[7]);
  if (partes[0] === 0x64 && partes[1] === 0xff9b && partes.slice(2, 6).every((p) => p === 0)) return v4De(partes[6], partes[7]);
  if (partes[0] === 0x2002) return v4De(partes[1], partes[2]);
  return null;
}

function expandirV6(ip) {
  if (!net.isIPv6(ip)) return null;
  let texto = ip;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(texto);
  if (v4) {
    const o = v4[1].split('.').map(Number);
    texto = texto.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [izq, der] = texto.split('::');
  const a = izq ? izq.split(':') : [];
  const b = der !== undefined ? (der ? der.split(':') : []) : [];
  const relleno = der !== undefined ? Array(8 - a.length - b.length).fill('0') : [];
  const todas = [...a, ...relleno, ...b].map((p) => parseInt(p || '0', 16));
  return todas.length === 8 ? todas : null;
}

/** ¿Es una dirección pública de internet? */
function esPublica(ip) {
  const limpia = String(ip || '').replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(limpia)) return !BLOQUEADAS.check(limpia, 'ipv4');
  if (!net.isIPv6(limpia)) return false;
  const v4 = v4Adentro(limpia);
  if (v4) return !BLOQUEADAS.check(v4, 'ipv4');
  return !BLOQUEADAS.check(limpia, 'ipv6');
}

const dominio = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** La URL que se puede pedir, o `{ motivo }`. */
function validarUrl(texto) {
  let u;
  try { u = new URL(String(texto || '')); } catch { return { motivo: 'el link no es una dirección válida' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { motivo: 'solo leo páginas http o https' };
  if (u.username || u.password) return { motivo: 'el link trae usuario o contraseña' };
  return { url: u };
}

/** Resuelve el nombre y se queda con una IP pública. `{ ip, familia }` o `{ motivo }`. */
async function direccionPublica(host, resolver) {
  const limpio = host.replace(/^\[|\]$/g, '');
  if (net.isIP(limpio)) return esPublica(limpio) ? { ip: limpio, familia: net.isIP(limpio) } : { motivo: MOTIVO_PRIVADA };
  if (/^localhost$/i.test(limpio) || /\.localhost$/i.test(limpio)) return { motivo: MOTIVO_PRIVADA };
  let lista;
  try { lista = await resolver(limpio, { all: true, verbatim: true }); } catch { return { motivo: 'no encontré esa página' }; }
  const direcciones = (Array.isArray(lista) ? lista : [lista]).filter(Boolean);
  if (!direcciones.length) return { motivo: 'no encontré esa página' };
  // Si el nombre resuelve a alguna privada, no se usa: no se elige "la pública" de un nombre que apunta adentro.
  if (direcciones.some((d) => !esPublica(d.address))) return { motivo: MOTIVO_PRIVADA };
  // impl R2 F2 — Con lookup fijo no hay fallback de familia: se prefiere una IPv4 (todas ya validadas).
  const elegida = direcciones.find((d) => d.family === 4 || net.isIPv4(d.address)) || direcciones[0];
  return { ip: elegida.address, familia: elegida.family || net.isIP(elegida.address) };
}

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—',
  hellip: '…', copy: '©', reg: '®', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', uuml: 'ü', iquest: '¿', iexcl: '¡',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', deg: '°', euro: '€' };

function decodificar(texto) {
  return texto.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (todo, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; }
    }
    return Object.prototype.hasOwnProperty.call(ENTIDADES, e) ? ENTIDADES[e] : todo;
  });
}

/** HTML a texto, sin dependencias: sin código, navegación ni formularios; con el título; entidades decodificadas. */
function htmlATexto(html) {
  let s = String(html || '');
  const titulo = decodificar(((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1] || '').replace(/\s+/g, ' ').trim());
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|form|head)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodificar(s);
  s = s.split('\n').map((l) => l.replace(/[ \t\f\v ]+/g, ' ').trim()).filter(Boolean).join('\n');
  return { titulo: titulo.slice(0, 200), texto: s.slice(0, TOPE_CONTENIDO) };
}

/** Un pedido GET a la IP ya validada. `{ estado, ubicacion, tipo, cuerpo }`, o lanza. */
function pedirUna(u, direccion, { signal, solicitar }) {
  return new Promise((resolve, reject) => {
    const modulo = u.protocol === 'https:' ? https : http;
    const lookup = (_host, opciones, cb) => {
      if (opciones && opciones.all) cb(null, [{ address: direccion.ip, family: direccion.familia }]);
      else cb(null, direccion.ip, direccion.familia);
    };
    const req = (solicitar || modulo.request)(u, {
      method: 'GET',
      lookup,
      signal,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'accept-encoding': 'gzip, deflate, br' }
    }, (res) => {
      const estado = res.statusCode || 0;
      const tipo = String(res.headers['content-type'] || '').toLowerCase();
      if (estado >= 300 && estado < 400) {
        res.resume();
        resolve({ estado, ubicacion: res.headers.location || null, tipo, cuerpo: Buffer.alloc(0) });
        return;
      }
      let flujo = res;
      const codificacion = String(res.headers['content-encoding'] || '').toLowerCase();
      if (codificacion === 'gzip' || codificacion === 'x-gzip') flujo = res.pipe(zlib.createGunzip());
      else if (codificacion === 'deflate') flujo = res.pipe(zlib.createInflate());
      else if (codificacion === 'br') flujo = res.pipe(zlib.createBrotliDecompress());
      const trozos = [];
      let total = 0;
      let cortado = false;
      const cerrar = () => resolve({ estado, ubicacion: null, tipo, cuerpo: Buffer.concat(trozos) });
      flujo.on('data', (t) => {
        if (cortado) return;
        const resto = MAX_CUERPO - total;
        trozos.push(t.length > resto ? t.subarray(0, resto) : t);
        total += Math.min(t.length, resto);
        if (total >= MAX_CUERPO) { cortado = true; res.destroy(); cerrar(); }
      });
      flujo.on('end', () => { if (!cortado) cerrar(); });
      flujo.on('error', (err) => { if (!cortado) reject(err); });
    });
    req.on('error', reject);
    req.end();
  });
}

function decodificarCuerpo(cuerpo, tipo) {
  const charset = ((/charset=([^;\s]+)/i.exec(tipo) || [])[1] || 'utf-8').replace(/["']/g, '');
  try { return new TextDecoder(charset).decode(cuerpo); } catch { return new TextDecoder('utf-8').decode(cuerpo); }
}

/**
 * Lee una página. Opciones (para los tests): `signal`, `resolver` (como `dns.promises.lookup`), `solicitar` (como
 * `http.request`), `timeoutMs`.
 */
async function leerLink(url, opciones = {}) {
  const resolver = opciones.resolver || dns.promises.lookup;
  const tope = AbortSignal.timeout(opciones.timeoutMs || TIMEOUT_MS);
  const signal = opciones.signal ? AbortSignal.any([opciones.signal, tope]) : tope;
  const v = validarUrl(url);
  if (v.motivo) return { ok: false, motivo: v.motivo };
  let actual = v.url;
  const original = dominio(url);
  for (let salto = 0; ; salto++) {
    const direccion = await direccionPublica(actual.hostname, resolver);
    if (direccion.motivo) return { ok: false, motivo: direccion.motivo };
    let r;
    try {
      r = await pedirUna(actual, direccion, { signal, solicitar: opciones.solicitar });
    } catch {
      return { ok: false, motivo: signal.aborted ? 'la página tardó demasiado' : 'no pude leer la página' };
    }
    if (r.estado >= 300 && r.estado < 400) {
      if (!r.ubicacion) return { ok: false, motivo: 'no pude leer la página' };
      if (salto >= MAX_SALTOS) return { ok: false, motivo: 'la página redirige demasiadas veces' };
      let siguiente;
      try { siguiente = new URL(r.ubicacion, actual); } catch { return { ok: false, motivo: 'no pude leer la página' }; }
      const sv = validarUrl(siguiente.href);
      if (sv.motivo) return { ok: false, motivo: sv.motivo };
      actual = sv.url;
      continue;
    }
    if (r.estado < 200 || r.estado >= 300) return { ok: false, motivo: `la página respondió ${r.estado}` };
    const tipoBase = r.tipo.split(';')[0].trim();
    if (!TIPOS.includes(tipoBase)) return { ok: false, motivo: 'no es una página de texto' };
    const crudo = decodificarCuerpo(r.cuerpo, r.tipo);
    const { titulo, texto } = tipoBase === 'text/plain' ? { titulo: '', texto: crudo.replace(/\s+\n/g, '\n').trim().slice(0, TOPE_CONTENIDO) } : htmlATexto(crudo);
    if (!texto.trim()) return { ok: false, motivo: 'la página no tenía texto' };
    // El dominio es el de la página que se leyó (después de las redirecciones), no el de Google.
    return { ok: true, titulo, texto, dominio: dominio(actual.href) || original };
  }
}

module.exports = { _pedirUna: pedirUna, MAX_CUERPO, MAX_SALTOS, TOPE_CONTENIDO, MOTIVO_PRIVADA, esPublica, validarUrl, htmlATexto, decodificar, leerLink };
