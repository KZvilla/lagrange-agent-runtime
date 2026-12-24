/**
 * FEAT-270 y BE-213 — La terminal pide la respuesta en vivo, su ajuste, el plazo de la voz y «el mismo archivo» con `dev` 0.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const { mismoEnDisco } = require(path.join(RAIZ, 'mcp-server', 'lib', 'mismo-en-disco.js'));
const ajustes = require(path.join(RAIZ, 'mcp-server', 'lib', 'ajustes-general.js'));
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const importar = (r) => import(pathToFileURL(path.join(RAIZ, r)).href);

async function main() {
  await group('BE-213: el mismo archivo, aunque `dev` venga en 0', () => {
    const st = (ino, dev) => ({ ino: BigInt(ino), dev: BigInt(dev) });
    check('iguales', mismoEnDisco(st(5, 9), st(5, 9)));
    check('un `dev` en 0 no cuenta, de los dos lados', mismoEnDisco(st(5, 0), st(5, 9)) && mismoEnDisco(st(5, 9), st(5, 0)) && mismoEnDisco(st(5, 0), st(5, 0)));
    check('otro disco', !mismoEnDisco(st(5, 8), st(5, 9)));
    check('otro archivo, también con `dev` en 0', !mismoEnDisco(st(6, 9), st(5, 9)) && !mismoEnDisco(st(6, 0), st(5, 9)));
    // Los dos dan el mismo `number`: con números, uno pasaba por el otro.
    const a = 19421773393089004n, b = 19421773393089005n;
    check('dos `ino` que solo difieren en los bits bajos', Number(a) === Number(b) && !mismoEnDisco({ ino: a, dev: 0n }, { ino: b, dev: 0n }));
    let error = null;
    try { mismoEnDisco({ ino: 5, dev: 0 }, { ino: 5, dev: 0 }); } catch (e) { error = e; }
    check('con números no compara: es un error', error instanceof TypeError);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be213-'));
    try {
      const f = path.join(dir, 'a'), g = path.join(dir, 'b');
      fs.writeFileSync(f, 'a'); fs.writeFileSync(g, 'b');
      const fd = fs.openSync(f, 'r');
      try {
        const abierto = fs.fstatSync(fd, { bigint: true });
        check('un archivo de verdad es el mismo por la ruta y por el descriptor', mismoEnDisco(abierto, fs.lstatSync(f, { bigint: true })));
        check('y otro no', !mismoEnDisco(abierto, fs.lstatSync(g, { bigint: true })));
      } finally { fs.closeSync(fd); }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await group('El ajuste `almas_en_vivo`', async () => {
    check('apagarlo guarda false', ajustes.aplicarGeneral({}, { almas_en_vivo: false }).almas_en_vivo === false);
    check('prenderlo borra la clave', !('almas_en_vivo' in ajustes.aplicarGeneral({ almas_en_vivo: false }, { almas_en_vivo: true })) && !('almas_en_vivo' in ajustes.aplicarGeneral({ almas_en_vivo: false }, { almas_en_vivo: null })));
    let error = null;
    try { ajustes.aplicarGeneral({}, { almas_en_vivo: 'sí' }); } catch (e) { error = e; }
    check('un valor raro se rechaza con su campo', error && error.campo === 'general.almas_en_vivo', error && JSON.stringify(error));
    const l = ajustes.leerGeneral({ almas_en_vivo: 'no' });
    check('leer uno raro: null y aviso', l.general.almas_en_vivo === null && l.avisos.some((a) => a.includes('almas_en_vivo')));
    const v2 = await importar('telegram-bridge/web/v2/ajustes.js');
    check('la v2 lo muestra, y null si no vino', v2.ajustesV2({ general: { almas_en_vivo: false } }).general.almas_en_vivo === false && v2.ajustesV2({ general: {} }).general.almas_en_vivo === null);
  });

  await group('La terminal lo pide en cada turno', async () => {
    const fuente = leer('telegram-bridge/web/v2/mutaciones.js');
    check('`enVivo` va solo en el turno de texto', (fuente.match(/enVivo: true/g) || []).length === 1);
    const bot = await importar('telegram-bridge/bot.js');
    check('la capacidad está', bot.capacidadesV2().capacidades.enVivo === true);
    const contrato = JSON.parse(leer('telegram-bridge/web/contrato-v2.json'));
    check('y en el contrato', JSON.stringify(contrato).includes('"enVivo":{"type":"boolean"'));
  });

  await group('El plazo de la voz cubre cargar, la muestra y generar', async () => {
    const bot = await importar('telegram-bridge/bot.js');
    const { PLAZO_CARGA_OMNI_MS: carga, PLAZO_MUESTRA_OMNI_MS: muestra } = require(path.join(RAIZ, 'mcp-server', 'voicebox-server.js'));
    const generar = require(path.join(RAIZ, 'mcp-server', 'omnivoice.js')).TIMEOUT_GENERAR_MS;
    check('380 s, más que las tres juntas', bot.LIMITE_SINTESIS_MS === 380000 && carga === 180000 && muestra === 90000 && bot.LIMITE_SINTESIS_MS > carga + muestra + generar, `${carga} + ${muestra} + ${generar}`);
  });

  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
