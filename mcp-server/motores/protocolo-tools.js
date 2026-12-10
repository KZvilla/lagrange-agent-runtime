'use strict';

/**
 * FEAT-242 — El protocolo de herramientas de las APIs sin estado (la forma de OpenAI, con el `reasoning_content` de
 * DeepSeek), en un solo lugar: lo usan el bucle de lectura (`lectura-api.js`, FEAT-167) y el de las almas
 * (`almas/bucle.js`). Puro y sin dependencias.
 */

const ARGUMENTOS_ILEGIBLES = 'ERROR: argumentos ilegibles (tienen que ser JSON).';

/** Las llamadas de un mensaje del asistente; `[]` si no pidió ninguna. */
const llamadasDe = (mensaje) => (mensaje && Array.isArray(mensaje.tool_calls) ? mensaje.tool_calls : []);

/**
 * El mensaje del asistente como tiene que volver en la vuelta siguiente. Con tools y thinking, DeepSeek exige su
 * `reasoning_content` (FEAT-166 D4); con Go, siempre (el que vino o `''`): otro proveedor de atrás puede no haberlo dado
 * (FEAT-176).
 */
function mensajeAsistente(mensaje, { rellenarRazon = false } = {}) {
  const m = mensaje || {};
  const llamadas = llamadasDe(m);
  return {
    role: 'assistant',
    content: typeof m.content === 'string' ? m.content : '',
    ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : rellenarRazon ? { reasoning_content: '' } : {}),
    ...(llamadas.length ? { tool_calls: llamadas } : {})
  };
}

/** El resultado de una llamada. Cada `tool_calls` necesita el suyo: sin él, la API da 400. */
const mensajeTool = (llamada, contenido) => ({ role: 'tool', tool_call_id: llamada.id, content: contenido });

const nombreDe = (llamada) => (llamada && llamada.function && llamada.function.name) || undefined;

/** `{ args }`, o `{ args: {}, error }` si lo que escribió el modelo no es JSON. */
function leerArgumentos(llamada) {
  try {
    return { args: JSON.parse((llamada.function && llamada.function.arguments) || '{}') || {} };
  } catch {
    return { args: {}, error: ARGUMENTOS_ILEGIBLES };
  }
}

module.exports = { ARGUMENTOS_ILEGIBLES, llamadasDe, mensajeAsistente, mensajeTool, nombreDe, leerArgumentos };
