/**
 * FEAT-076 — El redactor de los textos que no escribió el usuario: lo que el
 * panel muestra de una cuarentena. Más agresivo que `redactSecrets` del bridge
 * (`policy.js`), que solo cubre el token de Telegram.
 */

import { createRequire } from 'node:module';

const { PATRONES_SECRETO, esClaveSuelta } = createRequire(import.meta.url)('../../mcp-server/almas/escaneo.js');

// Una asignación de credencial en texto (`ADMIN_PASSWORD=hunter2`, `api_key: …`).
// Solo con `=`/`:` y un valor: mencionar el NOMBRE de una variable no es un secreto.
const ASIGNACION = /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|private[_-]?key)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(["']?)([^\s"'`]{4,})\3/gi;

/**
 * Lo que parece un secreto sale como `[REDACTADO]`: los patrones de
 * `almas/escaneo.js` (sk-, ghp_, AKIA, JWT, claves privadas, tokens de bot),
 * las asignaciones de credenciales y las «claves sueltas». Estas últimas solo
 * en tokens que no parecen URL ni ruta: un texto con enlaces largos quedaría
 * ilegible si se taparan.
 */
export function redactarTexto(texto) {
  let salida = String(texto ?? '');
  for (const patron of PATRONES_SECRETO) {
    salida = salida.replace(new RegExp(patron.source, patron.flags.includes('g') ? patron.flags : `${patron.flags}g`), '[REDACTADO]');
  }
  salida = salida.replace(ASIGNACION, (_, nombre, sep) => `${nombre}${sep}[REDACTADO]`);
  return salida.replace(/[^\s`"'()[\]<>]+/g, (token) => (!/[/\\:.]/.test(token) && esClaveSuelta(token) ? '[REDACTADO]' : token));
}
