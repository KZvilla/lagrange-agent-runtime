'use strict';

/**
 * BE-195 — Un informe de auditoría que llega sin haber leído código del repo no se basa en el código: el 2026-12-10,
 * DeepSeek V4.1 Flash por Go devolvió un FAIL con formato perfecto que citaba archivos que no existen ("tool calls: 0").
 * Se anula en vez de mostrarse: la respuesta sale como error, sin el texto, y dice cómo repetirlo.
 *
 * Cuenta `lecturas` (los `read_file` y `grep` que devolvieron contenido, de `lectura-api.js`), no `herramientas`: una
 * sola llamada inválida o rechazada no alcanza para pasar (auditoría R1 F2). Sin `lecturas` (otro ejecutor), `herramientas`.
 *
 * Solo `agy_audit`: una auditoría verifica contra el código. Una review puede traer el código entero en el pedido
 * (`review_target`) y un plan puede ser conceptual: anularlos sería un falso positivo (R1 F3). agy no cuenta sus tools:
 * esto mira los motores de API (DeepSeek, Go). No reintenta solo: repetir es decisión de quien pidió (cuesta cupo).
 */
const EXIGEN_LECTURAS = Object.freeze(['agy_audit']);

/** El motivo de la anulación, o null si el informe vale (falló, no exige lecturas, o leyó algo). */
function motivoSinLecturas(ds, herramienta, nombre = 'El motor') {
  if (!ds || !ds.ok || !EXIGEN_LECTURAS.includes(herramienta)) return null;
  const leidas = typeof ds.lecturas === 'number' ? ds.lecturas : Number(ds.herramientas) || 0;
  if (leidas > 0) return null;
  return `${nombre} entregó el informe sin leer código del repo (tool calls: ${Number(ds.herramientas) || 0}, lecturas con contenido: 0): no se basa en el código, así que se anuló y no se muestra. `
    + 'Repetí el pedido; conviene pedirle que empiece leyendo los archivos que nombra (read_file).';
}

module.exports = { EXIGEN_LECTURAS, motivoSinLecturas };
