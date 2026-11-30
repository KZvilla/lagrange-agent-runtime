/**
 * BE-183 -- La guarda de BE-182 para las suites que no usan lib/assert.js.
 *
 * `terminar(promesa)` (lib/cierre.js) hace que una suite asincronica cuyo bucle
 * se vacia con una promesa sin resolver salga en 1, en lugar de 0. Y una guarda
 * de texto obliga a toda suite nueva con `await` o `.then(` a usar lib/assert o
 * terminar(): si no, el agujero se vuelve a abrir sin que nadie se entere.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check, group, report } = require('./lib/assert');

const CIERRE = path.join(__dirname, 'lib', 'cierre.js');
const AVISO = '[cierre] La suite terminó sin llegar a su final';

function correr(cuerpo) {
  const codigo = `const { terminar } = require(${JSON.stringify(CIERRE)}); ${cuerpo}`;
  return spawnSync(process.execPath, ['-e', codigo], { encoding: 'utf8', timeout: 30000 });
}

const avisos = (r) => r.stdout.split(AVISO).length - 1;

/**
 * Las suites de `dir` con `await` o `.then(` que no cargan lib/assert ni
 * llaman a terminar() de lib/cierre. `terminar(` tiene que ser una funcion y
 * no un metodo: el proyecto ya tiene `escritor.terminar()` y `orq.terminar(id)`
 * (F8 de la ronda 2 del plan). Y cargar lib/cierre no alcanza: su beforeExit se
 * registra recien al llamar a terminar() (F2 de la ronda 1).
 */
function suitesSinCierre(dir) {
  return fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort().filter((f) => {
    const texto = fs.readFileSync(path.join(dir, f), 'utf8');
    if (!/\bawait\b/.test(texto) && !/\.then\(/.test(texto)) return false;
    if (/require\(\s*['"]\.\/lib\/assert(\.js)?['"]\s*\)/.test(texto)) return false;
    const cargaCierre = /require\(\s*['"]\.\/lib\/cierre(\.js)?['"]\s*\)/.test(texto);
    return !(cargaCierre && /(?<![\w.$])terminar\(/.test(texto));
  });
}

async function main() {
  await group('BE-183 — terminar(): una promesa colgada no pasa', () => {
    const colgada = correr('terminar(new Promise(() => {}));');
    check('una promesa colgada sale distinto de cero', colgada.status !== 0 && colgada.status !== null, String(colgada.status));
    check('y avisa', avisos(colgada) === 1, colgada.stdout);
  });

  await group('BE-183 — terminar(): sin falsos positivos', () => {
    const bien = correr('terminar(Promise.resolve());');
    check('una promesa que resuelve sale en 0', bien.status === 0, String(bien.status));
    check('y no avisa', avisos(bien) === 0, bien.stdout);

    const mal = correr(`terminar(Promise.reject(new Error('boom')));`);
    check('una promesa rechazada sale en 1', mal.status === 1, String(mal.status));
    check('e imprime el error', mal.stderr.includes('boom'), mal.stderr);
    check('sin el aviso de promesa sin resolver', avisos(mal) === 0, mal.stdout);

    // El camino de las opencode-*: process.exit() explícito no dispara beforeExit.
    const salida = correr('terminar(new Promise(() => {})); setTimeout(() => process.exit(0), 1);');
    check('process.exit(0) explícito sale en 0', salida.status === 0, String(salida.status));
    check('y no avisa', avisos(salida) === 0, salida.stdout);
  });

  await group('BE-183 — terminar(): avisa una sola vez', () => {
    // Un beforeExit propio que rearma el bucle una vez: el aviso no se repite.
    const rearma = correr('let n = 0; process.on(\'beforeExit\', () => { if (n++ < 1) setTimeout(() => {}, 1); }); terminar(new Promise(() => {}));');
    check('con el bucle rearmado, un solo aviso', avisos(rearma) === 1, rearma.stdout);
    check('y sale distinto de cero', rearma.status !== 0 && rearma.status !== null, String(rearma.status));
  });

  await group('BE-183 — la guarda sobre test/', () => {
    const sueltas = suitesSinCierre(__dirname);
    check('ninguna suite asincrónica queda sin lib/assert ni terminar()', sueltas.length === 0, sueltas.join(', '));
  });

  await group('BE-183 — la guarda marca lo que tiene que marcar', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-be183-guarda-'));
    try {
      const suites = {
        '1-await.test.js': '(async () => { await 1; })();',
        '2-then.test.js': 'Promise.resolve().then(() => {});',
        '3-require.test.js': `const { terminar } = require('./lib/cierre');\n(async () => { await 1; })();`,
        '4-bien.test.js': `const { terminar } = require('./lib/cierre');\nasync function main() { await 1; }\nterminar(main());`,
        '5-metodo.test.js': '(async () => { await 1; escritor.terminar(); })();',
        '6-sincronica.test.js': `const assert = require('node:assert');\nassert.equal(1, 1);`,
        '7-assert.test.js': `const { check, report } = require('./lib/assert');\n(async () => { await 1; check('x', true); report(); })();`,
        '8-require-metodo.test.js': `const { terminar } = require('./lib/cierre');\n(async () => { await 1; escritor.terminar(); })();`,
        '9-propia.test.js': 'function terminar(p) { return p; }\nterminar((async () => { await 1; })());',
      };
      for (const [f, texto] of Object.entries(suites)) fs.writeFileSync(path.join(dir, f), texto);
      const marcadas = suitesSinCierre(dir);
      check('marca la suite con await y sin terminar()', marcadas.includes('1-await.test.js'), marcadas.join(', '));
      check('marca la suite con solo .then( (F3)', marcadas.includes('2-then.test.js'), marcadas.join(', '));
      check('marca la que carga lib/cierre sin llamar a terminar() (F2)', marcadas.includes('3-require.test.js'), marcadas.join(', '));
      check('marca la que solo llama a un método .terminar() (F8)', marcadas.includes('5-metodo.test.js'), marcadas.join(', '));
      check('marca la que carga lib/cierre pero solo llama a un método .terminar()', marcadas.includes('8-require-metodo.test.js'), marcadas.join(', '));
      check('marca la que llama a una terminar() propia, sin lib/cierre', marcadas.includes('9-propia.test.js'), marcadas.join(', '));
      check('no marca la que carga lib/cierre y llama a terminar()', !marcadas.includes('4-bien.test.js'), marcadas.join(', '));
      check('no marca una sincrónica', !marcadas.includes('6-sincronica.test.js'), marcadas.join(', '));
      check('no marca una que usa lib/assert', !marcadas.includes('7-assert.test.js'), marcadas.join(', '));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
