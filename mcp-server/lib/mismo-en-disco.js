'use strict';

/**
 * BE-213 — ¿El archivo que se abrió es el que se miró antes? Para leer por descriptor sin que un cambio en el medio (un
 * enlace, otro archivo) pase por bueno.
 *
 * Los dos `stat` van con `{ bigint: true }`: como número, el `ino` de NTFS pierde los bits bajos y dos archivos distintos
 * pueden dar igual. El `dev` se compara solo si los dos lo informan: en Windows, `lstat` y `stat` dan 0 y `fstat`, el real
 * (Node 22.12); compararlo siempre rechazaba todos los archivos.
 */
function mismoEnDisco(a, b) {
  if (typeof a.ino !== 'bigint' || typeof b.ino !== 'bigint') throw new TypeError('mismoEnDisco pide los stat con { bigint: true }');
  if (a.ino !== b.ino) return false;
  return !a.dev || !b.dev || a.dev === b.dev;
}

module.exports = { mismoEnDisco };
