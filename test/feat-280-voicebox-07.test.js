/**
 * FEAT-280 — El carácter y los efectos de una voz con Voicebox 0.5, 0.6 y 0.7:
 *
 *   - las versiones que se escriben y las que quedan en solo lectura, con su texto;
 *   - una voz diseñada a la que Voicebox 0.7 le pone su motor: guarda, y no tapa ningún otro cambio;
 *   - `escribible` en `perfilesAjustes` y en `GET /api/v2/voz/perfiles`.
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const LIB = path.join(RAIZ, 'mcp-server', 'lib');
const ajustes = require(path.join(LIB, 'ajustes.js'));
const caracter = require(path.join(LIB, 'caracter-voz.js'));
const efectos = require(path.join(LIB, 'efectos-voz.js'));

const DISENO = 'qwen_voice_design';
const PRESETS = [{ id: 'p-radio', name: 'Radio', description: 'Como por radio.', effects_chain: [{ type: 'highpass', enabled: true, params: { cutoff_frequency_hz: 300 } }] }];

/**
 * Un Voicebox falso con el PUT de perfiles de la 0.7.3 (`backend/services/profiles.py`): escribe los cinco campos y, en una
 * voz diseñada sin el motor de diseño, se lo pone. `alPut(p, n)` cambia algo más en el PUT número `n`.
 */
function voicebox07({ version = '0.7.3', perfil, alPut = null } = {}) {
  const p = { ...perfil };
  const puts = [];
  const resp = (status, cuerpo) => ({ status, body: JSON.stringify(cuerpo) });
  const pedir = async (url, { method = 'GET', body = null } = {}) => {
    const ruta = new URL(url).pathname;
    if (ruta === '/') return resp(200, version === null ? { message: 'voicebox API' } : { message: 'voicebox API', version });
    if (ruta === '/health') return resp(200, { status: 'healthy' });
    if (ruta === '/effects/presets') return resp(200, PRESETS);
    if (ruta === '/profiles') return resp(200, [p]);
    if (method === 'GET') return resp(200, { ...p, sample_count: 0, generation_count: 0 });
    puts.push({ ruta, body });
    p.updated_at = `t${puts.length}`;
    if (ruta.endsWith('/effects')) { p.effects_chain = body.effects_chain; return resp(200, p); }
    for (const k of ['name', 'description', 'language', 'personality']) p[k] = body[k] ?? null;
    if (body.default_engine !== null && body.default_engine !== undefined) p.default_engine = body.default_engine || null;
    if (p.voice_type === 'designed' && p.default_engine !== DISENO) p.default_engine = DISENO;
    if (alPut) alPut(p, puts.length);
    return resp(200, p);
  };
  return { pedir, puts, p };
}

const VOZ = (extra = {}) => ({
  id: 'id-1', name: 'Marie', description: 'Suave.', language: 'es', avatar_path: null, effects_chain: null, voice_type: 'cloned',
  preset_engine: null, preset_voice_id: null, design_prompt: null, default_engine: 'omnivoice', personality: 'Cálida.',
  generation_count: 3, sample_count: 1, created_at: 'c', updated_at: 't0', ...extra
});
const DISENADA = (extra = {}) => VOZ({ voice_type: 'designed', design_prompt: 'Una voz grave.', default_engine: null, sample_count: 0, ...extra });

const deps = (vb) => ({ url: 'http://vb', pedir: vb.pedir, guardarCache: () => {}, log: () => {} });
const guardar = (vb, voz) => caracter.guardarCaracter({ nombre: 'Marie', description: 'Nueva.', personality: 'Otra.', base: caracter.baseDe(voz) }, deps(vb));

async function main() {
  await group('las versiones que se escriben', async () => {
    for (const version of ['0.5.0', '0.6.1', '0.7.0', '0.7.3', '0.7.12']) {
      const vb = voicebox07({ version, perfil: VOZ() });
      const c = await guardar(vb, VOZ());
      check(`${version}: guarda el carácter`, c.ok === true && vb.p.description === 'Nueva.' && vb.p.default_engine === 'omnivoice', JSON.stringify(c));
      const e = await efectos.guardarEfectos({ nombre: 'Marie', preset: 'p-radio', base: efectos.huellaDe(null) }, deps(vb));
      check(`${version}: guarda los efectos`, e.ok === true && e.perfil.efectos.preset === 'p-radio', JSON.stringify(e));
    }
    for (const version of ['0.4.5', '0.8.0', '0.7', '0.7.3-rc1', '1.7.3', '0.70.1', '10.7.3']) {
      const vb = voicebox07({ version, perfil: VOZ() });
      const c = await guardar(vb, VOZ());
      const e = await efectos.guardarEfectos({ nombre: 'Marie', preset: 'p-radio', base: efectos.huellaDe(null) }, deps(vb));
      check(`${version}: 503 y nada escrito`, c.codigo === 503 && c.motivo === 'version' && e.codigo === 503 && e.motivo === 'version' && vb.puts.length === 0, JSON.stringify([c, e]));
      check(`${version}: el texto nombra las comprobadas`, c.error === `Voicebox ${version}: el carácter se edita con Voicebox 0.5, 0.6 o 0.7.`
        && e.error === `Voicebox ${version}: los efectos se editan con Voicebox 0.5, 0.6 o 0.7.`, JSON.stringify([c.error, e.error]));
    }
    const sin = await guardar(voicebox07({ version: null, perfil: VOZ() }), VOZ());
    check('sin versión: 503', sin.codigo === 503 && sin.motivo === 'version' && /No se pudo saber/.test(sin.error), JSON.stringify(sin));
  });

  await group('una voz diseñada y el motor que le pone Voicebox 0.7', async () => {
    for (const motor of [null, 'qwen']) {
      const voz = DISENADA({ default_engine: motor });
      const vb = voicebox07({ perfil: voz });
      const r = await guardar(vb, voz);
      check(`con motor ${motor}: guarda en un solo PUT`, r.ok === true && vb.puts.length === 1 && vb.p.description === 'Nueva.' && vb.p.personality === 'Otra.', JSON.stringify(r));
      check(`con motor ${motor}: la respuesta trae el motor nuevo, también en la base`, r.perfil?.motor === DISENO && r.perfil?.base.default_engine === DISENO, JSON.stringify(r.perfil));
      check(`con motor ${motor}: el PUT no manda design_prompt y queda el que estaba`, !('design_prompt' in vb.puts[0].body) && vb.p.design_prompt === 'Una voz grave.');
    }

    // Ese cambio y otro que sí es ajeno: se restaura, y el motor no cuenta como «no restaurado».
    let voz = DISENADA();
    let vb = voicebox07({ perfil: voz, alPut: (p, n) => { if (n === 1) p.language = 'en'; } });
    let r = await guardar(vb, voz);
    check('con el idioma cambiado: 502 que nombra solo el idioma', r.codigo === 502 && JSON.stringify(r.diferencias.map((d) => d.campo)) === '["language"]', JSON.stringify(r));
    check('y restaurado, con los textos de antes', r.restauracion === 'restaurado' && vb.p.description === 'Suave.' && vb.p.language === 'es', JSON.stringify([r, vb.p]));

    // La excepción es solo esa transición.
    voz = VOZ();
    vb = voicebox07({ perfil: voz, alPut: (p, n) => { if (n === 1) p.default_engine = DISENO; } });
    r = await guardar(vb, voz);
    check('el mismo motor en una voz clonada: 502', r.codigo === 502 && r.diferencias.some((d) => d.campo === 'default_engine') && r.restauracion === 'restaurado', JSON.stringify(r));
    vb = voicebox07({ perfil: voz, alPut: (p) => { p.default_engine = DISENO; } });
    r = await guardar(vb, voz);
    check('y si no vuelve: «no restaurado»', r.codigo === 502 && r.restauracion === 'no restaurado', JSON.stringify(r));
    voz = DISENADA({ default_engine: DISENO });
    vb = voicebox07({ perfil: voz, alPut: (p, n) => { if (n === 1) p.default_engine = 'qwen'; } });
    r = await guardar(vb, voz);
    check('otro motor en una diseñada: 502', r.codigo === 502 && r.diferencias.some((d) => d.campo === 'default_engine'), JSON.stringify(r));
    voz = DISENADA();
    vb = voicebox07({ perfil: voz, alPut: (p) => { p.preset_engine = DISENO; } });
    r = await guardar(vb, voz);
    check('ese valor en otro campo de una diseñada: 502', r.codigo === 502 && JSON.stringify(r.diferencias.map((d) => d.campo)) === '["preset_engine"]', JSON.stringify(r));
  });

  await group('escribible', async () => {
    const leer = (ok, version, extra = {}) => ajustes.perfilesAjustes({
      config: {}, versionDe: async () => version, leerPresets: async () => PRESETS,
      construir: async () => ({ health: { ok }, desdeCache: !ok, snapshot: { profiles: [VOZ()], samples: {} }, ...extra })
    });
    const { perfilesVozV2 } = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge/web/v2/ajustes.js')).href);
    for (const [nombre, r, esperado] of [
      ['0.7.3', await leer(true, '0.7.3'), true],
      ['0.5.0', await leer(true, '0.5.0'), true],
      ['0.8.0', await leer(true, '0.8.0'), false],
      ['sin versión', await leer(true, null), false],
      ['apagado', await leer(false, '0.7.3'), false],
      // Habla de la versión: con la lista de la copia, la terminal bloquea por `desdeCache`.
      ['encendido, con la lista de la copia', await leer(true, '0.7.3', { desdeCache: true }), true]
    ]) {
      const v2 = await perfilesVozV2({ perfilesAjustes: async () => r });
      check(`${nombre}: ${esperado}, también en la API v2`, r.escribible === esperado && v2.escribible === esperado, JSON.stringify([r.escribible, v2.escribible]));
    }
    const viejo = await perfilesVozV2({ perfilesAjustes: async () => ({ ok: true, voicebox: true, version: '0.7.3', perfiles: [] }) });
    check('la API v2 no lo decide por su cuenta: sin el dato, false', viejo.escribible === false, JSON.stringify(viejo));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
