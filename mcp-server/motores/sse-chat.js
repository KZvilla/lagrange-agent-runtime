'use strict';

/**
 * FEAT-269 S1 — Un `chat/completions` con `stream: true` (SSE), vuelto a la forma de la respuesta entera.
 *
 * Lo que viene después del ejecutor (`interpretar`, el hilo, el costo, las herramientas) lee un solo objeto con
 * `choices[0].message`, `finish_reason`, `usage` y `model`. Acá se junta ese mismo objeto pedazo a pedazo y, de paso, se
 * avisa el texto visible con `onTexto`. El razonamiento se junta (tiene que volver en la vuelta siguiente del turno) pero
 * nunca se avisa.
 *
 * Medido contra Go el 2026-12-23: `usage` (con `opencode.allowance`) llega en el último evento, sin `choices`; las
 * llamadas llegan por `index`, con el nombre en la primera y los argumentos cortados en cualquier lado.
 */

const { StringDecoder } = require('node:string_decoder');

/** Un lector por respuesta: `agregar(bytes)` a medida que llegan y `cerrar()` al final. */
function crearLectorSse({ onTexto = null } = {}) {
  const decodificador = new StringDecoder('utf8');
  let resto = '';
  let eventos = 0;
  let ilegible = false;
  let conError = false;
  let model = null;
  let usage = null;
  let fin = null;
  let contenido = '';
  let razon = null;
  const llamadas = new Map();

  const avisar = (texto) => {
    if (typeof onTexto !== 'function') return;
    try { onTexto(texto); } catch { /* quien mira no puede cortar el turno */ }
  };

  const sumarLlamada = (c, posicion) => {
    const i = Number.isInteger(c.index) ? c.index : posicion;
    const previa = llamadas.get(i) || { id: null, type: 'function', function: { name: '', arguments: '' } };
    const f = c.function || {};
    if (c.id) previa.id = c.id;
    if (c.type) previa.type = c.type;
    if (f.name && !previa.function.name) previa.function.name = f.name;
    if (typeof f.arguments === 'string') previa.function.arguments += f.arguments;
    llamadas.set(i, previa);
  };

  const evento = (datos) => {
    if (datos === '[DONE]') return;
    let j;
    try { j = JSON.parse(datos); } catch { ilegible = true; return; }
    if (!j || typeof j !== 'object') { ilegible = true; return; }
    eventos += 1;
    if (j.error) { conError = true; return; }
    if (j.model) model = j.model;
    if (j.usage) usage = j.usage;
    const e = Array.isArray(j.choices) ? j.choices.find((c) => c && (c.index === undefined || c.index === 0)) : null;
    if (!e) return;
    if (e.finish_reason) fin = e.finish_reason;
    const d = e.delta || {};
    if (typeof d.reasoning_content === 'string') razon = (razon || '') + d.reasoning_content;
    if (Array.isArray(d.tool_calls)) d.tool_calls.forEach((c, n) => { if (c) sumarLlamada(c, n); });
    if (typeof d.content === 'string' && d.content) { contenido += d.content; avisar(d.content); }
  };

  const linea = (l) => {
    // `event:`, `id:` y los comentarios (`:`) no traen nada nuestro.
    if (l.startsWith('data:')) evento(l.slice(5).trim());
  };

  const procesar = (texto) => {
    resto += texto;
    let i;
    while ((i = resto.indexOf('\n')) >= 0) {
      linea(resto.slice(0, i).replace(/\r$/, ''));
      resto = resto.slice(i + 1);
    }
  };

  return {
    agregar(bytes) { procesar(typeof bytes === 'string' ? bytes : decodificador.write(bytes)); },
    /** ¿Llegó algo con forma de SSE? Si no, el cuerpo puede ser la respuesta entera en JSON. */
    get eventos() { return eventos; },
    /** `{ respuesta }`, o `{ corte: 'ilegible'|'incompleta' }` si no terminó bien. */
    cerrar() {
      procesar(decodificador.end());
      if (resto) { linea(resto.replace(/\r$/, '')); resto = ''; }
      if (ilegible) return { corte: 'ilegible' };
      // Con `finish_reason` el texto está entero: si faltara el evento del uso, se pierde el dato y no la respuesta.
      if (conError || !fin) return { corte: 'incompleta' };
      const pedidas = [...llamadas.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
      return {
        respuesta: {
          model,
          choices: [{
            index: 0,
            finish_reason: fin,
            message: {
              role: 'assistant',
              content: contenido,
              ...(razon !== null ? { reasoning_content: razon } : {}),
              ...(pedidas.length ? { tool_calls: pedidas } : {})
            }
          }],
          usage
        }
      };
    }
  };
}

module.exports = { crearLectorSse };
