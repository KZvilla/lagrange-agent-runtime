/**
 * FEAT-135 — Lo que lee el mod para los avisos de fondo: `panel.js avisos`
 * (cuota, cuenta propia, tipos; BE-185: sin lotes) y la opción
 * `background_toasts` de la configuración.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, group, report } = require('./lib/assert');

const temporales = [];
process.on('exit', () => { for (const d of temporales) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

async function main() {
  await group('background_toasts: all, none, lista; lo demás no se entiende', () => {
    const { tiposAvisosFondo, TIPOS_AVISOS_FONDO } = require('../mcp-server/lib/config.js');
    check('all', JSON.stringify(tiposAvisosFondo('all')) === JSON.stringify(TIPOS_AVISOS_FONDO));
    check('none', JSON.stringify(tiposAvisosFondo('none')) === '[]');
    check('lista con espacios', JSON.stringify(tiposAvisosFondo('cuota, informes')) === '["cuota","informes"]');
    check('arreglo', JSON.stringify(tiposAvisosFondo(['mensajes'])) === '["mensajes"]');
    check('tipo desconocido', tiposAvisosFondo('cuota,telefono') === null);
    // BE-185 — `lotes` se retiró en 3.0.0: al escribir es desconocido; al leer se quita sin invalidar la lista.
    check('lotes al escribir: desconocido', tiposAvisosFondo('lotes, cuota') === null);
    // BE-192 — `fanout`, igual (4.0.0).
    check('fanout al escribir: desconocido; al leer: se quita', tiposAvisosFondo('fanout, cuota') === null && JSON.stringify(tiposAvisosFondo('fanout, cuota', { filtrar: true })) === '["cuota"]');
    check('lotes al leer: se quita', JSON.stringify(tiposAvisosFondo('lotes, cuota', { filtrar: true })) === '["cuota"]');
    check('otro desconocido al leer: sigue invalidando', tiposAvisosFondo('lotes,telefono', { filtrar: true }) === null);
    check('vacío, null, número', tiposAvisosFondo('') === null && tiposAvisosFondo(null) === null && tiposAvisosFondo(5) === null);
  });

  await group('background_toasts en antigravity.json del proyecto', () => {
    const { loadConfig, TIPOS_AVISOS_FONDO } = require('../mcp-server/lib/config.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat135-cfg-'));
    temporales.push(dir);
    fs.mkdirSync(path.join(dir, '.claude'));
    fs.writeFileSync(path.join(dir, '.claude', 'antigravity.json'), JSON.stringify({ background_toasts: 'cuota' }));
    const viejo = fs.mkdtempSync(path.join(os.tmpdir(), 'feat135-viejo-'));
    temporales.push(viejo);
    fs.mkdirSync(path.join(viejo, '.claude'));
    fs.writeFileSync(path.join(viejo, '.claude', 'antigravity.json'), JSON.stringify({ effort: 'high', orquestacion_modo: 'yolo', fanout_statusline: false, fanout_control: true, background_toasts: 'fanout,cuota' }));
    const c = loadConfig(viejo);
    check('BE-192: una config con lo retirado se lee y conserva lo demás', JSON.stringify(c.backgroundToasts) === '["cuota"]' && c.defaultEffort === 'high' && !('orquestacionModo' in c), JSON.stringify(c.backgroundToasts));
    check('el proyecto lo fija', JSON.stringify(loadConfig(dir).backgroundToasts) === '["cuota"]');
    fs.writeFileSync(path.join(dir, '.claude', 'antigravity.json'), JSON.stringify({ background_toasts: 'cualquiera' }));
    check('un valor roto no apaga nada', loadConfig(dir).backgroundToasts.length >= 1 && loadConfig(dir).backgroundToasts.length <= TIPOS_AVISOS_FONDO.length);
  });

  // BE-185 — `panel.js avisos` ya no lee lotes (se retiraron en 3.0.0): cuota, cuenta propia, tipos e informes.
  await group('panel.js avisos: sin lotes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat135-'));
    temporales.push(dir);
    const panel = require('../hooks/panel.js');
    const env = { ...process.env, TELEGRAM_BRIDGE_DATA_DIR: dir };
    check('ya no exporta lotesAviso', !('lotesAviso' in panel));
    const salida = await panel.main(['avisos', dir], env, { refrescar: async () => { throw new Error('no refresca'); } });
    check('las claves de siempre, sin lotes', ['cuota', 'propia', 'tipos'].every((k) => k in salida) && !('lotes' in salida), JSON.stringify(Object.keys(salida)));
    check('tipos es una lista', Array.isArray(salida.tipos));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
