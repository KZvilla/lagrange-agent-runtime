/**
 * BE-215 — Con Voicebox cerrado y la caché de voces al día, una voz que sale por OmniVoice no lo abre. Ante cualquier
 * duda, se abre como siempre. Voicebox es un servidor falso que se «abre» en `ensureVoicebox`; OmniVoice no se lanza.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { check, group, report } = require('./lib/assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'be-215-'));
Object.assign(process.env, { HOME: tmp, USERPROFILE: tmp, APPDATA: path.join(tmp, 'appdata'), LAGRANGE_VOICEBOX_DIR: path.join(tmp, 'estado'), VOICEBOX_DIR: path.join(tmp, 'voicebox') });
fs.mkdirSync(process.env.VOICEBOX_DIR, { recursive: true });

const vb = require('../mcp-server/voicebox-server.js');
const om = require('../mcp-server/omnivoice.js');
const voz = require('../mcp-server/voz-sintesis.js');

const DB = path.join(process.env.VOICEBOX_DIR, 'voicebox.db');
const muestra = (n) => { const r = path.join(tmp, `${n}.wav`); fs.writeFileSync(r, Buffer.alloc(64)); return r; };
const base = {
  perfiles: [
    { id: 'p-rem', name: 'Rem', language: 'es', default_engine: 'qwen' },
    { id: 'p-dora', name: 'Dora', language: 'es', default_engine: 'kokoro' }
  ],
  muestras: { 'p-rem': [{ audio_path: muestra('rem'), reference_text: 'hola, soy Rem' }], 'p-dora': [] }
};
const falla = { muestras: false };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const m = /^\/profiles\/([^/]+)\/samples$/.exec(url);
  const r = url === '/health' ? { status: 'healthy' }
    : url === '/profiles' ? base.perfiles
      : m && !falla.muestras ? base.muestras[m[1]] || []
        : url === '/models/status' ? { models: [{ model_name: 'qwen-tts-1.7B', downloaded: true, loaded: false }, { model_name: 'kokoro', downloaded: true, loaded: false }] }
          : null;
  res.statusCode = r ? 200 : 500;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(r || {}));
});

const n = { voicebox: 0, omni: 0 };
let puerto = 0;
let omniArranca = true;
let voiceboxArranca = true;
const abrir = () => new Promise((ok) => (server.listening ? ok() : server.listen(puerto, '127.0.0.1', () => { puerto = server.address().port; ok(); })));
const cerrar = () => new Promise((ok) => { if (!server.listening) return ok(); server.close(() => ok()); server.closeAllConnections(); });
vb.ensureVoicebox = async () => { n.voicebox++; if (!voiceboxArranca) return { ok: false, error: 'no' }; await abrir(); return { ok: true, started: true }; };
vb.aplicarModeloActivo = async () => ({ ok: true });
om.omniInstalado = () => true;
om.urlOmni = () => 'http://127.0.0.1:1';
om.ensureOmniVoice = async () => { n.omni++; return omniArranca ? { ok: true } : { ok: false, error: 'no arrancó' }; };

const setup = (...audios) => ({ voiceSetup: { version: 3, status: 'configured', languages: ['es'], default_language: 'es', defaults: { es: { identity: { mode: 'neutral' }, audio: audios[0] } }, fallbacks: { es: audios.slice(1) } } });
const OMNI = { profile: 'Rem', provider: 'omnivoice' };
const QWEN = { profile: 'Rem', provider: 'voicebox', engine: 'qwen', model_size: '1.7B' };
/** Una narración con Voicebox cerrado: lo que salió y cuántas veces se abrió cada servidor. */
async function pedir(args = { voice: 'Rem' }, config = {}) {
  await cerrar();
  n.voicebox = 0; n.omni = 0;
  const r = await voz.prepareNarrationTarget({ voicebox_url: `http://127.0.0.1:${puerto}`, ...args }, config);
  return { r, ...n, proveedor: r.proveedor || r.status };
}
const hace = (s) => new Date(Date.now() - s * 1000);
const fechar = (cuando, ruta = DB) => { if (!fs.existsSync(ruta)) fs.writeFileSync(ruta, 'x'); fs.utimesSync(ruta, cuando, cuando); };
/** Deja la caché al día: la base es vieja y Voicebox se leyó entero después. */
async function alDia() {
  Object.assign(falla, { muestras: false }); omniArranca = true; voiceboxArranca = true;
  fechar(hace(3600)); fs.rmSync(`${DB}-wal`, { force: true });
  await abrir();
  await voz.buildVoiceSnapshot({ voicebox_url: `http://127.0.0.1:${puerto}` }, {}, { allowStart: false });
}
const seAbre = (x) => x.voicebox === 1;

async function main() {
  await abrir();

  await group('con la caché al día no se abre', async () => {
    await alDia();
    let x = await pedir();
    check('voz pedida', x.voicebox === 0 && x.omni === 1 && x.proveedor === 'omnivoice', JSON.stringify(x));
    check('la misma voz y la misma muestra', x.r.profile.id === 'p-rem' && x.r.muestra.audioPath === base.muestras['p-rem'][0].audio_path && x.r.muestra.refText === 'hola, soy Rem', JSON.stringify(x.r.muestra));
    check('queda marcado', x.r.sinAbrir === true && x.r.desdeCache === true);
    x = await pedir({}, setup(OMNI, QWEN));
    check('voz de la configuración', x.voicebox === 0 && x.proveedor === 'omnivoice' && !x.r.fallback, JSON.stringify(x));
    x = await pedir({ voice: 'rem', modo: 'diferido' }, { vozPorPerfil: { Rem: 'omnivoice' } });
    check('diferido, si la voz prefiere OmniVoice', x.voicebox === 0 && x.proveedor === 'omnivoice' && x.r.preferencia.cumplida, JSON.stringify(x));
    fechar(hace(1800), `${DB}-wal`);
    check('con el -wal viejo tampoco', (await pedir()).voicebox === 0);
  });

  await group('ante la duda, se abre como siempre', async () => {
    const caso = async (nombre, antes, args, config, espera = 'omnivoice') => {
      await alDia(); await antes();
      const x = await pedir(args, config);
      check(nombre, seAbre(x) && x.proveedor === espera && !x.r.sinAbrir, JSON.stringify({ v: x.voicebox, o: x.omni, p: x.proveedor }));
      return x;
    };
    const nada = () => {};
    await caso('la base cambió', () => fechar(new Date(Date.now() + 5000)));
    check('después de leerla con la base quieta, ya no', (fechar(hace(10)), (await pedir()).voicebox === 0));
    await caso('cambió solo el -wal', () => fechar(new Date(Date.now() + 5000), `${DB}-wal`));
    await caso('no está la base', () => fs.rmSync(DB));
    await caso('no hay caché', () => fs.rmSync(om.rutasOmni().cacheVoces));
    await caso('una caché de antes de BE-215, sin `leida`', () => { const c = om.leerCacheVoces(); delete c.leida; fs.writeFileSync(om.rutasOmni().cacheVoces, JSON.stringify(c)); });
    await caso('la muestra ya no está en el disco', () => fs.rmSync(base.muestras['p-rem'][0].audio_path), {voice: 'Rem'}, {}, 'voicebox');
    muestra('rem');
    await caso('una parte del nombre', nada, { voice: 're' });
    await caso('un nombre que no existe', nada, { voice: 'Nadie' }, {}, 'text-only');
    await caso('una voz sin muestra', nada, { voice: 'Dora' }, {}, 'voicebox');
    await caso('Voicebox pedido a mano', nada, { voice: 'Rem', provider: 'voicebox' }, {}, 'voicebox');
    await caso('la voz prefiere Voicebox', nada, { voice: 'Rem' }, { vozPorPerfil: { Rem: 'voicebox' } }, 'voicebox');
    await caso('modo diferido', nada, { voice: 'Rem', modo: 'diferido' }, {}, 'voicebox');
    await caso('la configuración pone primero Voicebox', nada, {}, setup(QWEN, OMNI), 'voicebox');
  });

  await group('si OmniVoice no arranca', async () => {
    await alDia(); omniArranca = false;
    let x = await pedir();
    check('la misma voz por Voicebox, con una sola espera de OmniVoice', seAbre(x) && x.omni === 1 && x.proveedor === 'voicebox' && x.r.profile.id === 'p-rem', JSON.stringify({ v: x.voicebox, o: x.omni, p: x.proveedor }));
    await alDia(); omniArranca = false;
    x = await pedir({ voice: 'Rem', provider: 'omnivoice' });
    check('pedido a mano: texto, también con una sola', x.omni === 1 && x.r.status === 'text-only', JSON.stringify(x));
  });

  await group('la fecha es de una lectura entera', async () => {
    await alDia();
    const antes = om.leerCacheVoces().leida;
    await new Promise((ok) => setTimeout(ok, 20));
    falla.muestras = true;
    await voz.buildVoiceSnapshot({ voicebox_url: `http://127.0.0.1:${puerto}` }, {}, { allowStart: false });
    check('si falla una muestra, no se mueve', om.leerCacheVoces().leida === antes);
    om.guardarCacheVoces({ perfiles: base.perfiles });
    check('ni con un guardado suelto', om.leerCacheVoces().leida === antes);
    const guardada = base.muestras['p-rem'];
    base.muestras['p-rem'] = [];
    await alDia();
    check('una muestra que se quitó en Voicebox sale de la caché', !om.leerCacheVoces().muestras['p-rem'], JSON.stringify(om.leerCacheVoces().muestras));
    base.muestras['p-rem'] = guardada;
  });

  await group('abierto, todo como siempre', async () => {
    await alDia(); await abrir(); n.voicebox = 0;
    const antes = om.leerCacheVoces().leida;
    await new Promise((ok) => setTimeout(ok, 20));
    const r = await voz.prepareNarrationTarget({ voice: 'Rem', voicebox_url: `http://127.0.0.1:${puerto}` }, {});
    check('se lee de Voicebox y la caché se renueva', r.proveedor === 'omnivoice' && !r.desdeCache && !r.sinAbrir && om.leerCacheVoces().leida > antes, JSON.stringify({ d: r.desdeCache, s: r.sinAbrir }));
  });

  await cerrar();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
