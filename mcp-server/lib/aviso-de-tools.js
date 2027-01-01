'use strict';

/**
 * BE-222 — Avisa cuando cambia un valor de un archivo de configuración, sin sondear: `fs.watch` sobre su carpeta (los
 * que escriben el archivo lo reemplazan con un `rename`, así que vigilar el archivo perdería el rastro).
 *
 * En esa carpeta escriben otros: `leer` decide, y solo se llama a `avisar` si el valor cambió. Si no se puede vigilar,
 * al empezar o más tarde, se avisa una vez por `alFallar` y todo sigue como sin esto.
 */

const fs = require('node:fs');
const path = require('node:path');

const ANTIRREBOTE_MS = 150;

/** Empieza a vigilar y devuelve `{ cerrar }`. No impide que el proceso termine. */
function vigilarValor({ ruta, leer, avisar, alFallar = () => {}, esperaMs = ANTIRREBOTE_MS }) {
  const nombre = path.basename(ruta).toLowerCase();
  let ultimo;
  let vigia = null;
  let reloj = null;

  const cerrar = () => {
    clearTimeout(reloj);
    reloj = null;
    const v = vigia;
    vigia = null;
    try { v?.close(); } catch {}
  };
  const fallar = (err) => { cerrar(); alFallar(err); };
  const revisar = () => {
    reloj = null;
    try {
      const valor = leer();
      if (valor === ultimo) return;
      ultimo = valor;
      avisar(valor);
    } catch (err) { fallar(err); }
  };

  try {
    vigia = fs.watch(path.dirname(ruta), { persistent: false }, (_evento, archivo) => {
      if (!vigia || (archivo && String(archivo).toLowerCase() !== nombre)) return;
      clearTimeout(reloj);
      reloj = setTimeout(revisar, esperaMs);
      reloj.unref?.();
    });
    // Sin esto, un error posterior del vigía (la carpeta se borró) tiraría abajo el servidor.
    vigia.on('error', fallar);
    // Después de empezar a vigilar: un cambio en el medio no se pierde.
    ultimo = leer();
  } catch (err) { fallar(err); }
  return { cerrar };
}

module.exports = { ANTIRREBOTE_MS, vigilarValor };
