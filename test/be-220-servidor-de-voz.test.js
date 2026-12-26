/**
 * BE-220 — El servidor de OmniVoice sobrevive a una actualización del plugin: `ensureOmniVoice` reemplaza al que es más
 * viejo que el que levantaría, sin cortar lo que está haciendo y sin dejar dos en el mismo puerto.
 *
 * Con `servidor.py` de verdad en modo FAKE (copias con otro número) y, para lo que un servidor sano no hace, uno de Node.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { check, group, report } = require('./lib/assert');
const { removeFixture, REPO_ROOT } = require('./lib/mcp-client');
const om = require('../mcp-server/omnivoice.js');
const vb = require('../mcp-server/voicebox-server.js');

const SERVIDOR = path.join(REPO_ROOT, 'omnivoice-server', 'servidor.py');
const dormir = (ms) => new Promise(r => setTimeout(r, ms));
const hasta = async (f, ms = 10000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await dormir(50); } return false; };

// La huella del código por versión. Si cambia, subí `VERSION` en servidor.py y anotá acá el número y la huella nuevos.
const HUELLA = { version: 1, sha: '66e4d117369f3efd8132f0d606c3a055ae61ed7efbf9b47bbcc3cac22e774380' };
/** Sin el texto de cabecera, los comentarios de línea entera ni las líneas en blanco: no cambian lo que hace. */
function huella(fuente) {
  const sinCabecera = fuente.replace(/\r\n/g, '\n').replace(/^(#!.*\n)?\s*"""[\s\S]*?"""\n/, '');
  const codigo = sinCabecera.split('\n').map(l => l.trimEnd()).filter(l => l && !/^\s*#/.test(l)).join('\n');
  return crypto.createHash('sha256').update(codigo).digest('hex');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'be220-'));
const PYTHON = ['python', 'python3'].find((p) => { const r = spawnSync(p, ['--version']); return !r.error && r.status === 0; });
const abiertos = [];
let n = 0;

/** Una instalación falsa con su candado y su estado propios. */
function lugar() {
  const base = path.join(dir, `l${++n}`);
  const omni = path.join(base, 'omni');
  const home = path.join(base, 'home');
  for (const d of [path.join(omni, 'venv', 'Scripts'), path.join(omni, 'models', 'OmniVoice'), path.join(home, '.claude'), path.join(base, 'estado')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(omni, 'venv', 'Scripts', 'python.exe'), '');
  fs.writeFileSync(path.join(omni, 'models', 'OmniVoice', 'config.json'), '{}');
  fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ voicebox_idle_shutdown_minutes: 0 }));
  const env = { ...process.env, OMNIVOICE_DIR: omni, LAGRANGE_VOICEBOX_DIR: path.join(base, 'estado'), HOME: home, USERPROFILE: home, OMNIVOICE_FAKE: '1' };
  return { env, candado: path.join(base, 'estado', 'omnivoice-start.lock') };
}

/** servidor.py con otro número. La 0 es como los anteriores a BE-220: ni dice versión ni conoce `si_libre`. */
function copia(version) {
  const ruta = path.join(dir, `servidor-v${version}.py`);
  if (fs.existsSync(ruta)) return ruta;
  let s = fs.readFileSync(SERVIDOR, 'utf8');
  const cambiar = (a, b) => { if (s.split(a).length !== 2) throw new Error(`servidor.py cambió: no encuentro «${a}»`); s = s.split(a).join(b); };
  if (version === 0) { cambiar(' "version": VERSION,', ''); cambiar('datos.get("si_libre") is True', 'False'); }
  else cambiar(`VERSION = ${om.versionServidor()}`, `VERSION = ${version}`);
  fs.writeFileSync(ruta, s);
  return ruta;
}

function lanzar(version, puerto, env, extra = {}) {
  const hijo = spawn(PYTHON, [copia(version), '--port', String(puerto)], { env: { ...env, ...extra }, stdio: 'ignore' });
  hijo.salio = false;
  hijo.on('exit', () => { hijo.salio = true; });
  abiertos.push(hijo);
  return hijo;
}

const puertoLibre = () => new Promise((ok) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** Un servidor viejo en marcha y un `asegurar` que levantaría la versión `nueva`. */
async function escena(vieja, nueva, extra) {
  const l = lugar();
  const puerto = await puertoLibre();
  const url = `http://127.0.0.1:${puerto}`;
  const viejo = lanzar(vieja, puerto, l.env, extra);
  if (!await hasta(async () => (await vb.salud(url)).ok, 20000)) throw new Error('el servidor viejo no arrancó');
  const lanzados = [];
  const asegurar = (opts = {}) => om.ensureOmniVoice(url, {
    env: l.env, platform: 'win32', version: nueva,
    spawnFn: (_, args) => { const h = lanzar(nueva, Number(args[args.indexOf('--port') + 1]), l.env); lanzados.push({ hijo: h }); return h; },
    ...opts
  });
  return { ...l, url, viejo, lanzados, asegurar };
}

/** Uno de Node: `rutas['POST /shutdown'](res, server)`; sin ruta, 404. Anota lo que le piden. */
async function falso(rutas) {
  const pedidos = [];
  const server = http.createServer((req, res) => {
    const clave = `${req.method} ${req.url}`;
    pedidos.push(clave);
    req.resume();
    req.on('end', () => { const f = rutas[clave]; if (f) f(res, server); else { res.statusCode = 404; res.end('{}'); } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const l = lugar();
  const lanzados = [];
  const url = `http://127.0.0.1:${server.address().port}`;
  const asegurar = (opts = {}) => om.ensureOmniVoice(url, { env: l.env, platform: 'win32', version: 5, spawnFn: () => { lanzados.push(1); return { unref() {} }; }, tiempos: { cierre: 500, arranque: 1500 }, ...opts });
  return { ...l, server, url, pedidos, lanzados, asegurar, cerrar: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}
const json = (datos, codigo = 200) => (res) => { res.statusCode = codigo; res.end(JSON.stringify(datos)); };
const SALUD = (version) => json({ status: 'healthy', backend: 'omnivoice', ...(version === undefined ? {} : { version }) });
const LIBRE = json({ models: [], cargando: false, generando: false });

async function main() {
  await group('la versión de servidor.py', () => {
    const fuente = fs.readFileSync(SERVIDOR, 'utf8');
    const v = om.versionServidor();
    check('se lee del archivo', Number.isInteger(v) && v >= 1, String(v));
    check('el código es el anotado para su versión (si cambió: subí VERSION y anotá la huella nueva)', HUELLA.version === v && HUELLA.sha === huella(fuente), `versión ${v}, huella ${huella(fuente)}`);
    check('la cabecera y los comentarios no cambian la huella; una línea de código, sí', huella(fuente.replace(/^PASOS = /m, '# algo\n\nPASOS = ').replace('"""', '"""Algo. ')) === huella(fuente) && huella(fuente.replace('PASOS = 32', 'PASOS = 31')) !== huella(fuente));
    const raro = path.join(dir, 'raro.py');
    fs.writeFileSync(raro, 'VERSION = "uno"\n');
    check('ilegible o ausente → null', om.versionServidor(raro) === null && om.versionServidor(path.join(dir, 'no.py')) === null);
    fs.writeFileSync(raro, 'X = 1\r\nVERSION = 12  # algo\r\n');
    check('con finales de línea de Windows y un comentario al lado, también', om.versionServidor(raro) === 12);
  });

  await group('lo que no se toca', async () => {
    const casos = {
      'la misma versión': [{ 'GET /health': SALUD(5) }],
      'una más nueva': [{ 'GET /health': SALUD(6) }],
      'otro backend': [{ 'GET /health': json({ status: 'healthy', backend: 'otro' }) }],
      'sin número legible acá': [{ 'GET /health': SALUD(1) }, { version: null }],
      'sin instalación acá': [{ 'GET /health': SALUD(1) }, { existe: () => false }],
    };
    for (const [nombre, [rutas, opts]] of Object.entries(casos)) {
      const f = await falso(rutas);
      const r = await f.asegurar(opts);
      check(`${nombre}: se usa, sin pedidos de más`, r.ok && r.started === false && !f.lanzados.length && f.pedidos.join() === 'GET /health,POST /tocar', JSON.stringify({ r, p: f.pedidos }));
      await f.cerrar();
    }
    const dudas = {
      'sin /models/status': {},
      'sin `cargando`': { 'GET /models/status': json({ generando: false }) },
      'cargando': { 'GET /models/status': json({ cargando: true, generando: false }) },
      'generando': { 'GET /models/status': json({ cargando: false, generando: true }) },
      'que no contesta': { 'GET /models/status': () => {} },
    };
    await Promise.all(Object.entries(dudas).map(async ([nombre, rutas]) => {
      const f = await falso({ 'GET /health': SALUD(), 'POST /shutdown': LIBRE, ...rutas });
      const r = await f.asegurar();
      check(`sin versión y ${nombre}: no se apaga`, r.ok && !f.lanzados.length && !f.pedidos.includes('POST /shutdown'), JSON.stringify({ r, p: f.pedidos }));
      check(`sin versión y ${nombre}: suelta el candado`, !fs.existsSync(f.candado));
      await f.cerrar();
    }));
    const f = await falso({ 'GET /health': SALUD(1), 'POST /shutdown': json({}, 500) });
    const r = await f.asegurar();
    check('un /shutdown que contesta otra cosa: se usa el viejo', r.ok && !f.lanzados.length && !fs.existsSync(f.candado), JSON.stringify(r));
    await f.cerrar();
  });

  await group('el puerto y los plazos', async () => {
    let f = await falso({ 'GET /health': SALUD(1), 'POST /shutdown': LIBRE });
    let r = await f.asegurar();
    check('no se cierra pero contesta: se usa el viejo y no se levanta otro', r.ok && r.info.version === 1 && !f.lanzados.length, JSON.stringify(r));
    await f.cerrar();

    let apagado = false;
    f = await falso({ 'GET /health': (res) => (apagado ? json({}, 503) : SALUD(1))(res), 'POST /shutdown': (res) => { apagado = true; LIBRE(res); } });
    r = await f.asegurar();
    check('no se cierra ni contesta: error, y no se levanta otro', !r.ok && /no terminó de cerrarse/.test(r.error) && !f.lanzados.length && !fs.existsSync(f.candado), JSON.stringify(r));
    await f.cerrar();

    f = await falso({ 'GET /health': SALUD(1), 'POST /shutdown': (res, server) => { server.close(); res.destroy(); server.closeAllConnections(); } });
    r = await f.asegurar();
    check('un /shutdown que se corta pero cierra: se levanta el nuevo', f.lanzados.length === 1 && !fs.existsSync(f.candado), JSON.stringify(r));

    // El arranque se queda con lo que resta: cerrar tarda 2 s de los 3 del plazo.
    f = await falso({ 'GET /health': SALUD(1), 'POST /shutdown': (res, server) => { LIBRE(res); setTimeout(() => { server.close(); server.closeAllConnections(); }, 2000); } });
    const t0 = Date.now();
    r = await f.asegurar({ tiempos: { cierre: 5000, arranque: 3000 } });
    const ms = Date.now() - t0;
    check('un solo plazo para cerrar y arrancar', !r.ok && f.lanzados.length === 1 && ms < 4500, `${ms} ms`);
    check('el error dice lo que tuvo el arranque, no el plazo entero', /no respondió en [01] s/.test(r.error), r.error);

    // Todo lento: /health tarda 1 s, /shutdown no contesta y cierra a los 3. Con un plazo propio, el arranque sumaría 4 s más.
    f = await falso({
      'GET /health': (res) => setTimeout(() => SALUD(1)(res), 1000),
      'POST /shutdown': (res, server) => { setTimeout(() => { server.close(); server.closeAllConnections(); }, 3000); }
    });
    const t1 = Date.now();
    r = await f.asegurar({ tiempos: { cierre: 5000, arranque: 6000 } });
    const lento = Date.now() - t1;
    check('con /health y /shutdown lentos, todo entra en el mismo plazo', !r.ok && f.lanzados.length === 1 && lento < 9500, `${lento} ms`);

    let salud = 0;
    f = await falso({ 'GET /health': (res) => SALUD(++salud === 1 ? 1 : 5)(res), 'POST /shutdown': LIBRE });
    r = await f.asegurar();
    check('si otro ya lo renovó al tomar el candado, no se apaga', r.ok && r.info.version === 5 && !f.pedidos.includes('POST /shutdown'), JSON.stringify(f.pedidos));
    await f.cerrar();
  });

  await group('con el candado en manos de otro', async () => {
    const ajeno = (f) => fs.writeFileSync(f.candado, JSON.stringify({ pid: process.pid, ts: Date.now() }));
    let version = 1;
    let f = await falso({ 'GET /health': (res) => SALUD(version)(res), 'POST /shutdown': LIBRE });
    ajeno(f);
    setTimeout(() => { version = 5; }, 700);
    let r = await f.asegurar();
    check('espera al nuevo, sin apagar nada', r.ok && r.info.version === 5 && fs.existsSync(f.candado) && !f.pedidos.includes('POST /shutdown'), JSON.stringify({ r, p: f.pedidos }));
    await f.cerrar();

    f = await falso({ 'GET /health': SALUD(1), 'POST /shutdown': LIBRE });
    ajeno(f);
    setTimeout(() => fs.unlinkSync(f.candado), 700);
    const t0 = Date.now();
    r = await f.asegurar({ tiempos: { lockAjeno: 6000 } });
    check('si lo suelta sin cambiarlo, se usa el viejo', r.ok && r.info.version === 1 && Date.now() - t0 < 4000 && !f.pedidos.includes('POST /shutdown'), JSON.stringify(r));
    await f.cerrar();
  });

  if (!PYTHON) {
    // En el CI no se omite callado: es la mitad de la prueba.
    await group('con servidor.py', () => { console.log('  (Python no disponible: se omite)'); check('Python disponible en el CI', !process.env.CI); });
    return;
  }

  await group('con servidor.py', async () => {
    const reemplazo = async (vieja) => {
      const e = await escena(vieja, 2);
      const r = await e.asegurar();
      const nuevo = e.lanzados[0] || {};
      check(`v${vieja}: queda el nuevo`, r.ok && r.started && r.info.version === 2 && e.lanzados.length === 1, JSON.stringify(r));
      check(`v${vieja}: el viejo terminó y el nuevo sigue vivo`, await hasta(() => e.viejo.salio, 3000) && nuevo.hijo && !nuevo.hijo.salio);
      check(`v${vieja}: el candado queda libre`, !fs.existsSync(e.candado));
      const otra = await e.asegurar();
      check(`v${vieja}: el pedido siguiente no lo reinicia`, otra.ok && !otra.started && e.lanzados.length === 1);
    };
    const queda = async (vieja) => {
      const e = await escena(vieja, 2);
      const r = await e.asegurar();
      check(`v${vieja} contra v2: sigue el mismo`, r.ok && !r.started && !e.lanzados.length && !e.viejo.salio);
    };
    const ocupado = async (vieja) => {
      const e = await escena(vieja, 2, { OMNIVOICE_FAKE_CARGA_S: '0.5', OMNIVOICE_FAKE_GENERA_S: '2' });
      const muestra = path.join(dir, 'm.wav');
      fs.writeFileSync(muestra, 'x');
      const frase = om.sintetizarOmni(e.url, { texto: 'hola', refAudio: muestra }).then(() => 'bien', (err) => err.message);
      await hasta(async () => (await vb.estadoOmniServidor(e.url)).cargando, 3000);
      const cargando = await e.asegurar();
      await hasta(async () => (await vb.estadoOmniServidor(e.url)).generando, 3000);
      const generando = await e.asegurar();
      check(`v${vieja} ocupado: se usa y no se corta la frase`, cargando.ok && generando.ok && !e.lanzados.length && await frase === 'bien', JSON.stringify({ cargando, generando }));
      const r = await e.asegurar();
      check(`v${vieja}: al terminar, se renueva`, r.ok && r.started && r.info.version === 2, JSON.stringify(r));
    };
    const aLaVez = async () => {
      const e = await escena(1, 2);
      const rs = await Promise.all([e.asegurar(), e.asegurar()]);
      check('dos a la vez: un solo arranque, y los dos reciben el nuevo', e.lanzados.length === 1 && rs.every(r => r.ok && r.info.version === 2), JSON.stringify(rs));
    };
    const siempre = async () => {
      const e = await escena(1, 2, { OMNIVOICE_FAKE_CARGA_S: '5' });
      vb.pedir(`${e.url}/models/omnivoice/load`, { method: 'POST', body: {} }).catch(() => {});
      await hasta(async () => (await vb.estadoOmniServidor(e.url)).cargando, 3000);
      await vb.apagarServer(e.url);
      check('/shutdown sin `si_libre` apaga siempre, como antes', await hasta(() => e.viejo.salio, 3000));
    };
    await Promise.all([reemplazo(0), reemplazo(1), queda(2), queda(3)]);
    await Promise.all([ocupado(0), ocupado(1), aLaVez(), siempre()]);

    const p = spawnSync(PYTHON, [path.join(__dirname, 'fixtures', 'omnivoice_apagar.py'), path.join(REPO_ROOT, 'omnivoice-server')], { encoding: 'utf8', env: lugar().env, timeout: 30000 });
    let s = {};
    try { s = JSON.parse(p.stdout.trim().split('\n').pop()); } catch {}
    check('preparando una muestra: 409, y la muestra termina', s.preparando === 409 && s.muestra && s.muestra[0] === 200 && s.muestra[1].lista === true, p.stdout + p.stderr);
    check('un apagado que falla suelta el lock y se sigue sirviendo', s.roto === 200 && s.libre_despues === true && s.sirve === 200, p.stdout + p.stderr);
    check('libre: 200, se queda con el lock y termina', s.libre === 200 && s.lock_tomado === true && s.termino === true, p.stdout + p.stderr);
  });
}

main().catch((err) => { console.error(err); check('sin excepciones', false, err.message); }).then(async () => {
  for (const h of abiertos) if (!h.salio) h.kill();
  await hasta(() => abiertos.every(h => h.salio), 5000);
  removeFixture(dir);
  process.exit(report() ? 0 : 1);
});
