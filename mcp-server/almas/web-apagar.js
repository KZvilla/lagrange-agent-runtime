'use strict';

/**
 * FEAT-240 D4.4 — Google devolvió un aviso a la búsqueda web de las almas: `almas_web: "apagada"` y
 * `almas_web_apagada_por`, por el mismo camino que `migrarImagenes` (lock del archivo, `leerParaModificar`, respaldo,
 * `guardarJson`), para no pisar un guardado de Ajustes en curso. Como las claves están en `crudoGeneral`, un Ajustes
 * abierto antes recibe 409. Solo apaga si la global sigue en `"agy"`: si el usuario ya eligió otra cosa, su elección
 * manda (R3 F3). `{ ok, cambio }` o `{ ok: false, error }`; nunca lanza.
 *
 * Vive aparte de `lib/ajustes.js` (que lo reexporta) para que `web-agy.js` no arme un ciclo de require con las almas.
 */

const fs = require('node:fs');
const configMotores = require('../motores/config-motores.js');
const { guardarJson } = require('../agents/almacen.js');
const { conLock } = require('./archivos.js');
const { normalizarApagadaPor } = require('./web-config.js');
const { redactSecrets } = require('../spoken-text.js');

function apagarWebAlmas(motivo, { homeDir = configMotores.homeDeConfig(), ahora = () => new Date() } = {}) {
  const ruta = configMotores.rutaConfigGlobal(homeDir);
  try {
    return conLock(ruta, () => {
      const leido = configMotores.leerParaModificar(ruta);
      if (!leido.ok) return { ok: false, error: 'no se pudo leer la configuración' };
      if (leido.datos.almas_web !== 'agy') return { ok: true, cambio: false };
      const nota = normalizarApagadaPor({ fecha: ahora().toISOString(), motivo: redactSecrets(String(motivo || '')) }); // impl R1 F2: sin secretos
      // El mismo respaldo que deja Ajustes al guardar.
      try { fs.copyFileSync(ruta, `${ruta}.bak-ajustes`); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      guardarJson(ruta, { ...leido.datos, almas_web: 'apagada', almas_web_apagada_por: nota });
      return { ok: true, cambio: true };
    });
  } catch (err) {
    return { ok: false, error: err && err.code === 'ELOCK' ? 'la configuración está ocupada' : 'no se pudo escribir' };
  }
}

module.exports = { apagarWebAlmas };
