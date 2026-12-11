/**
 * BE-185 — El retiro del contenedor de agy y de los lotes confinados (3.0.0).
 *
 * El contenedor reinyectaba el token OAuth de agy, lo que choca con la cláusula 6(a) de los términos de Antigravity.
 * Este test fija que no vuelva por la puerta de atrás:
 *   - el servidor no publica `batch` ni define `agy_lote`;
 *   - en los archivos que sigue git de `mcp-server/`, `hooks/` y `telegram-bridge/` no quedan `wsl -e docker`,
 *     `iron-proxy` ni un `require` de `lotes/` (solo los que sigue git: el `daemon.log` ignorado tiene líneas viejas);
 *   - los archivos que se borraron no existen;
 *   - agy se resuelve en el host, y un `isolation` que no sea "host" da un error claro;
 *   - `readonly_isolation` se rechaza al escribir (`set_config` y el PUT de v2) y se ignora al leer;
 *   - `background_toasts` filtra `lotes` al leer y lo sigue rechazando al escribir.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const { startServer } = require('./lib/mcp-client');

const RAIZ = path.join(__dirname, '..');

async function main() {
  await group('el servidor no publica batch', async () => {
    const server = startServer({});
    let nombres = [];
    try {
      await server.initialize();
      nombres = (((await server.listTools()).result || {}).tools || []).map((t) => t.name);
    } finally {
      await server.stop();
    }
    check('tools/list responde', nombres.length > 5, `${nombres.length} tools`);
    check('sin batch', !nombres.includes('batch'));
    check('sin agy_lote', !nombres.includes('agy_lote'));
    const indice = fs.readFileSync(path.join(RAIZ, 'mcp-server', 'index.js'), 'utf8');
    check('index.js no define agy_lote', !/name:\s*'agy_lote'/.test(indice) && !/case\s+'agy_lote'/.test(indice));
    const planes = ['plan', 'review', 'audit'];
    const sinIsolation = await (async () => {
      const s = startServer({});
      try {
        await s.initialize();
        const tools = (((await s.listTools()).result || {}).tools || []);
        return planes.every((n) => { const t = tools.find((x) => x.name === n); return t && !('isolation' in ((t.inputSchema || {}).properties || {})); });
      } finally { await s.stop(); }
    })();
    check('plan, review y audit no declaran isolation', sinIsolation);
  });

  await group('nada del contenedor en lo que sigue git', () => {
    const archivos = execFileSync('git', ['ls-files', 'mcp-server', 'hooks', 'telegram-bridge'], { cwd: RAIZ, encoding: 'utf8' })
      .split('\n').filter((f) => /\.(c?js|mjs|ts|tsx)$/.test(f) && !f.includes('/vendor/'));
    check('hay archivos que revisar', archivos.length > 100, String(archivos.length));
    const malos = [];
    for (const f of archivos) {
      let s;
      try { s = fs.readFileSync(path.join(RAIZ, f), 'utf8'); } catch { continue; }
      if (/wsl -e docker/.test(s)) malos.push(`${f}: wsl -e docker`);
      if (/iron-proxy/.test(s)) malos.push(`${f}: iron-proxy`);
      if (/require(Cjs)?\(\s*['"][^'"]*\/lotes\//.test(s)) malos.push(`${f}: require de lotes/`);
    }
    check('sin wsl -e docker, iron-proxy ni require de lotes/', malos.length === 0, malos.slice(0, 10).join(' | '));
  });

  await group('los archivos retirados no existen', () => {
    for (const rel of ['mcp-server/lotes', 'scripts/lotes.mjs', 'commands/integrar-lote.md', 'telegram-bridge/web/harness.js',
      'telegram-bridge/web/public/ui/lote-acciones.js', 'telegram-bridge/web/public/ui/vista-tuberias.js', 'telegram-bridge/web/public/ui/harness-acciones.js']) {
      check(`${rel} no existe`, !fs.existsSync(path.join(RAIZ, rel)));
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8'));
    check('sin el script npm run lotes', !(pkg.scripts && pkg.scripts.lotes));
    check('lo compartido sigue en lib/', ['instantanea.js', 'copia.js', 'veredicto.js'].every((f) => fs.existsSync(path.join(RAIZ, 'mcp-server', 'lib', f))));
  });

  await group('agy en el host (aislamiento.js)', async () => {
    const { prepararAislamiento, AVISO_HOST_AGY } = require('../mcp-server/motores/aislamiento.js');
    const motores = require('../mcp-server/motores/index.js');
    const agy = motores.motorPorId('antigravity');
    check('capacidades: agy sin contenedor', agy.capacidades.contenedor === false);
    const sin = await prepararAislamiento(agy, { rol: 'audit', denyPaths: ['.env'] });
    check('sin isolation: host', sin.ok === true && sin.modo === 'host' && sin.denyPaths[0] === '.env');
    check('el aviso es un texto (el pie no dice «null»)', typeof sin.aviso === 'string' && sin.aviso === AVISO_HOST_AGY);
    const host = await prepararAislamiento(agy, { rol: 'plan', isolation: 'host' });
    check('isolation "host": host', host.ok === true && host.modo === 'host');
    const cont = await prepararAislamiento(agy, { rol: 'review', isolation: 'container' });
    check('isolation "container": error claro', cont.ok === false && cont.codigo === 'aislamiento' && /se retiró en 3\.0\.0/.test(cont.motivo));
    const auto = await prepararAislamiento(agy, { rol: 'review', isolation: 'auto' });
    check('isolation "auto": también error', auto.ok === false && /isolation "auto"/.test(auto.motivo));
    // Los motores de API no cambian: la instantánea, y un isolation pedido se rechaza como antes.
    const go = motores.motorPorId('opencode-go');
    const api = await prepararAislamiento(go, { rol: 'audit' });
    check('opencode-go sigue en la instantánea', api.ok === true && api.modo === 'instantanea');
  });

  await group('background_toasts: se filtra al leer, se rechaza al escribir', () => {
    const { tiposAvisosFondo, TIPOS_AVISOS_FONDO } = require('../mcp-server/lib/config.js');
    check('lotes ya no es un tipo', !TIPOS_AVISOS_FONDO.includes('lotes'));
    check('leer "cuota,lotes,fanout" da ["cuota"] (BE-192: fanout también se retiró)', JSON.stringify(tiposAvisosFondo('cuota,lotes,fanout', { filtrar: true })) === '["cuota"]');
    check('leer ["lotes"] da [] (vale como none)', JSON.stringify(tiposAvisosFondo(['lotes'], { filtrar: true })) === '[]');
    check('escribir "lotes" sigue siendo inválido', tiposAvisosFondo('lotes') === null);
    check('escribir "cuota,mensaje" (mal escrito) sigue siendo inválido', tiposAvisosFondo('cuota,mensaje') === null);
    const { leerGeneral, aplicarGeneral } = require('../mcp-server/lib/ajustes-general.js');
    const { general, avisos } = leerGeneral({ background_toasts: 'cuota,fanout,lotes', readonly_isolation: 'container' });
    check('Ajustes lee la lista filtrada', JSON.stringify(general.background_toasts) === '["cuota"]', JSON.stringify(general.background_toasts));
    check('Ajustes no expone readonly_isolation', !('readonly_isolation' in general));
    check('sin avisos por la clave vieja', !avisos.some((a) => /readonly_isolation/.test(a)));
    let error = null;
    try { aplicarGeneral({}, { readonly_isolation: 'host' }); } catch (e) { error = e; }
    check('Ajustes rechaza escribir readonly_isolation', error && /se retiró en 3\.0\.0/.test(error.message) && error.campo === 'general.readonly_isolation', error && error.message);
    let error2 = null;
    try { aplicarGeneral({}, { background_toasts: 'lotes' }); } catch (e) { error2 = e; }
    check('Ajustes rechaza escribir background_toasts "lotes"', Boolean(error2));
  });

  await group('loadConfig ignora readonly_isolation y filtra lotes', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'be185-cfg-'));
    try {
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ readonly_isolation: 'container', background_toasts: 'fanout,lotes,cuota' }));
      const viejo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
      process.env.HOME = home; process.env.USERPROFILE = home;
      try {
        delete require.cache[require.resolve('../mcp-server/lib/config.js')];
        const { loadConfig } = require('../mcp-server/lib/config.js');
        const c = loadConfig(home);
        check('sin readonlyIsolation', c.readonlyIsolation === undefined);
        check('background_toasts filtrado', JSON.stringify(c.backgroundToasts) === '["cuota"]', JSON.stringify(c.backgroundToasts));
      } finally {
        for (const [k, v] of Object.entries(viejo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  await group('set_config rechaza readonly_isolation y background_toasts "lotes"', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'be185-set-'));
    const server = startServer({ cwd: home, env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: null } });
    try {
      await server.initialize();
      const texto = (r) => (((r.result || {}).content || [])[0] || {}).text || '';
      let r = await server.callTool('set_config', { readonly_isolation: 'host' });
      check('readonly_isolation: error', r.result && r.result.isError === true && /se retiró en 3\.0\.0/.test(texto(r)), texto(r));
      r = await server.callTool('set_config', { background_toasts: 'lotes' });
      check('background_toasts "lotes": error', r.result && r.result.isError === true && /se retiró en 3\.0\.0/.test(texto(r)), texto(r));
      r = await server.callTool('set_config', { background_toasts: 'cuota,fanout' });
      check('BE-192: background_toasts con "fanout": se retiró en 4.0.0', r.result && r.result.isError === true && /se retiró en 4\.0\.0/.test(texto(r)), texto(r));
      r = await server.callTool('set_config', { background_toasts: 'mensajes,cuota' });
      check('background_toasts válido: se guarda', r.result && !r.result.isError, texto(r));
      // Auditoría f9ad11 (F1) — `status` interpolaba el módulo del contenedor ya borrado y respondía -32603.
      r = await server.callTool('status', {});
      check('status responde sin error', !r.error && r.result && !r.result.isError, JSON.stringify(r.error || texto(r)).slice(0, 300));
      check('status: sin la línea del aislamiento', !/Read-only isolation/.test(texto(r)), texto(r).slice(0, 600));
      check('status: la del snapshot sigue', /Snapshot mode: /.test(texto(r)), texto(r).slice(0, 600));
    } finally {
      await server.stop();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  await group('el PUT de v2 rechaza readonly_isolation', async () => {
    const { validarPedidoV2 } = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'web', 'v2', 'ajustes.js')).href);
    const r = validarPedidoV2({ general: { versionSeccion: 'g1', readonly_isolation: 'host' } });
    check('400 con el motivo', r && r.codigo === 400 && /se retiró en 3\.0\.0/.test(r.error || ''), JSON.stringify(r));
    const ok = validarPedidoV2({ general: { versionSeccion: 'g1', effort: 'low' } });
    for (const general of [{ orquestacion_modo: 'pedir' }, { fanout_control: true }]) {
      const q = validarPedidoV2({ general: { versionSeccion: 'g1', ...general } });
      check(`BE-192: ${Object.keys(general)[0]} → 400 con el motivo`, q && q.codigo === 400 && /se retiró en 4\.0\.0/.test(q.error || ''), JSON.stringify(q));
    }
    check('lo demás pasa', !ok || ok.ok !== false, JSON.stringify(ok));
  });
}

main().then(() => report()).catch((err) => { console.error(err); process.exit(1); });
