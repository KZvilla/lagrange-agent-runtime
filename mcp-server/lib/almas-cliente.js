/**
 * FEAT-090 §3.3 — Las almas vistas desde el conector (el MCP de una sesión):
 * las operaciones de `almas/operaciones.js`, sobre el disco de esta máquina.
 *
 * Todas son asíncronas porque así las llama quien las usa. BE-192 — En un nodo
 * iban al servidor de la red, que se retiró en 4.0.0.
 */

const operaciones = require('../almas/operaciones.js');

const OPS = ['claveExistente', 'existe', 'listar', 'resumenListado', 'identidad', 'contexto', 'ver',
  'anotarDiario', 'olvidar', 'sembrar', 'exportar', 'previsualizarImportacion', 'importar'];

function crearAlmas() {
  const api = {};
  for (const op of OPS) api[op] = async (...args) => operaciones[op](...args);
  return api;
}

module.exports = { crearAlmas, OPS };
