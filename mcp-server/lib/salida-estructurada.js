'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * FEAT-185 fase 2 — `--json-schema` se pasa por archivo: el schema inline puede
 * superar el techo de argv de Windows junto con el prompt. Se acepta solo un
 * objeto (no una ruta de usuario) y se limpia el temporal en `finally`.
 */
const MAX_SCHEMA_BYTES = 16 * 1024;
function prepararSchemaTemporal(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { error: 'output_schema debe ser un objeto JSON Schema (no un array ni una ruta).' };
  }
  let serializado;
  try { serializado = JSON.stringify(schema); } catch (err) {
    return { error: `output_schema no se pudo serializar: ${err.message}` };
  }
  if (serializado.length > MAX_SCHEMA_BYTES) {
    return { error: `output_schema excede el límite de ${MAX_SCHEMA_BYTES} bytes serializados.` };
  }
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-schema-'));
    const file = path.join(dir, 'schema.json');
    fs.writeFileSync(file, serializado, 'utf8');
    return {
      file,
      cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    };
  } catch (err) {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    return { error: `no se pudo preparar el schema temporal: ${err.message}` };
  }
}

/**
 * FEAT-185 fase 2 — El JSON de `--json-schema` no siempre queda en `response`.
 * La sonda real con agy 1.5.2 (2026-11-06) devolvió `structured_output` como
 * objeto y, además, repitió el JSON en `response` como texto con dos líneas.
 * Se prefiere `structured_output`; si falta, se intenta parsear `response`
 * entero y, como respaldo, la última línea que sea un JSON completo.
 */
function parsearSalidaEstructurada(datos = {}) {
  if (datos && datos.structured_output && typeof datos.structured_output === 'object') {
    return { output: datos.structured_output, error: null };
  }
  const bruto = datos && datos.response;
  if (typeof bruto !== 'string') {
    return { output: null, error: bruto == null ? 'agy did not return a response' : 'agy returned a non-string response' };
  }
  try {
    const parseado = JSON.parse(bruto);
    if (parseado && typeof parseado === 'object') return { output: parseado, error: null };
    return { output: null, error: 'agy returned valid JSON but not an object/array' };
  } catch {}
  const lineas = bruto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).reverse();
  for (const linea of lineas) {
    try {
      const parseado = JSON.parse(linea);
      if (parseado && typeof parseado === 'object') return { output: parseado, error: null };
    } catch {}
  }
  return { output: null, error: 'agy did not return valid JSON' };
}

module.exports = { MAX_SCHEMA_BYTES, prepararSchemaTemporal, parsearSalidaEstructurada };
