/**
 * BE-195 — Una auditoría o una review que llega sin ninguna lectura del repo ("tool calls: 0") se anula.
 */
const fs = require('node:fs');
const path = require('node:path');
const { check, group, report } = require('./lib/assert.js');
const { motivoSinLecturas, EXIGEN_LECTURAS } = require('../mcp-server/motores/sin-lecturas.js');

group('motivoSinLecturas', () => {
  const inventado = { ok: true, texto: '## Verdict: FAIL', herramientas: 0, pasos: 1 };
  check('auditoría con 0 lecturas: se anula y dice cómo repetir', /tool calls: 0/.test(motivoSinLecturas(inventado, 'agy_audit', 'OpenCode Go') || '') && /read_file/.test(motivoSinLecturas(inventado, 'agy_audit') || ''));
  check('nombra al motor', /^OpenCode Go entregó/.test(motivoSinLecturas(inventado, 'agy_audit', 'OpenCode Go') || ''));
  check('review con 0 lecturas: también', motivoSinLecturas(inventado, 'agy_review') !== null);
  check('sin el campo, cuenta como 0', motivoSinLecturas({ ok: true, texto: 'x' }, 'agy_audit') !== null);
  check('con una lectura, vale', motivoSinLecturas({ ...inventado, herramientas: 1 }, 'agy_audit') === null);
  check('un plan no exige lecturas', motivoSinLecturas(inventado, 'agy_plan') === null);
  check('sin herramienta (otro llamador), no anula', motivoSinLecturas(inventado, null) === null);
  check('un error ya es error: no lo pisa', motivoSinLecturas({ ok: false, error: 'x', herramientas: 0 }, 'agy_audit') === null);
  check('solo auditoría y review', EXIGEN_LECTURAS.join() === 'agy_audit,agy_review');
});

group('index.js la usa en auditoría y review, no en el plan', () => {
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
  const i = fuente.indexOf('function respuestaDeDeepseek(');
  const cuerpo = fuente.slice(i, fuente.indexOf('\n}\n', i));
  check('respuestaDeDeepseek anula como error, sin el texto del informe', /const sinLecturas = motivoSinLecturas\(ds, herramienta, m\.nombre\);/.test(cuerpo)
    && /if \(sinLecturas\) return \{ isError: true, content: \[\{ type: 'text', text: `Annulled \$\{m\.nombre\} report:\\n\$\{sinLecturas\}\\n\\n\$\{datos\}\\n\\n\$\{pie\}` \}\] \};/.test(cuerpo));
  check('la anulación va después del error del motor', cuerpo.indexOf('if (!ds.ok)') < cuerpo.indexOf('motivoSinLecturas('));
  check('audit pasa agy_audit', /Adversarial Audit \(\$\{modeLabel\}\)`, timeoutMin, \{ herramienta: 'agy_audit' \}\)/.test(fuente));
  check('review pasa agy_review', /'### DeepSeek Code Review', timeoutMin, \{ herramienta: 'agy_review' \}\)/.test(fuente));
  check('el plan no pasa herramienta', /'### DeepSeek Implementation Plan', timeoutMin\);/.test(fuente));
});

report();
