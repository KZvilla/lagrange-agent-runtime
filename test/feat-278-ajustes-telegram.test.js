/**
 * FEAT-278 — `telegram_enriquecido` (títulos y tablas de Telegram) en Ajustes: el archivo, su versión y la API v2.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const ajustes = require('../mcp-server/lib/ajustes.js');
const general = require('../mcp-server/lib/ajustes-general.js');

const importar = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const K = 'telegram_enriquecido';

async function main() {
  const v2 = await importar('telegram-bridge/web/v2/ajustes.js');
  const { crearNucleoWeb } = await importar('telegram-bridge/web/nucleo.js');
  const lect = await importar('telegram-bridge/web/v2/lecturas.js');
  const mut = await importar('telegram-bridge/web/v2/mutaciones.js');
  const { RECORTE } = await importar('telegram-bridge/tareas.js');

  await group('El archivo', () => {
    check('apagarla guarda false', general.aplicarGeneral({}, { [K]: false })[K] === false);
    check('true o null la sacan del archivo', [true, null].every((x) => !(K in general.aplicarGeneral({ [K]: false }, { [K]: x }))));
    check('sin la clave en el pedido, queda como estaba', general.aplicarGeneral({ [K]: false }, { effort: 'high' })[K] === false);
    for (const raro of ['no', 0, [], {}]) {
      let tiro = null;
      try { general.aplicarGeneral({}, { [K]: raro }); } catch (e) { tiro = e; }
      check(`${JSON.stringify(raro)}: error de ajuste`, tiro && tiro.campo === `general.${K}`);
    }
    const l = general.leerGeneral({ [K]: 'no' });
    check('mal en el archivo: null, con aviso', l.general[K] === null && l.avisos.some((a) => a.includes(K)));
    check('bien en el archivo: sin aviso', [true, false].every((x) => { const b = general.leerGeneral({ [K]: x }); return b.general[K] === x && !b.avisos.length; }));
  });

  await group('La API v2', async () => {
    check('la vista la manda siempre: null si no vino', v2.ajustesV2({ general: {} }).general[K] === null && [true, false].every((x) => v2.ajustesV2({ general: { [K]: x } }).general[K] === x));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat278-'));
    const archivo = path.join(home, '.claude', 'antigravity.json');
    fs.mkdirSync(path.dirname(archivo));
    fs.writeFileSync(archivo, JSON.stringify({ x_otra: 1 }));
    const leer = () => JSON.parse(fs.readFileSync(archivo, 'utf8'));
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
      const r = await guardar({ versionSeccion: v.versiones.general, [K]: false });
      const d = await get();
      check('guardar la apaga y no toca lo demás', r.ok && leer()[K] === false && leer().x_otra === 1 && d.general[K] === false, JSON.stringify(r).slice(0, 200));
      check('la versión de la sección cambia con ella', d.versiones.general !== v.versiones.general);
      const viejo = await guardar({ versionSeccion: v.versiones.general, [K]: null });
      check('con la versión vieja: 409, sin escribir', viejo.codigo === 409 && viejo.conflictos.join() === 'general' && leer()[K] === false);
      const malo = await guardar({ versionSeccion: d.versiones.general, [K]: 'no' });
      check('otro valor: 400 con su campo, sin escribir', malo.codigo === 400 && malo.campo === `general.${K}` && leer()[K] === false, JSON.stringify(malo).slice(0, 200));
      const otra = await guardar({ versionSeccion: d.versiones.general, effort: 'high' });
      check('guardar otra clave no la toca', otra.ok && leer()[K] === false && leer().effort === 'high');
      const prende = await guardar({ versionSeccion: (await get()).versiones.general, [K]: null });
      check('prenderla la saca del archivo', prende.ok && !(K in leer()));
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
