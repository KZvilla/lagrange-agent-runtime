/**
 * FEAT-283 — `agy_motores_en_agy` (plan, review y audit por Go dentro de agy) en Ajustes: el archivo, su versión y la API v2.
 * Apagada de fábrica: en el archivo solo queda `true`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const ajustes = require('../mcp-server/lib/ajustes.js');
const general = require('../mcp-server/lib/ajustes-general.js');

const importar = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const K = 'agy_motores_en_agy';

async function main() {
  const v2 = await importar('telegram-bridge/web/v2/ajustes.js');
  const { crearNucleoWeb } = await importar('telegram-bridge/web/nucleo.js');
  const lect = await importar('telegram-bridge/web/v2/lecturas.js');
  const mut = await importar('telegram-bridge/web/v2/mutaciones.js');
  const { RECORTE } = await importar('telegram-bridge/tareas.js');

  await group('El archivo', () => {
    check('prenderla guarda true', general.aplicarGeneral({}, { [K]: true })[K] === true);
    check('false o null la sacan del archivo', [false, null].every((x) => !(K in general.aplicarGeneral({ [K]: true }, { [K]: x }))));
    check('sin la clave en el pedido, queda como estaba', general.aplicarGeneral({ [K]: true }, { effort: 'high' })[K] === true);
    for (const raro of ['si', 1, [], {}]) {
      let tiro = null;
      try { general.aplicarGeneral({}, { [K]: raro }); } catch (e) { tiro = e; }
      check(`${JSON.stringify(raro)}: error de ajuste`, tiro && tiro.campo === `general.${K}`);
    }
    const l = general.leerGeneral({ [K]: 'si' });
    check('mal en el archivo: null, con aviso', l.general[K] === null && l.avisos.some((a) => a.includes(K)));
    check('bien en el archivo: sin aviso', [true, false].every((x) => { const b = general.leerGeneral({ [K]: x }); return b.general[K] === x && !b.avisos.length; }));
  });

  await group('La API v2', async () => {
    check('la vista la manda siempre: null si no vino', v2.ajustesV2({ general: {} }).general[K] === null && [true, false].every((x) => v2.ajustesV2({ general: { [K]: x } }).general[K] === x));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat283-'));
    const archivo = path.join(home, '.claude', 'antigravity.json');
    fs.mkdirSync(path.dirname(archivo));
    fs.writeFileSync(archivo, JSON.stringify({ x_otra: 1 }));
    const leer = () => JSON.parse(fs.readFileSync(archivo, 'utf8'));
    // Lo que lee el servidor que corre dentro de agy, con este mismo archivo como configuración global.
    const rige = () => {
      const guion = `process.stdout.write(String(require(${JSON.stringify(path.join(__dirname, '..', 'mcp-server', 'lib', 'config.js'))}).loadConfig(${JSON.stringify(path.join(home, 'proyecto'))}).agyMotoresEnAgy))`;
      return spawnSync(process.execPath, ['-e', guion], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } }).stdout;
    };
    try {
      const nucleo = crearNucleoWeb({
        bot: { almasDisponibles: () => [] }, almas: {}, workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}),
        ajustes: {
          leer: () => ajustes.leerAjustes({ homeDir: home }),
          guardar: (cuerpo, opciones) => ajustes.guardarAjustes(cuerpo, { ...opciones, homeDir: home }),
          pisadoPorProyecto: () => [], entorno: () => ({})
        }
      });
      const tabla = [
        ...lect.rutasLecturaV2({ nucleo, estadoDeCarriles: () => [], recorte: RECORTE, arranque: 'arr' }),
        ...mut.rutasMutacionV2({ nucleo, cola: {}, ctx: { chat: { id: 'web:terminal' } }, registro: { obtener: () => null }, idem: null, almacen: { publicar: () => {} }, recorte: RECORTE })
      ];
      const llamar = (metodo, cuerpo = {}) => tabla.find((x) => x.metodo === metodo && x.patron.test('/api/v2/ajustes')).fn({ p: [], cuerpo, url: new URL('http://x/api/v2/ajustes') });
      const get = () => llamar('GET');
      const guardar = (g) => llamar('POST', { general: g });
      const v = await get();
      check('el GET la trae aunque no esté en el archivo', K in v.general && v.general[K] === null);
      const r = await guardar({ versionSeccion: v.versiones.general, [K]: true });
      const d = await get();
      check('guardar la prende y no toca lo demás', r.ok && leer()[K] === true && leer().x_otra === 1 && d.general[K] === true, JSON.stringify(r).slice(0, 200));
      check('y es lo que rige dentro de agy', rige() === 'true', rige());
      check('la versión de la sección cambia con ella', d.versiones.general !== v.versiones.general);
      const viejo = await guardar({ versionSeccion: v.versiones.general, [K]: null });
      check('con la versión vieja: 409, sin escribir', viejo.codigo === 409 && viejo.conflictos.join() === 'general' && leer()[K] === true);
      const malo = await guardar({ versionSeccion: d.versiones.general, [K]: 'si' });
      check('otro valor: 400 con su campo, sin escribir', malo.codigo === 400 && malo.campo === `general.${K}` && leer()[K] === true, JSON.stringify(malo).slice(0, 200));
      const otra = await guardar({ versionSeccion: d.versiones.general, effort: 'high' });
      check('guardar otra clave no la toca', otra.ok && leer()[K] === true && leer().effort === 'high');
      const apaga = await guardar({ versionSeccion: (await get()).versiones.general, [K]: null });
      check('apagarla la saca del archivo, y deja de regir', apaga.ok && !(K in leer()) && rige() === 'false', rige());
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
