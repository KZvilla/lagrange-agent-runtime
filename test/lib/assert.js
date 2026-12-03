/** Tiny test harness: no dependencies, readable output, non-zero exit on failure. */

// BE-187 — Lo primero: una suite corrida suelta no tiene home real (bajo un runner, hereda el del runner).
require('./home-falso').asegurarHomeFalso();

// FEAT-191 (F17) — Una suite corrida suelta (`node test/x.test.js`) tampoco lee el `agy_modo` de la config real:
// el mismo aislamiento que `scripts/entorno-de-tests.js` da a los runners, si no vino ya fijado.
if (!String(process.env.LAGRANGE_AGY_MODO_CONFIG || '').trim()) {
  process.env.LAGRANGE_AGY_MODO_CONFIG = require('node:path').join(require('node:os').tmpdir(), 'lagrange-tests-sin-config', 'antigravity.json');
  process.env.LAGRANGE_AGY_MODO = '';
}

// BE-186 — Ni la configuración global real (`~/.claude/antigravity.json`): con el home real, la ruta se desvía a un
// directorio de esta corrida, que se borra al salir. Un test que mueve HOME/USERPROFILE sigue leyendo el suyo.
if (!String(process.env.LAGRANGE_TESTS_HOME_CONFIG || '').trim()) {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'lagrange-home-config-'));
  process.env.LAGRANGE_TESTS_HOME_CONFIG = dir;
  process.on('exit', () => {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  });
}

const results = [];

// BE-182 -- run.js y gates solo miran el codigo de salida. Una suite cuyo bucle
// se vacia antes de report() (una promesa que nunca resuelve) salia en 0 sin un
// solo check. `beforeExit` se dispara solo en ese cierre natural; un
// process.exit() explicito (un salteo por plataforma, --help) no lo dispara.
let reportado = false;
let avisado = false;
process.once('beforeExit', () => {
  if (reportado || avisado) return;
  avisado = true;
  const fallidos = results.filter(r => !r.ok);
  console.log(`\n[assert] La suite terminó sin llamar a report(): ${results.length} checks quedaron sin informar.`);
  // Con el formato del arnes ("FAIL" y dos espacios): lineasDeFallo de gates-resumen los nombra.
  for (const f of fallidos) console.log(`  FAIL  ${f.label}${f.detail ? ` — ${f.detail}` : ''}`);
  process.exitCode = 1;
});

function check(label, condition, detail) {
  results.push({ label, ok: !!condition, detail });
  // BE-182 -- Un FAIL despues de report() no entra en la cuenta que ya salio: hay que mostrarlo y fallar.
  if (reportado && !condition) {
    console.log(`  FAIL  ${label} (después de report())${detail ? ` — ${detail}` : ''}`);
    process.exitCode = 1;
  }
  return !!condition;
}

function group(name, fn) {
  console.log(`\n${name}`);
  const before = results.length;
  return Promise.resolve(fn()).then(() => {
    for (const r of results.slice(before)) {
      console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.ok || !r.detail ? '' : ` — ${r.detail}`}`);
    }
  });
}

function report() {
  reportado = true;
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    // Una suite que llama a report() sin process.exit salia en 0 con FAILs, y
    // run.js solo mira el codigo de salida: asi se escondian fallos.
    process.exitCode = 1;
    console.log('\nFailures:');
    for (const f of failed) console.log(`  - ${f.label}${f.detail ? ` — ${f.detail}` : ''}`);
  }
  return failed.length === 0;
}

module.exports = { check, group, report };
