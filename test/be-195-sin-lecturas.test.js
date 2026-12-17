/**
 * BE-195 — Una auditoría que llega sin haber leído código del repo se anula (R1 F2: cuenta lecturas, no llamadas).
 */
const fs = require('node:fs');
const path = require('node:path');
const { check, group, report } = require('./lib/assert.js');
const { motivoSinLecturas, EXIGEN_LECTURAS } = require('../mcp-server/motores/sin-lecturas.js');

group('motivoSinLecturas', () => {
  const inventado = { ok: true, texto: '## Verdict: FAIL', herramientas: 0, pasos: 1 };
  check('auditoría con 0 lecturas: se anula y dice cómo repetir', /tool calls: 0, lecturas con contenido: 0/.test(motivoSinLecturas(inventado, 'agy_audit', 'OpenCode Go') || '') && /read_file/.test(motivoSinLecturas(inventado, 'agy_audit') || ''));
  check('nombra al motor', /^OpenCode Go entregó/.test(motivoSinLecturas(inventado, 'agy_audit', 'OpenCode Go') || ''));
  check('R1 F2: una llamada inválida o rechazada no alcanza', motivoSinLecturas({ ...inventado, herramientas: 1, lecturas: 0 }, 'agy_audit') !== null && /tool calls: 1,/.test(motivoSinLecturas({ ...inventado, herramientas: 1, lecturas: 0 }, 'agy_audit')));
  check('con una lectura con contenido, vale', motivoSinLecturas({ ...inventado, herramientas: 3, lecturas: 1 }, 'agy_audit') === null);
  check('R1 F3: una review no se anula (el código puede venir en el pedido)', motivoSinLecturas(inventado, 'agy_review') === null);
  check('sin el campo, cuenta como 0', motivoSinLecturas({ ok: true, texto: 'x' }, 'agy_audit') !== null);
  check('sin `lecturas` (otro ejecutor), cuenta `herramientas`', motivoSinLecturas({ ...inventado, herramientas: 1 }, 'agy_audit') === null);
  check('un plan no exige lecturas', motivoSinLecturas(inventado, 'agy_plan') === null);
  check('sin herramienta (otro llamador), no anula', motivoSinLecturas(inventado, null) === null);
  check('un error ya es error: no lo pisa', motivoSinLecturas({ ok: false, error: 'x', herramientas: 0 }, 'agy_audit') === null);
  check('solo la auditoría', EXIGEN_LECTURAS.join() === 'agy_audit');
});

group('index.js la usa en la auditoría, no en la review ni en el plan', () => {
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
  const i = fuente.indexOf('function respuestaDeDeepseek(');
  const cuerpo = fuente.slice(i, fuente.indexOf('\n}\n', i));
  check('respuestaDeDeepseek anula como error, sin el texto del informe', /const sinLecturas = motivoSinLecturas\(ds, herramienta, m\.nombre\);/.test(cuerpo)
    && /if \(sinLecturas\) \{[\s\S]*?return \{ isError: true, content: \[\{ type: 'text', text: `Annulled \$\{m\.nombre\} report:\\n\$\{sinLecturas\}\\n\\n\$\{datos\}\\n\\n\$\{pie\}` \}\] \};/.test(cuerpo)
    && !/ds\.texto/.test(cuerpo.slice(cuerpo.indexOf('if (sinLecturas)'), cuerpo.indexOf('Annulled'))));
  check('la anulación va después del error del motor', cuerpo.indexOf('if (!ds.ok)') < cuerpo.indexOf('motivoSinLecturas('));
  // FEAT-259 — Y el contexto, para que el historial marque la corrida como anulada.
  check('audit pasa agy_audit', /Adversarial Audit \(\$\{modeLabel\}\)`, timeoutMin, \{ herramienta: 'agy_audit', contexto \}\)/.test(fuente));
  check('la review no pasa herramienta', /'### DeepSeek Code Review', timeoutMin\);/.test(fuente));
  check('R1 F4: deja rastro en stderr', /BE-195 — informe de \$\{m\.nombre\} anulado/.test(cuerpo));
  check('el pie muestra las lecturas', /\(reads: \$\{ds\.lecturas\}\)/.test(cuerpo));
  check('el plan no pasa herramienta', /'### DeepSeek Implementation Plan', timeoutMin\);/.test(fuente));
});

report();
