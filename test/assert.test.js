/**
 * El harness no deja pasar un FAIL (plan-tests-bash, A): una suite que llama a
 * report() sin process.exit tiene que salir distinto de cero, porque run.js
 * solo mira el código de salida. Así se escondían los fallos de daemon-platform.
 *
 * BE-182 -- Tampoco pasa una suite que sale sin llamar a report() (el bucle se
 * vació antes: una promesa que nunca resuelve), ni un check que falla después
 * de report(). Un process.exit(0) explícito (un salteo) sigue saliendo en 0.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check, group, report } = require('./lib/assert');

const ASSERT = path.join(__dirname, 'lib', 'assert.js');

function correr(cuerpo) {
  const codigo = `const { check, report } = require(${JSON.stringify(ASSERT)}); ${cuerpo}`;
  return spawnSync(process.execPath, ['-e', codigo], { encoding: 'utf8', timeout: 30000 });
}

function correrHijo(ok) {
  return correr(`check('x', ${ok}); report();`);
}

const AVISO = 'La suite terminó sin llamar a report()';

async function main() {
  const { lineasDeFallo } = await import('../scripts/gates-resumen.mjs');

  await group('report() fija el código de salida', () => {
    const mal = correrHijo(false);
    check('un FAIL sin process.exit sale distinto de cero', mal.status !== 0, String(mal.status));
    const bien = correrHijo(true);
    check('todo en verde sale en 0', bien.status === 0, String(bien.status));
  });

  await group('BE-182 - una suite que sale sin report() no pasa', () => {
    const colgada = correr(`check('x', true); new Promise(() => {}).then(report);`);
    check('una promesa colgada sale distinto de cero', colgada.status !== 0 && colgada.status !== null, String(colgada.status));
    check('y avisa que no llegó a report()', colgada.stdout.includes(AVISO), colgada.stdout);
    check('y avisa una sola vez', colgada.stdout.split(AVISO).length === 2, colgada.stdout);

    // Con la salida a un pipe beforeExit no se repite solo: otro listener que
    // agenda trabajo una vez lo vuelve a disparar. El aviso sale igual una vez.
    const rearma = correr(`let n = 0; process.on('beforeExit', () => { if (n++ < 1) setTimeout(() => {}, 1); }); check('x', true);`);
    check('si el bucle se rearma, avisa una sola vez', rearma.stdout.split(AVISO).length === 2, rearma.stdout);
    check('y sale distinto de cero', rearma.status !== 0 && rearma.status !== null, String(rearma.status));

    const sinReport = correr(`check('se rompió', false, 'detalle');`);
    check('un FAIL sin report() sale distinto de cero', sinReport.status !== 0 && sinReport.status !== null, String(sinReport.status));
    check('y nombra el FAIL con el formato del arnés', sinReport.stdout.includes('  FAIL  se rompió — detalle'), sinReport.stdout);

    const salteo = correr(`check('x', true); process.exit(0);`);
    check('un process.exit(0) explícito (un salteo) sigue en 0', salteo.status === 0, String(salteo.status));
    check('y no avisa', !salteo.stdout.includes(AVISO), salteo.stdout);

    const normal = correr(`check('x', true); report();`);
    check('una suite que informa y cierra sola sale en 0', normal.status === 0, String(normal.status));
    check('y no avisa', !normal.stdout.includes(AVISO), normal.stdout);
  });

  await group('BE-182 - un check después de report()', () => {
    const tardeMal = correr(`report(); setTimeout(() => check('tarde', false), 5);`);
    check('si falla, sale distinto de cero', tardeMal.status !== 0 && tardeMal.status !== null, String(tardeMal.status));
    check('y lo nombra', tardeMal.stdout.includes('  FAIL  tarde (después de report())'), tardeMal.stdout);
    check('y no lo confunde con una suite sin report()', !tardeMal.stdout.includes(AVISO), tardeMal.stdout);

    const tardeBien = correr(`report(); setTimeout(() => check('tarde', true), 5);`);
    check('si pasa, sale en 0', tardeBien.status === 0, String(tardeBien.status));
    check('y no imprime nada después del resumen', !tardeBien.stdout.includes('tarde'), tardeBien.stdout);
  });

  await group('BE-182 - el resumen de gates nombra los FAIL nuevos', () => {
    const sinReport = correr(`check('se rompió', false);`);
    const tardeMal = correr(`report(); setTimeout(() => check('tarde', false), 5);`);
    const lineas = lineasDeFallo(`${sinReport.stdout}\n${tardeMal.stdout}`);
    check('lineasDeFallo nombra el FAIL del aviso', lineas.includes('FAIL  se rompió'), JSON.stringify(lineas));
    check('lineasDeFallo nombra el check tardío', lineas.includes('FAIL  tarde (después de report())'), JSON.stringify(lineas));
  });

  process.exit(report() ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
