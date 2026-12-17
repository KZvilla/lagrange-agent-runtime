'use strict';

/**
 * FEAT-266 — El inventario de lo que Lagrange tiene instalado: dónde está, si existe, qué falta y qué ocupa disco sin
 * que Lagrange lo use. Lee archivos; no consulta servidores ni lee secretos (§8 F1). Lo arma quien lo pide (la API v2 al
 * abrir el diálogo o con «Releer», el CLI de setup): nada lo arma en segundo plano.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { pathToFileURL } = require('node:url');
const { leerSeccion } = require('../lib/ajustes-imagenes.js');
const { rutaConfigGlobal } = require('../lib/ruta-config-global.js');
const fuentesLib = require('./fuentes.js');
const { grupoImagenes } = require('./imagenes.js');
const { grupoVoz } = require('./voz.js');
const { grupoMotores } = require('./motores.js');
const { grupoServicios } = require('./servicios.js');

const VERSION = 1;
const BRIDGE_DIR = path.join(__dirname, '..', '..', 'telegram-bridge');

/** El `antigravity.json` global (`{}` si no está o no se puede leer) y su ruta. */
function leerConfigGlobal({ home = os.homedir(), env = process.env } = {}) {
  const ruta = rutaConfigGlobal(home, { env });
  try {
    return { ruta, config: JSON.parse(fs.readFileSync(ruta, 'utf8')) };
  } catch {
    return { ruta, config: {} };
  }
}

/** Lo del bridge, con `telegram-bridge/paths.js` (ESM): carpeta de datos, el `.env` que carga y el estado del daemon. */
async function delBridge() {
  try {
    const p = await import(pathToFileURL(path.join(BRIDGE_DIR, 'paths.js')).href);
    const envArchivo = p.bridgeEnvCandidates(BRIDGE_DIR).find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
    let envBridge = {};
    if (envArchivo) { try { envBridge = parseEnv(fs.readFileSync(envArchivo, 'utf8')); } catch {} }
    return { datos: p.bridgeDataDirPath(), envArchivo, envBridge, daemon: p.estadoDaemon() };
  } catch {
    return { datos: null, envArchivo: null, envBridge: {}, daemon: null };
  }
}

/**
 * El inventario. Todo se inyecta en los tests; sin argumentos lee la configuración global y el bridge de esta
 * máquina. Un grupo que falla no tira los demás: queda con su error en `avisos`.
 */
async function armar({ home = os.homedir(), env = process.env, config = null, rutaConfig = null, fuentes = fuentesLib.cargar(), bridge = null, ahora = () => new Date(), motores = {} } = {}) {
  const leida = config ? { config, ruta: rutaConfig || rutaConfigGlobal(home, { env }) } : leerConfigGlobal({ home, env });
  const b = bridge || await delBridge();
  const avisos = [...fuentes.avisos];
  const seguro = (id, nombre, fn) => {
    try { return fn(); } catch (e) {
      avisos.push(`${nombre}: ${e.message}`);
      return { id, nombre, carpetas: [], elementos: [], sin_uso: [], sin_uso_total: { cantidad: 0, bytes: 0 }, avisos: [`No se pudo armar: ${e.message}`] };
    }
  };
  const grupos = [
    seguro('imagenes', 'Imágenes (ComfyUI)', () => grupoImagenes({ imagenes: leerSeccion(leida.config).imagenes, fuentes: fuentes.fuentes })),
    seguro('voz', 'Voz', () => grupoVoz({ config: leida.config, env, home })),
    seguro('motores', 'Motores y cuentas', () => grupoMotores({ config: leida.config, home, envBridge: b.envBridge, ...motores })),
    seguro('servicios', 'Servicios y archivos', () => grupoServicios({ home, env, datos: b.datos, envArchivo: b.envArchivo, daemon: b.daemon, rutaConfig: leida.ruta }))
  ];
  return { version: VERSION, generado: ahora().toISOString(), grupos, avisos };
}

/** Un elemento por id (para validar un pedido de descarga contra el inventario recién armado, §3.5). */
function buscar(inventario, id) {
  for (const g of inventario.grupos) for (const e of g.elementos) if (e.id === id) return e;
  return null;
}

module.exports = { VERSION, leerConfigGlobal, delBridge, armar, buscar };
