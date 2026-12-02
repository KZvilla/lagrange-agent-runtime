'use strict';

/**
 * BE-185 — El veredicto de un informe de auditoría: la línea `## Verdict: …` (PASS WITH RESERVATIONS, PASS o FAIL),
 * o `null`. Vivía en `lotes/auditor.js`; lo usan la cola de auditorías (`motores/antigravity/pedidos.js`) y, con la
 * misma regex, `hooks/banda-texto.ts` y Desktop (`term/src/host/pedidos.rs`).
 */
function parsearVeredicto(reporte) {
  const m = /^## Verdict:\s*(PASS WITH RESERVATIONS|PASS|FAIL)\s*$/mi.exec(String(reporte || ''));
  return m ? m[1].toUpperCase() : null;
}

module.exports = { parsearVeredicto };
