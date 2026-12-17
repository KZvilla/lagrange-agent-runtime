'use strict';

/**
 * FEAT-266 S2 — El grupo «Servicios y archivos»: el daemon, el `.env` del bridge, el servicio de memoria, la
 * statusline y las carpetas de Lagrange con lo que ocupan. Lo del bridge (carpeta de datos, `.env`, estado del daemon)
 * llega resuelto por `index.js` con `telegram-bridge/paths.js`; acá no se consulta nada: el servicio de memoria se
 * mira en su configuración (`cliente-memoria.descubrirConfig`), sin llamarlo, y nunca se devuelven sus cabeceras.
 */

const fs = require('node:fs');
const path = require('node:path');
const { descubrirConfig } = require('../lib/cliente-memoria.js');
const { esCarpeta, esArchivo, tamanoDe, elemento, grupo } = require('./comun.js');

const G = 'servicios';

/** ¿La statusline de Claude Code es la de Lagrange? Lee `settings.json` de la cuenta principal. */
function statusline(home) {
  const ruta = path.join(home, '.claude', 'settings.json');
  try {
    const s = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    const cmd = s && s.statusLine && typeof s.statusLine.command === 'string' ? s.statusLine.command : '';
    return { ruta, configurada: Boolean(cmd), deLagrange: /fanout-statusline|statusline-voicebox|lagrange/i.test(cmd) };
  } catch {
    return { ruta, configurada: false, deLagrange: false };
  }
}

/**
 * `datos`: la carpeta de datos del bridge. `envArchivo`: el `.env` que carga (o `null`). `daemon`: `estadoDaemon()`.
 * `rutaConfig`: el `antigravity.json` global. `memoria` se inyecta en los tests.
 */
function grupoServicios({ home, env = process.env, datos, envArchivo = null, daemon = null, rutaConfig, memoria = () => descubrirConfig(home) } = {}) {
  const elementos = [];
  const carpetas = [];

  elementos.push(elemento({
    grupo: G, clave: 'daemon', nombre: 'Daemon de Telegram (bridge)', tipo: 'servicio',
    estado: daemon && daemon.vivo ? 'presente' : daemon && daemon.motivo === 'sin-lock' ? 'no-configurado' : 'desconocido',
    ruta: datos ? path.join(datos, 'bridge.lock') : null, usos: ['Telegram', 'API v2 de la terminal', 'almas'], pista: 'D',
    detalle: daemon && daemon.vivo ? `Corriendo (pid ${daemon.pid}).` : daemon ? `No está corriendo (${daemon.motivo || 'sin datos'}). Se prende desde Salud o con npm run bridge:daemon:start.` : null
  }));
  elementos.push(elemento({
    grupo: G, clave: 'env', nombre: '.env del bridge', tipo: 'archivo', estado: envArchivo && esArchivo(envArchivo) ? 'presente' : 'falta',
    ruta: envArchivo || (datos ? path.join(datos, '.env') : null), usos: ['Telegram', 'claves de los motores'], pista: 'C',
    detalle: envArchivo ? 'Los valores no se muestran.' : 'No hay .env: se crea con la pista C de lagrange setup.'
  }));
  let mem = null;
  try { mem = memoria(); } catch {}
  elementos.push(elemento({
    grupo: G, clave: 'memoria', nombre: 'Servicio de memoria (mcp-memory)', tipo: 'servicio', estado: mem ? 'presente' : 'no-configurado',
    ruta: mem && mem.origen !== 'env' ? mem.origen : null, usos: ['memoria profunda de las almas'], pista: null,
    detalle: mem ? `Configurado en ${mem.origen === 'env' ? 'LAGRANGE_MEMORY_URL' : 'la configuración de agy'}; corre en Docker/WSL (no se consulta).` : 'Sin configurar: las almas usan solo su memoria local.'
  }));
  const sl = statusline(home);
  elementos.push(elemento({
    grupo: G, clave: 'statusline', nombre: 'Statusline de Lagrange', tipo: 'config', estado: sl.deLagrange ? 'presente' : 'no-configurado',
    ruta: sl.ruta, usos: ['Claude Code (cuenta principal)'], pista: 'E', detalle: sl.deLagrange ? null : sl.configurada ? 'Hay otra statusline: la de Lagrange se suma con la pista E.' : 'Opcional (pista E).'
  }));

  // Las carpetas de Lagrange, con lo que ocupan.
  const lista = [
    { clave: 'config', nombre: 'Configuración (antigravity.json)', ruta: rutaConfig, archivo: true },
    { clave: 'datos', nombre: 'Datos del bridge (estado, buzones, encargos, historia)', ruta: datos },
    { clave: 'resumenes', nombre: 'Resúmenes y handoffs (session-summaries)', ruta: path.join(home, '.claude', 'session-summaries') },
    { clave: 'voicebox-estado', nombre: 'Estado de Voicebox de Lagrange', ruta: path.join(home, '.claude', 'lagrange-voicebox') }
  ];
  for (const c of lista) {
    if (!c.ruta) continue;
    const existe = c.archivo ? esArchivo(c.ruta) : esCarpeta(c.ruta);
    const t = existe ? tamanoDe(c.ruta) : null;
    if (!c.archivo) carpetas.push({ ruta: c.ruta, existe });
    elementos.push(elemento({
      grupo: G, clave: `carpeta/${c.clave}`, nombre: c.nombre, tipo: c.archivo ? 'archivo' : 'carpeta', estado: existe ? 'presente' : c.clave === 'config' ? 'falta' : 'no-configurado',
      ruta: c.ruta, tamano: t ? t.bytes : null, usos: [], pista: c.clave === 'config' ? 'A' : null,
      detalle: t && t.cortado ? 'Tamaño parcial: la carpeta tiene más de 20 000 entradas.' : null
    }));
  }
  return grupo({ id: G, nombre: 'Servicios y archivos', carpetas, elementos });
}

module.exports = { statusline, grupoServicios };
