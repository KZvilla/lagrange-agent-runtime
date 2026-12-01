/**
 * BE-184 — Una suite que no termina se mata al pasarse del límite, con todo su
 * árbol, y queda nombrada como cualquier otro fallo.
 *
 * Suites de juguete en un temporal, corridas con spawnSync y un timeout propio
 * de 60 s: un mutante no cuelga este test.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, group, report } = require('./lib/assert');
const { LIMITE_POR_DEFECTO_S, limiteDeSuite, masLentas } = require('../scripts/correr-suite.js');

const RAIZ = path.join(__dirname, '..');
const RUN = path.join(RAIZ, 'test', 'run.js');
const RUN_BRIDGE = path.join(RAIZ, 'telegram-bridge', 'test', 'run.js');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'be184-'));
process.on('exit', () => { try { fs.rmSync(base, { recursive: true, force: true }); } catch {} });

const COLGADA = 'setInterval(() => {}, 1000);\n';

/** Un directorio con las suites dadas: { 'a.test.js': 'código' }. */
function suites(nombre, archivos) {
  const d = path.join(base, nombre);
  fs.mkdirSync(d);
  for (const [f, codigo] of Object.entries(archivos)) fs.writeFileSync(path.join(d, f), codigo);
  return d;
}

/** Corre un runner sobre `dir` con stdio en pipe, como lo corre gates. */
function correr(runner, dir, env = {}) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [runner, dir], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, ...env },
  });
  return { status: r.status, salida: `${r.stdout}${r.stderr}`, segundos: (Date.now() - t0) / 1000, vencio: r.error?.code === 'ETIMEDOUT' };
}

function vivo(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function main() {
  const { lineasDeFallo } = await import('../scripts/gates-resumen.mjs');

  await group('BE-184 — limiteDeSuite lee LAGRANGE_TEST_LIMITE_S', () => {
    const lim = (v) => limiteDeSuite({ LAGRANGE_TEST_LIMITE_S: v });
    const tira = (v) => { try { lim(v); return false; } catch (err) { return /LAGRANGE_TEST_LIMITE_S/.test(err.message); } };
    check('vacío: el valor por defecto, 300 s', lim('') === 300000 && LIMITE_POR_DEFECTO_S === 300 && limiteDeSuite({}) === 300000);
    check('0: sin límite', lim('0') === 0);
    check('2: 2000 ms', lim('2') === 2000);
    check('1.5: 1500 ms', lim('1.5') === 1500);
    check('abc: error que nombra la variable', tira('abc'));
    check('-1: error que nombra la variable', tira('-1'));
    // F1 de la auditoría 08d74f: más de 2^31-1 ms desborda setTimeout y vencería al instante.
    check('2147483: el máximo que entra en setTimeout', lim('2147483') === 2147483000);
    check('2147484: error que nombra la variable', tira('2147484'));
  });

  let salidaColgada = '';
  await group('BE-184 — run.js mata la suite colgada y sigue', () => {
    const dir = suites('colgada', { 'a-colgada.test.js': COLGADA, 'b-pasa.test.js': "console.log('b corrió');\n" });
    const r = correr(RUN, dir, { LAGRANGE_TEST_LIMITE_S: '2' });
    salidaColgada = r.salida;
    check('sale en 1', r.status === 1, `status ${r.status}`);
    check('en menos de 20 s', r.segundos < 20, `${r.segundos} s`);
    check('nombra el límite', /^FAILED: a-colgada\.test\.js \(se pasó del límite de 2 s\)$/m.test(r.salida));
    check('el resumen de siempre: 1/2 suites FAILED', /^1\/2 suites FAILED$/m.test(r.salida));
    check('la segunda corrió', /^b corrió$/m.test(r.salida));
    check('suma la línea de las más lentas', /^Más lentas: a-colgada\.test\.js \d+\.\d s, b-pasa\.test\.js \d+\.\d s$/m.test(r.salida));
  });

  await group('BE-184 — lineasDeFallo nombra el fallo por límite', () => {
    const lineas = lineasDeFallo(salidaColgada);
    check('trae la línea FAILED: del límite', lineas.some((l) => /^FAILED: a-colgada\.test\.js \(se pasó del límite de 2 s\)$/.test(l)), lineas.join(' | '));
  });

  await group('BE-184 — mata también a un nieto detached que hereda el stdio', () => {
    const pidArchivo = path.join(base, 'nieto.pid');
    const nieto = path.join(base, 'nieto.js');
    fs.writeFileSync(nieto, COLGADA);
    // La suite sigue viva y su nieto detached hereda el stdio: sin taskkill /T, el pipe del runner queda abierto.
    const dir = suites('nieto', {
      'a-con-nieto.test.js': [
        "const { spawn } = require('child_process');",
        `const n = spawn(process.execPath, [${JSON.stringify(nieto)}], { detached: true, stdio: 'inherit' });`,
        `require('fs').writeFileSync(${JSON.stringify(pidArchivo)}, String(n.pid));`,
        COLGADA,
      ].join('\n'),
    });
    let pid = null;
    try {
      const r = correr(RUN, dir, { LAGRANGE_TEST_LIMITE_S: '2' });
      pid = Number(fs.readFileSync(pidArchivo, 'utf8'));
      check('el runner vuelve antes de 30 s, no por el timeout del test', !r.vencio && r.segundos < 30, `${r.segundos} s, vencio ${r.vencio}`);
      check('nombra el límite', /^FAILED: a-con-nieto\.test\.js \(se pasó del límite de 2 s\)$/m.test(r.salida));
      const hasta = Date.now() + 3000;
      while (vivo(pid) && Date.now() < hasta) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)']);
      check('el nieto ya no existe', !vivo(pid), `pid ${pid}`);
    } finally {
      if (pid && vivo(pid)) try { process.kill(pid); } catch {}
    }
  });

  await group('BE-184 — la suite recibe el entorno aislado, no el del runner', () => {
    const dir = suites('entorno', { 'a.test.js': "console.log(process.env.CLAUDE_CODE_SESSION_ID ?? 'sin-sesion');\n" });
    const r = correr(RUN, dir, { CLAUDE_CODE_SESSION_ID: 'be184' });
    check('sale con 0', r.status === 0, `status ${r.status}`);
    check('la suite no ve la sesión del runner', /^sin-sesion$/m.test(r.salida) && !/be184/.test(r.salida));
  });

  await group('BE-184 — masLentas ordena de mayor a menor', () => {
    check('b 3.0 s, c 2.0 s', masLentas([['a', 1], ['b', 3], ['c', 2]], 2) === 'b 3.0 s, c 2.0 s');
  });

  await group('BE-184 — LAGRANGE_TEST_LIMITE_S=0 apaga el límite', () => {
    const dir = suites('lenta', { 'a-lenta.test.js': 'setTimeout(() => {}, 2500);\n' });
    const sin = correr(RUN, dir, { LAGRANGE_TEST_LIMITE_S: '0' });
    check('con 0 pasa', sin.status === 0 && /^all 1 suites passed$/m.test(sin.salida), `status ${sin.status}`);
    const con = correr(RUN, dir, { LAGRANGE_TEST_LIMITE_S: '1' });
    check('con 1 falla por límite', con.status === 1 && /^FAILED: a-lenta\.test\.js \(se pasó del límite de 1 s\)$/m.test(con.salida), `status ${con.status}`);
  });

  await group('BE-184 — un valor inválido para el runner', () => {
    const dir = suites('invalido', { 'a.test.js': 'process.exit(0);\n' });
    const r = correr(RUN, dir, { LAGRANGE_TEST_LIMITE_S: 'abc' });
    check('run.js sale en 1', r.status === 1, `status ${r.status}`);
    check('el mensaje nombra la variable', /LAGRANGE_TEST_LIMITE_S/.test(r.salida));
    const b = correr(RUN_BRIDGE, dir, { LAGRANGE_TEST_LIMITE_S: 'abc' });
    check('el runner del bridge también', b.status === 1 && /LAGRANGE_TEST_LIMITE_S/.test(b.salida), `status ${b.status}`);
  });

  await group('BE-184 — el runner del bridge usa el mismo límite', () => {
    const dir = suites('bridge', { 'a-colgada.test.js': COLGADA, 'b-pasa.test.js': 'process.exit(0);\n' });
    const r = correr(RUN_BRIDGE, dir, { LAGRANGE_TEST_LIMITE_S: '2' });
    check('sale en 1', r.status === 1, `status ${r.status}`);
    check('en menos de 20 s', r.segundos < 20, `${r.segundos} s`);
    check('nombra el límite', /^FALLÓ a-colgada\.test\.js \(se pasó del límite de 2 s\)$/m.test(r.salida));
    check('1/2 archivos en verde', /^1\/2 archivos en verde$/m.test(r.salida));
    check('suma la línea de las más lentas', /^Más lentas: /m.test(r.salida));
  });

  report();
}

main();
