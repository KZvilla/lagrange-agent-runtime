'use strict';

/**
 * FEAT-266 — El inventario de lo que Lagrange tiene instalado: dónde está, si existe, qué falta y qué ocupa disco sin
 * que Lagrange lo use. Lee archivos; no consulta servidores ni lee secretos (§8 F1). Lo arma quien lo pide (la API v2 al
 * abrir el diálogo o con «Releer», el CLI de setup): nada lo arma en segundo plano.
 */

const { leerSeccion } = require('../lib/ajustes-imagenes.js');
const fuentesLib = require('./fuentes.js');
const { grupoImagenes } = require('./imagenes.js');

const VERSION = 1;

/** `config`: el `antigravity.json` global ya leído. */
function armar({ config = {}, fuentes = fuentesLib.cargar(), ahora = () => new Date() } = {}) {
  const { imagenes } = leerSeccion(config);
  return {
    version: VERSION,
    generado: ahora().toISOString(),
    grupos: [grupoImagenes({ imagenes, fuentes: fuentes.fuentes })],
    avisos: [...fuentes.avisos]
  };
}

module.exports = { VERSION, armar };
