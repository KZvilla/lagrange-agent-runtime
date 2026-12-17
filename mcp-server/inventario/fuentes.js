'use strict';

/**
 * FEAT-266 §3.4 y §8 F6 — Las fuentes de descarga revisadas a mano (`fuentes.json`). Una entrada se ofrece solo si
 * pasa todo: destino relativo seguro (`<carpeta>/<archivo>`), URL de Hugging Face (`/resolve/`) o de la API de descarga
 * de Civitai, `sha256` de 64 hex y `token` cerrado. Lo que no pasa se descarta con un aviso.
 */

const fs = require('node:fs');
const path = require('node:path');
const { tramos } = require('./comun.js');

const RUTA = path.join(__dirname, 'fuentes.json');
const TOKENS = Object.freeze([null, 'huggingface', 'civitai']);
const CONSULTA_CIVITAI = Object.freeze(['fileId', 'type', 'format', 'size', 'fp']);

/** `null` si la URL es una de las aceptadas; si no, el motivo. */
function motivoUrl(url) {
  let u;
  try { u = new URL(url); } catch { return 'URL inválida'; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return 'solo https, sin usuario ni puerto';
  if (u.hostname === 'huggingface.co') {
    return /^\/[^/]+\/[^/]+\/resolve\/[^/]+\/.+/.test(u.pathname) && !u.search ? null : 'Hugging Face: /<repo>/resolve/<rev>/<archivo>';
  }
  if (u.hostname === 'civitai.com') {
    const consulta = [...u.searchParams.keys()];
    if (!/^\/api\/download\/models\/\d+$/.test(u.pathname)) return 'Civitai: /api/download/models/<versión>';
    // Los parámetros que eligen el archivo de la versión; nunca `token` (va en la cabecera, §8 F5).
    return consulta.every((k) => CONSULTA_CIVITAI.includes(k)) ? null : 'Civitai: solo fileId, type, format, size y fp (el token nunca va en la URL)';
  }
  return 'host no aceptado';
}

/** `{ fuentes: Map<destino en minúsculas, fuente>, avisos }`. */
function validar(datos) {
  const fuentes = new Map();
  const avisos = [];
  const lista = datos && Array.isArray(datos.fuentes) ? datos.fuentes : [];
  for (const f of lista) {
    const id = f && typeof f.destino === 'string' ? f.destino : '?';
    const t = f ? tramos(f.destino) : null;
    const mal = !t || t.length < 2 ? 'destino inválido'
      : motivoUrl(f.url)
      || (!/^[0-9a-f]{64}$/.test(String(f.sha256 || '')) ? 'sin sha256' : null)
      || (!TOKENS.includes(f.token === undefined ? null : f.token) ? 'token inválido' : null)
      || (f.bytes != null && !(Number.isSafeInteger(f.bytes) && f.bytes > 0) ? 'bytes inválido' : null);
    if (mal) { avisos.push(`fuente ${id}: ${mal}`); continue; }
    const clave = t.join('/').toLowerCase();
    if (fuentes.has(clave)) { avisos.push(`fuente ${id}: repetida`); continue; }
    fuentes.set(clave, {
      destino: t.join('/'), url: f.url, sha256: f.sha256, token: f.token || null,
      bytes: f.bytes || null, mb: Number.isFinite(f.mb) ? f.mb : null, licencia: typeof f.licencia === 'string' ? f.licencia : null
    });
  }
  return { fuentes, avisos };
}

function cargar(ruta = RUTA) {
  try {
    return validar(JSON.parse(fs.readFileSync(ruta, 'utf8')));
  } catch (e) {
    return { fuentes: new Map(), avisos: [`fuentes.json: ${e.message}`] };
  }
}

/** Lo que va en `elemento.descarga` (§3.2): sin la URL completa ni el hash, que quedan en el daemon. */
function descargaDe(f) {
  if (!f) return null;
  const bytes = f.bytes || (f.mb ? Math.round(f.mb * 1024 * 1024) : null);
  return { fuente: new URL(f.url).hostname, gb: bytes ? Math.round((bytes / 1e9) * 100) / 100 : null, licencia: f.licencia, token: f.token };
}

module.exports = { RUTA, TOKENS, motivoUrl, validar, cargar, descargaDe };
