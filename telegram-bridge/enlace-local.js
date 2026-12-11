/**
 * FEAT-092 §4.4 — Endpoint local del daemon para el conector (el MCP de cada
 * sesión): el alta de las sesiones de esta máquina, los mensajes entre ellas y
 * el estado del daemon para el panel. BE-192 — Lo de los nodos (Telegram, almas
 * y voz prestadas) se retiró en 4.0.0.
 *
 * Puerto elegido por el sistema, solo 127.0.0.1, `Host` de loopback, token por
 * arranque en `enlace.json` (como `web-token.json`) y sin navegador: un pedido
 * con `Origin` o `Sec-Fetch-Site` se rechaza. Solo JSON, con tope.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tokenCoincide, hostEsLoopback } = require('../mcp-server/lib/seguridad-http.js');

const TOPE_CUERPO = 16 * 1024;

function leerCrudo(req, tope) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0;
    req.on('data', (d) => {
      total += d.length;
      if (total > tope) { reject(Object.assign(new Error('Cuerpo demasiado grande.'), { codigo: 413 })); req.destroy(); return; }
      partes.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
  });
}

async function leerCuerpo(req, tope = TOPE_CUERPO) {
  const crudo = await leerCrudo(req, tope);
  if (!crudo.length) return {};
  try {
    const v = JSON.parse(crudo.toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    throw Object.assign(new Error('JSON inválido.'), { codigo: 400 });
  }
}

/**
 * FEAT-121 — Lo que `GET /red` devuelve: este daemon (nombre, rol, versión,
 * desde cuándo) y qué corre y cuánto espera en cada carril. Solo nombres y
 * conteos. BE-192 — La red de nodos se retiró en 4.0.0: `servidor` y `nodos`
 * siguen, vacíos, para un mod anterior que los lea.
 */
export function resumirRed({ version, desde, carriles = [] }) {
  const texto = (v) => (typeof v === 'string' && v ? v : null);
  return {
    local: { nombre: 'local', rol: 'solo', version: texto(version), desde: texto(desde) },
    servidor: null,
    nodos: [],
    carriles: (Array.isArray(carriles) ? carriles : []).map((c) => ({
      carril: texto(c && c.carril) || '?',
      enCurso: Boolean(c && c.enCurso),
      enCola: Array.isArray(c && c.pendientes) ? c.pendientes.length : 0
    }))
  };
}

export function crearServidorEnlace({ registro, token, red = null }) {
  if (typeof token !== 'string' || token.length < 32) throw new Error('El enlace local necesita un token de al menos 32 caracteres.');
  return http.createServer(async (req, res) => {
    const json = (codigo, datos) => {
      res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(datos));
    };
    if (!hostEsLoopback(req)) return json(403, { ok: false, error: 'Solo loopback.' });
    if (req.headers.origin || req.headers['sec-fetch-site']) return json(403, { ok: false, error: 'Este endpoint no atiende navegadores.' });
    if (!tokenCoincide(token, req.headers['x-lagrange-token'])) return json(401, { ok: false, error: 'Token inválido.' });

    const ruta = new URL(req.url, 'http://127.0.0.1').pathname;
    try {
      // FEAT-092 §5.1 — `message action: agents`: las sesiones de esta máquina.
      if (req.method === 'GET' && ruta === '/sesiones') {
        return json(200, { ok: true, sesiones: registro.lista() });
      }
      // FEAT-121 — El estado del daemon para el mod de Claude Code, con la cola de cada carril.
      if (req.method === 'GET' && ruta === '/red') {
        if (typeof red !== 'function') return json(404, { ok: false, error: 'Este daemon no informa la red.' });
        return json(200, { ok: true, ...(await red()) });
      }
      if (req.method !== 'POST') return json(405, { ok: false, error: 'Método no permitido.' });
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return json(415, { ok: false, error: 'Se espera JSON.' });
      const c = await leerCuerpo(req);
      let r;
      if (ruta === '/sesiones/alta') r = registro.alta(c);
      else if (ruta === '/sesiones/baja') r = registro.baja(c.sesion, Number.isInteger(c.mcpPid) ? { mcpPid: c.mcpPid } : { soloSiMuerto: true });
      else if (ruta === '/sesiones/nombre') r = registro.renombrar(c.sesion, c.nombre);
      else if (ruta === '/sesiones/silenciar') r = registro.silenciar(c.sesion, c.si);
      else if (ruta === '/mensajes') r = registro.enviar({ de: c.de, para: c.para, texto: c.texto, respuestaA: c.respuestaA });
      else return json(404, { ok: false, error: 'Ruta desconocida.' });
      const { codigo = 200, ...resto } = r;
      return json(r.ok ? 200 : codigo, resto);
    } catch (err) {
      return json(err.codigo || 500, { ok: false, error: err.codigo ? err.message : 'Error interno.' });
    }
  });
}

/**
 * Levanta el enlace y escribe `enlace.json` en el directorio de datos. Al
 * cerrar lo borra, solo si sigue siendo de este proceso. Resuelve con
 * `{ servidor, url, archivo }`, o `null` si no pudo escuchar (el bot sigue).
 */
export function arrancarEnlaceLocal({ registro, dataDir, red = null, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('hex');
  const servidor = crearServidorEnlace({ registro, token, red });
  const archivo = path.join(dataDir, 'enlace.json');
  let contenido = null;
  const escribir = () => {
    if (!contenido) return;
    try {
      fs.writeFileSync(archivo, JSON.stringify({ ...contenido, actualizado: new Date().toISOString() }, null, 2), { mode: 0o600 });
    } catch (err) {
      log(`[enlace] No se pudo escribir enlace.json: ${err.message}.`);
    }
  };
  return new Promise((resolve) => {
    servidor.once('error', (err) => {
      log(`[enlace] No se pudo levantar el endpoint local: ${err.message}. Sin mensajes entre sesiones.`);
      resolve(null);
    });
    servidor.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${servidor.address().port}`;
      contenido = { rol: 'solo', url, token, pid: process.pid };
      escribir();
      servidor.on('close', () => {
        try {
          if (JSON.parse(fs.readFileSync(archivo, 'utf8')).pid === process.pid) fs.unlinkSync(archivo);
        } catch {}
      });
      resolve({ servidor, url, archivo });
    });
  });
}
