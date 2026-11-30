/**
 * BE-183 -- correrPuerta (scripts/gates-puerta.mjs) no corta la salida de una
 * puerta en 1 MiB, devuelve su codigo y le pasa el entorno que recibe.
 */
const { check, group, report } = require('./lib/assert');

const RAIZ = require('node:path').join(__dirname, '..');

async function main() {
  const { correrPuerta, MAX_SALIDA } = await import('../scripts/gates-puerta.mjs');
  const node = (codigo) => ({ cmd: process.execPath, args: ['-e', codigo], shell: false });

  await group('BE-183 — la salida no se corta en 1 MiB', () => {
    const r = correrPuerta(node(`process.stdout.write('x'.repeat(2 * 1024 * 1024))`), { cwd: RAIZ, env: process.env });
    check('2 MiB: código 0', r.codigo === 0, `codigo=${r.codigo} fallo=${r.fallo}`);
    check('2 MiB: sin fallo', r.fallo === null, String(r.fallo));
    check('2 MiB: la salida llega entera', r.salida.length === 2 * 1024 * 1024, String(r.salida.length));
    check('el tope es 64 MiB', MAX_SALIDA === 64 * 1024 * 1024, String(MAX_SALIDA));
  });

  await group('BE-183 — el código y el fallo de la puerta', () => {
    const tres = correrPuerta(node('process.exit(3)'), { cwd: RAIZ, env: process.env });
    check('un hijo que sale en 3 da código 3', tres.codigo === 3, String(tres.codigo));
    // shell: false a propósito: con shell, cmd.exe devuelve 1 sin `error` (F6 de la ronda 1 del plan).
    const nada = correrPuerta({ cmd: 'be183-comando-que-no-existe', args: [], shell: false }, { cwd: RAIZ, env: process.env });
    check('un comando que no existe da código 1', nada.codigo === 1, String(nada.codigo));
    check('y el fallo trae el mensaje', /ENOENT/.test(String(nada.fallo)), String(nada.fallo));
  });

  await group('BE-183 — el hijo recibe el env que se le pasa', () => {
    // Un env aparte: si la marca estuviera en el process.env del test, un correrPuerta sin `env` también la vería.
    const env = { ...process.env, BE183_MARCA: 'marca-be183' };
    const r = correrPuerta(node('process.stdout.write(String(process.env.BE183_MARCA))'), { cwd: RAIZ, env });
    check('la salida trae la marca', r.salida === 'marca-be183', r.salida);
    check('el test no la tiene en su propio entorno', !('BE183_MARCA' in process.env));
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
