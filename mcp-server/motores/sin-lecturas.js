'use strict';

/**
 * BE-195 — Un informe de auditoría o de review que llega sin una sola lectura del repo ("tool calls: 0") no se basa en el
 * código: el 2026-12-10, DeepSeek V4.1 Flash por Go devolvió un FAIL con formato perfecto que citaba archivos que no
 * existen. Se anula en vez de mostrarse: la respuesta sale como error, sin el texto, y dice cómo repetirlo.
 *
 * Solo `agy_audit` y `agy_review`: los dos juzgan código del repo. Un plan puede ser conceptual (`agy_plan`), y agy no
 * cuenta sus tools: esto mira los motores de API (DeepSeek, Go), que sí. No reintenta solo: repetir es decisión de quien
 * pidió (un pedido más a Go cuesta cupo).
 */
const EXIGEN_LECTURAS = Object.freeze(['agy_audit', 'agy_review']);

/** El motivo de la anulación, o null si el informe vale (falló, no exige lecturas, o leyó algo). */
function motivoSinLecturas(ds, herramienta, nombre = 'El motor') {
  if (!ds || !ds.ok || !EXIGEN_LECTURAS.includes(herramienta)) return null;
  if (Number(ds.herramientas) > 0) return null;
  return `${nombre} entregó el informe sin leer ningún archivo del repo (tool calls: 0): no se basa en el código, así que se anuló y no se muestra. `
    + 'Repetí el pedido; conviene pedirle que empiece leyendo los archivos que nombra (read_file).';
}

module.exports = { EXIGEN_LECTURAS, motivoSinLecturas };
