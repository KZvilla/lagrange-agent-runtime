/**
 * FEAT-061 fase 2 — Las reglas de nombres prohibidos y el prefijo de seguridad de git (`lib/copia.js`).
 *
 * BE-185 — Sin la copia plana, la sincronización ni el commit seguro de los lotes confinados, que se retiraron en
 * 3.0.0 (auditoría de S1, F1). Las variantes que Windows NO deja crear en disco (`NUL`, un nombre con `:`, un punto
 * final) se prueban contra la función pura que decide, que es donde vive la regla.
 */
const { check, group, report } = require('./lib/assert.js');
const copia = require('../mcp-server/lib/copia.js');

async function main() {
await group('nombres prohibidos (la regla, sin tocar disco)', async () => {
  check('.git', copia.nombreProhibido('.git') === '.git');
  check('.Git (mayúsculas)', copia.nombreProhibido('.Git') === '.git');
  check('.git. (punto final)', copia.nombreProhibido('.git.') === '.git');
  check('".git " (espacio final)', copia.nombreProhibido('.git ') === '.git');
  check('GIT~1 (nombre corto 8.3)', !!copia.nombreProhibido('GIT~1'));
  check('archivo:oculto (ADS)', !!copia.nombreProhibido('archivo.txt:oculto'));
  check('NUL', !!copia.nombreProhibido('NUL'));
  check('nul.tar.gz (reservado con extensión)', !!copia.nombreProhibido('nul.tar.gz'));
  check('con.txt', !!copia.nombreProhibido('con.txt'));
  check('aux', !!copia.nombreProhibido('aux'));
  check('COM1', !!copia.nombreProhibido('COM1'));
  check('consola.txt NO es reservado', copia.nombreProhibido('consola.txt') === null);
  check('config.json pasa', copia.nombreProhibido('config.json') === null);
  check('.gitignore pasa (no es .git)', copia.nombreProhibido('.gitignore') === null);
  check('.git en un nivel intermedio se detecta', !!copia.rutaProhibida('src/.git/config'));
  check('.. se detecta', !!copia.rutaProhibida('../fuera.txt'));
  check('ruta normal pasa', copia.rutaProhibida('src/app/index.js') === null);
});

await group('prefijo de git', async () => {
  const pre = copia.prefijoGit('C:/repo', 'C:/hooks');
  check('lleva hooksPath', pre.join(' ').includes('core.hooksPath=C:/hooks'));
  check('apaga fsmonitor', pre.join(' ').includes('core.fsmonitor=false'));
  check('apaga el pager', pre.join(' ').includes('core.pager=cat'));
  check('apaga la firma', pre.join(' ').includes('commit.gpgsign=false'));
});

report();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
