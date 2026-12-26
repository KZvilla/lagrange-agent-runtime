/**
 * OmniVoice como segundo proveedor (plan docs/future-implementations/FEAT/plan-omnivoice.md).
 *
 * Fija: la regla fija de proveedor del usuario (inmediato → OmniVoice,
 * diferido → Voicebox, voz fijada gana), la caché de voces que permite narrar
 * con Voicebox caído, el arranque del server sin --parent-pid (moriría al
 * cerrar Claude Code) y el ciclo de vida propio del server en modo FAKE
 * (sin torch ni pesos: corre con cualquier Python).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { check, group, report } = require('./lib/assert');
const { removeFixture, REPO_ROOT } = require('./lib/mcp-client');
const om = require('../mcp-server/omnivoice.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'omni-'));
const dormir = (ms) => new Promise(r => setTimeout(r, ms));

function puertoLibre() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function wav(ruta, segundos) {
  const byteRate = 48000;
  const cab = Buffer.alloc(44);
  cab.write('RIFF', 0, 'ascii');
  cab.writeUInt32LE(36 + byteRate * segundos, 4);
  cab.write('WAVEfmt ', 8, 'ascii');
  cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20); cab.writeUInt16LE(1, 22);
  cab.writeUInt32LE(24000, 24); cab.writeUInt32LE(byteRate, 28); cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34);
  cab.write('data', 36, 'ascii');
  cab.writeUInt32LE(byteRate * segundos, 40);
  fs.writeFileSync(ruta, Buffer.concat([cab, Buffer.alloc(byteRate * segundos)]));
}

function instalacionFalsa(base) {
  fs.mkdirSync(path.join(base, 'venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(base, 'venv', 'Scripts', 'python.exe'), '');
  fs.mkdirSync(path.join(base, 'models', 'OmniVoice'), { recursive: true });
  fs.writeFileSync(path.join(base, 'models', 'OmniVoice', 'config.json'), '{}');
}

function servidorJson(rutas) {
  const server = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', c => { cuerpo += c; });
    req.on('end', () => {
      const f = rutas[`${req.method} ${req.url.split('?')[0]}`];
      res.setHeader('Content-Type', 'application/json');
      if (!f) { res.statusCode = 404; return res.end('{}'); }
      const [codigo, datos] = f(cuerpo ? JSON.parse(cuerpo) : null);
      res.statusCode = codigo;
      res.end(JSON.stringify(datos));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function main() {
  // BE-114 — El orden de proveedores (modo y voz_por_perfil) lo prueba
  // voice-resolution.test.js; preferenciaProveedor era código muerto y se borró.
  await group('urlOmni', () => {
    check('urlOmni con puerto de config', om.urlOmni({ omnivoicePort: 18000 }) === 'http://127.0.0.1:18000' && om.urlOmni({}) === 'http://127.0.0.1:17494');
  });

  let dir = tmp();
  try {
    await group('instalación, caché de voces y muestras', async () => {
      const base = path.join(dir, 'omni');
      const env = { ...process.env, OMNIVOICE_DIR: base, LAGRANGE_VOICEBOX_DIR: path.join(dir, 'estado'), VOICEBOX_DIR: path.join(dir, 'vbdata') };
      check('sin instalar → false', !om.omniInstalado({ env, platform: 'win32' }));
      instalacionFalsa(base);
      check('venv + pesos + servidor → instalado', om.omniInstalado({ env, platform: 'win32' }));
      check('fuera de Windows → false', !om.omniInstalado({ env, platform: 'linux' }));

      om.guardarCacheVoces({ perfiles: [{ id: 'p1', name: 'Alya' }] }, env);
      om.guardarCacheVoces({ muestra: { profileId: 'p1', audioPath: 'C:\\x.wav', refText: 'hola' } }, env);
      const c = om.leerCacheVoces(env);
      check('la caché guarda perfiles y muestras', c.perfiles[0].name === 'Alya' && c.muestras.p1.refText === 'hola');

      fs.mkdirSync(path.join(env.VOICEBOX_DIR, 'profiles', 'p2'), { recursive: true });
      const muestra = path.join(env.VOICEBOX_DIR, 'profiles', 'p2', 'a.wav');
      wav(muestra, 25);
      check('duracionWav lee la cabecera', Math.round(om.duracionWav(muestra)) === 25);
      const vbox = await servidorJson({
        'GET /profiles/p2/samples': () => [200, [{ audio_path: 'profiles\\p2\\a.wav', reference_text: 'hola p2' }]],
        'GET /profiles/p3/samples': () => [200, []]
      });
      try {
        const m = await om.muestraDePerfil(vbox.url, { id: 'p2', name: 'Bananero' }, { env });
        check('muestra de Voicebox con ruta absoluta', m && m.audioPath === muestra && m.refText === 'hola p2', JSON.stringify(m));
        check('perfil preset (sin muestras) → null', (await om.muestraDePerfil(vbox.url, { id: 'p3' }, { env })) === null);
      } finally { await new Promise(r => vbox.server.close(r)); }
      const desdeCache = await om.muestraDePerfil(null, { id: 'p2' }, { env });
      check('Voicebox caído → la muestra sale de la caché', desdeCache && desdeCache.audioPath === muestra);
      check('muestra de 25 s → aviso para acortarla', /25 s/.test(om.avisoMuestraLarga(desdeCache, { name: 'Bananero' }) || ''));
    });

    await group('arranque y cliente de OmniVoice', async () => {
      const base = path.join(dir, 'omni');
      const env = { ...process.env, OMNIVOICE_DIR: base, LAGRANGE_VOICEBOX_DIR: path.join(dir, 'estado') };
      const llamadas = [];
      let port = await puertoLibre();
      let fake = null;
      const r = await om.ensureOmniVoice(`http://127.0.0.1:${port}`, {
        env, platform: 'win32', tiempos: { arranque: 8000 },
        spawnFn: (cmd, args, opts) => {
          llamadas.push({ cmd, args, opts });
          servidorJson({ 'GET /health': () => [200, { status: 'healthy', backend: 'omnivoice' }] }).then(s => { fake = s; });
          return { unref() {} };
        }
      });
      // El fake escucha en otro puerto: se reintenta contra ese.
      if (fake) {
        port = Number(new URL(fake.url).port);
        await new Promise(res => fake.server.close(res));
      }
      const a = llamadas[0] || {};
      check('lanza el python del venv con servidor.py', a.cmd === path.join(base, 'venv', 'Scripts', 'python.exe') && a.args && a.args[0] === om.RUTA_SERVIDOR, JSON.stringify(a.args));
      check('sin --parent-pid (moriría con el MCP)', a.args && !a.args.includes('--parent-pid'));
      check('desacoplado, oculto y sin heredar stdio', a.opts && a.opts.detached && a.opts.windowsHide && a.opts.stdio[0] === 'ignore' && typeof a.opts.stdio[1] === 'number');
      check('el lock de arranque quedó libre', !fs.existsSync(path.join(dir, 'estado', 'omnivoice-start.lock')));
      check('resultado coherente (no respondió en el puerto pedido)', r.ok === false || r.started === true);

      const noInst = await om.ensureOmniVoice('http://127.0.0.1:1', { env: { ...env, OMNIVOICE_DIR: path.join(dir, 'nada') }, platform: 'win32' });
      check('no instalado → error que dice cómo instalar', !noInst.ok && /omnivoice:install/.test(noInst.error));

      let recibido = null;
      const vbConfig = require('../mcp-server/voicebox-server.js');
      const omni = await servidorJson({
        'POST /models/omnivoice/load': () => [500, { detail: "No module named 'triton'" }],
        'POST /generate': (b) => { recibido = b; return b.ref_audio === 'falta' ? [400, { detail: 'la muestra no existe: falta' }] : [200, { id: 'o1', audio_path: 'C:\\o1.wav', duration: 1.5, seconds: 0.4 }]; }
      });
      try {
        const s = await om.sintetizarOmni(omni.url, { texto: 'hola', refAudio: 'C:\\m.wav', refText: 'ref', classTemperature: 0.7 });
        check('sintetizarOmni devuelve la ruta del wav', s.audioPath === 'C:\\o1.wav' && s.segundos === 0.4);
        check('manda muestra, texto de referencia y temperatura', recibido.ref_audio === 'C:\\m.wav' && recibido.ref_text === 'ref' && recibido.class_temperature === 0.7);
        // BE-216 — Lo que sale de la configuración: sin el ajuste, la elige el servidor según su modo.
        const conAjuste = async (parsed) => {
          await om.sintetizarOmni(omni.url, { texto: 'hola', refAudio: 'C:\\m.wav', classTemperature: vbConfig.aplicarClavesVoicebox({ ...vbConfig.CONFIG_POR_DEFECTO }, parsed).omnivoiceClassTemperature });
          return recibido.class_temperature;
        };
        check('sin el ajuste, el pedido no lleva temperatura', await conAjuste({}) === undefined && !('class_temperature' in recibido), JSON.stringify(recibido));
        check('con el ajuste, sí, también si es 0', await conAjuste({ omnivoice_class_temperature: 0.5 }) === 0.5 && await conAjuste({ omnivoice_class_temperature: 0 }) === 0);
        let error = null;
        try { await om.sintetizarOmni(omni.url, { texto: 'x', refAudio: 'falta' }); } catch (err) { error = err.message; }
        check('un 400 del server llega como error con su detalle', /la muestra no existe/.test(error || ''), error);
        // BE-212 — La carga va antes de generar: su error tiene que decir el motivo.
        const vbCarga = require('../mcp-server/voicebox-server.js');
        const falla = async (url) => { try { await vbCarga.cargarOmniServidor(url); return null; } catch (err) { return err; } };
        const e500 = await falla(omni.url);
        check('un 500 de la carga trae el detalle y el status', e500 && e500.status === 500 && /No module named/.test(e500.message), e500 && e500.message);
        const e404 = await falla(`${omni.url}/viejo`);
        check('un 404 de la carga trae el status', e404 && e404.status === 404, e404 && e404.message);
      } finally { await new Promise(r => omni.server.close(r)); }
    });
    // BE-043 — Sano no alcanza: si está en el borde de su apagado por
    // inactividad, se apaga antes del /generate. ensureOmniVoice lo toca.
    await group('ensureOmniVoice toca el server (BE-043)', async () => {
      let toques = 0;
      // BE-220: al día, para que no se lo tome por uno viejo.
      const AL_DIA = { status: 'healthy', backend: 'omnivoice', version: om.versionServidor() };
      const sano = await servidorJson({
        'GET /health': () => [200, AL_DIA],
        'POST /tocar': () => { toques++; return [200, { ok: true, loaded: false }]; }
      });
      try {
        const r = await om.ensureOmniVoice(sano.url, { platform: 'win32' });
        check('sano → ok y toca una vez', r.ok && r.started === false && toques === 1, JSON.stringify({ r, toques }));
      } finally { await new Promise(res => sano.server.close(res)); }

      const viejo = await servidorJson({ 'GET /health': () => [200, AL_DIA] });
      try {
        const r = await om.ensureOmniVoice(viejo.url, { platform: 'win32' });
        check('server viejo sin /tocar (404) → igual ok', r.ok === true, JSON.stringify(r));
      } finally { await new Promise(res => viejo.server.close(res)); }

      // /tocar que nunca contesta: el toque no puede demorar la narración.
      const colgado = http.createServer((req, res) => {
        if (req.url === '/health') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(AL_DIA)); }
      });
      await new Promise(res => colgado.listen(0, '127.0.0.1', res));
      try {
        const t0 = Date.now();
        const r = await om.ensureOmniVoice(`http://127.0.0.1:${colgado.address().port}`, { platform: 'win32' });
        const ms = Date.now() - t0;
        check('/tocar colgado → igual ok, en ~2 s', r.ok === true && ms < 3500, JSON.stringify({ r, ms }));
      } finally { colgado.closeAllConnections(); await new Promise(res => colgado.close(res)); }

      let tocado = 0;
      const caido = await om.ensureOmniVoice('http://127.0.0.1:1', { env: { ...process.env, OMNIVOICE_DIR: path.join(dir, 'nada') }, platform: 'win32', tocar: async () => { tocado++; return true; } });
      check('si no queda sano, no toca', !caido.ok && tocado === 0);
    });
  } finally { removeFixture(dir); }

  // Servidor real en modo FAKE (sin torch): ciclo de vida propio.
  const py = spawnSync('python', ['--version'], { encoding: 'utf8' });
  if (py.error || py.status !== 0) {
    await group('servidor.py (FAKE)', () => { console.log('  (Python no disponible: se omite)'); check('omitido', true); });
  } else {
    // BE-211 — Placa de 4 GB: procesar la muestra pide ~300 MB por segundo de audio.
    await group('servidor.py: la muestra va a la CPU si no entra en la placa (BE-211)', () => {
      const correr = (extra = {}) => {
        // FEAT-271 — Con su carpeta: la muestra procesada se guarda ahí, nunca en la instalación real.
        const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMNIVOICE_DIR: tmp(), ...extra };
        delete env.OMNIVOICE_FAKE;
        if (!('USE_HUB_KERNELS' in extra)) delete env.USE_HUB_KERNELS;
        const r = spawnSync('python', [path.join(__dirname, 'fixtures', 'omnivoice_muestra.py'), path.join(REPO_ROOT, 'omnivoice-server')], { encoding: 'utf8', env });
        const linea = (r.stdout || '').split(/\r?\n/).find(l => l.startsWith('RESULTADO '));
        if (!linea) throw new Error(`el script de prueba no terminó: ${r.stderr || r.error}`);
        return JSON.parse(linea.slice(10));
      };
      const r = correr();
      const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      check('torch y omnivoice ya encuentran los aceleradores del Hub apagados', r.kernels.torch === '0' && r.kernels.omnivoice === '0', JSON.stringify(r.kernels));
      check('si el usuario los definió, no se pisa', correr({ USE_HUB_KERNELS: '1' }).kernels.torch === '1');
      check('la decisión: 8 s y 15,5 s no entran en 2.000 MB; 15,5 s entran en 9.000; sin datos, CPU', igual(r.decidir, [true, true, false, true, true]), JSON.stringify(r.decidir));
      const ida = ['cpu', 'cuda:0'];
      check('poca memoria: se procesa en la CPU y el tokenizador vuelve', igual(r.poca.procesadas, ['cpu']) && igual(r.poca.viajes, ida), JSON.stringify(r.poca));
      check('si la muestra falla, vuelve igual y el error llega', igual(r.poca_falla.viajes, ida) && r.poca_falla.error === 'muestra rota', JSON.stringify(r.poca_falla));
      check('si no puede volver a la placa: el resultado llega, queda entero en la CPU y se libera el pico', r.no_vuelve.ok && !r.no_vuelve.error && r.no_vuelve.queda === 'cpu' && r.no_vuelve.vaciadas === 1, JSON.stringify(r.no_vuelve));
      check('y no tapa el error de la muestra', r.no_vuelve_falla.error === 'muestra rota', JSON.stringify(r.no_vuelve_falla));
      check('sin poder leer la memoria: CPU', igual(r.sin_memoria.procesadas, ['cpu']) && r.sin_memoria.queda === 'cuda:0', JSON.stringify(r.sin_memoria));
      check('sin poder leer la duración: CPU', igual(r.sin_duracion.procesadas, ['cpu']) && r.sin_duracion.queda === 'cuda:0', JSON.stringify(r.sin_duracion));
      check('el pico no queda reservado', r.sobra.vaciadas === 1 && r.poca.vaciadas === 1, JSON.stringify(r.sobra));
      // Guardas: pasan antes y después de BE-211.
      check('con memoria de sobra no se mueve', igual(r.sobra.procesadas, ['cuda:0']) && !r.sobra.viajes.length, JSON.stringify(r.sobra));
      check('la segunda vez sale de la caché', r.cache.procesadas.length === 1, JSON.stringify(r.cache));
      check('con el modelo en la CPU no se toca nada', r.cpu.procesadas.length === 1 && !r.cpu.viajes.length, JSON.stringify(r.cpu));
    });

    await group('servidor.py: el modo liviano y la muestra en disco (FEAT-271)', () => {
      const casa = tmp();
      fs.mkdirSync(path.join(casa, '.claude'));
      const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMNIVOICE_DIR: tmp(), HOME: casa, USERPROFILE: casa };
      delete env.OMNIVOICE_FAKE;
      const salio = spawnSync('python', [path.join(__dirname, 'fixtures', 'omnivoice_liviano.py'), path.join(REPO_ROOT, 'omnivoice-server')], { encoding: 'utf8', env });
      const linea = (salio.stdout || '').split(/\r?\n/).find(l => l.startsWith('RESULTADO '));
      if (!linea) throw new Error(`el script de prueba no terminó: ${salio.stderr || salio.error}`);
      const r = JSON.parse(linea.slice(10));
      const ve = (nombre, a, b) => check(nombre, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
      const z = r.razones;
      check('Silent entra y Performance sale, con partes largas, cortas y a 16 pasos', [z.silent_largo, z.silent_corto, z.silent_16].every(x => x > 0.85) && [z.perf_largo, z.perf_corto, z.perf_16].every(x => x < 0.7), JSON.stringify(z));
      ve('una medición sin datos o que no es un número se descarta', r.descartadas, [null, null, null, null, null, null]);
      ve('entre los dos umbrales, y sin medición, no cambia', r.banda, [false, true, true, false, true, false]);
      ve('siempre y nunca mandan; lo que no se conoce es automático', r.es_liviano, [false, true, true, true, false, false, false, true, false, true]);
      ve('BE-216: los pasos que entran mientras suena la anterior, entre 16 y 32; con más de 30 s propios, 16', r.entran, [18, 32, 32, 23, 32, 16, 32, 16]);
      ve('BE-216: sin un dato, o con uno que no sirve, 16', r.no_entran, Array(10).fill(16));
      ve('la primera a 32; lenta, la segunda con los que entran, también tras descargar el modelo; al acelerar vuelve a 32', r.motor, [32, true, 25, 25, 25, false, 32]);
      check('el registro dice cuándo cambia, y solo entonces', r.registro.length === 2 && /prendido/.test(r.registro[0]) && /apagado/.test(r.registro[1]), JSON.stringify(r.registro));
      ve('siempre: 16 en una placa rápida', r.siempre, [16, true]);
      ve('nunca: 32 en una lenta', r.nunca, [32, 32, false]);
      ve('es lo que recibe el modelo', r.pasos_al_modelo, [32, 25, 25, 25, 32, 16, 32, 32]);
      ve('BE-216: una lectura lenta: la primera como siempre, el resto según la anterior y con temperatura 0', r.lectura, [[32, 0.7], [23, 0], [28, 0], [32, 0], [16, 0]]);
      ve('estima con el texto, el de la muestra y sus cuadros', r.estimo_con, ['hola', 'hola', 390]);
      ve('la anterior es de otra lectura, o no se puede estimar: 16', [r.previa_vieja, r.sin_estimar], [[16, 0], [16, 0]]);
      ve('si falla al generar o al escribir, lo medido no cambia', r.fallas, [true, true]);
      check('descargar el modelo no lo olvida', r.tras_descargar[0] > 16 && r.tras_descargar[1] === 0, JSON.stringify(r.tras_descargar));
      ve('una placa rápida: 32 y 0,7 en todas', r.rapida, Array(4).fill([32, 0.7]));
      ve('la temperatura del pedido manda en los dos modos, también 0', r.pedida.map(x => x[1]), [0.4, 0]);
      ve('siempre: 16 y 0; nunca: 32 y 0,7', [r.siempre_216, r.nunca_216], [[[16, 0], [16, 0]], [[32, 0.7], [32, 0.7]]]);
      // [lenta, rápida, con la del pedido]
      ve('la del ajuste manda en los dos modos, y la del pedido sobre ella; una que no es número se ignora', r.ajuste, [[0.5, 0.5, 0.4], [0, 0, 0.4], [0, 0.7, 0.4]]);
      // [veces que procesó, veces que la leyó del disco, quedó lista]
      const d = r.disco;
      ve('otro servidor la lee del disco', d.segunda, [0, 1, true]);
      ve('otro texto de referencia: se procesa', [d.otro_texto, d.otro_texto_de_nuevo], [[1, 0, true], [0, 1, true]]);
      ve('cambia la fecha de la muestra o la versión de omnivoice: se procesa', [d.otra_fecha, d.otra_version], [[1, 0, true], [1, 0, true]]);
      ve('una guardada que no se puede leer se rehace', [d.rota, d.rota_rehecha], [[1, 0, true], [0, 1, true]]);
      ve('si no se puede guardar, queda lista igual y sin temporales', [d.sin_guardar, d.temporales], [[1, 0, true], []]);
      ve('quedan las 32 más nuevas y no toca otros archivos', [d.quedan, d.ajeno, d.ultima_queda], [32, true, [0, 1, true]]);
      ve('sin el modelo cargado no hace nada', r.sin_modelo, { lista: false });
      check('una muestra rota da su error y suelta el cerrojo', r.rota === 'muestra rota' && r.libre_despues === true, JSON.stringify(r));
      ve('una muestra que tarda más que el plazo de inactividad no descarga el modelo; después, sí', r.inactividad, [true, [false], true]);
      ve('durante una generación no espera', r.generando, [{ lista: false }, true]);
    });

    dir = tmp();
    const vb = require('../mcp-server/voicebox-server.js');

    // BE-166: se espera por estado, no por un sleep fijo.
    const esperarHasta = async (cond, ms, paso = 200) => {
      const limite = Date.now() + ms;
      while (Date.now() < limite) {
        if (await cond()) return true;
        await dormir(paso);
      }
      return Boolean(await cond());
    };

    // BE-166: cada grupo abre su propio servidor, con su home/estado/omni.
    // BE-170: `abrir` reintenta con otro puerto si el hijo no llega a /health. El
    // fallo de la CI de v1.62.0 fue un ECONNREFUSED al puerto que `puertoLibre()`
    // acababa de soltar: el servidor no había escuchado y el test siguió igual.
    const abrirUna = async (caso, config, antes) => {
      const home = path.join(dir, `home-${caso}`);
      const estado = path.join(dir, `estado-${caso}`);
      const omni = path.join(dir, `omni-${caso}`);
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify(config));
      if (antes) antes({ home, estado, omni });
      const port = await puertoLibre();
      const url = `http://127.0.0.1:${port}`;
      const hijo = spawn('python', [path.join(REPO_ROOT, 'omnivoice-server', 'servidor.py'), '--port', String(port)], {
        env: { ...process.env, OMNIVOICE_FAKE: '1', OMNIVOICE_CICLO_S: '0.3', OMNIVOICE_DIR: omni, LAGRANGE_VOICEBOX_DIR: estado, HOME: home, USERPROFILE: home },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let salio = false;
      let error = null;
      let salida = '';
      hijo.stdout.on('data', (d) => { salida += d; });
      hijo.stderr.on('data', (d) => { salida += d; });
      hijo.on('error', (err) => { error = err; salio = true; });
      hijo.on('exit', () => { salio = true; });
      return { url, hijo, home, estado, omni, salio: () => salio, error: () => error, salida: () => salida };
    };

    const cerrar = async (h) => {
      if (!h.salio()) await vb.apagarServer(h.url).catch(() => null);
      await esperarHasta(() => h.salio(), 5000);
      if (!h.salio()) {
        h.hijo.kill();
        await esperarHasta(() => h.salio(), 5000);
      }
    };

    // Espera /health o la salida del hijo, lo que pase primero: no tiene sentido
    // agotar 30 s contra un proceso que ya murió.
    const esperarServidor = async (srv, ms = 30000) => {
      const limite = Date.now() + ms;
      let ultimo = { ok: false, error: 'sin respuesta' };
      while (Date.now() < limite) {
        if (srv.salio()) return { ok: false, error: srv.error()?.message || 'el hijo salió antes de /health' };
        ultimo = await vb.salud(srv.url);
        if (ultimo.ok) return ultimo;
        await dormir(200);
      }
      return ultimo;
    };

    const abrir = async (caso, config, antes) => {
      let ultimo = null;
      for (let intento = 0; intento < 3; intento++) {
        const srv = await abrirUna(`${caso}-${intento}`, config, antes);
        const salud = await esperarServidor(srv);
        if (salud.ok) return srv;
        ultimo = { salud, srv };
        await cerrar(srv);
      }
      const detalle = ultimo?.srv?.error()?.message
        || ultimo?.srv?.salida().trim().split('\n').pop()
        || ultimo?.salud?.error
        || 'sin detalle';
      throw new Error(`servidor.py no arrancó tras 3 intentos (${caso}): ${detalle}`);
    };

    try {
      await group('servidor.py en modo FAKE: genera y escribe su estado', async () => {
        const muestra = path.join(dir, 'm-funcional.wav');
        wav(muestra, 1);
        const srv = await abrir('funcional', { voicebox_idle_unload_minutes: 10, voicebox_idle_shutdown_minutes: 0 });
        try {
          const h = await vb.esperarSalud(srv.url, 30000);
          check('responde /health', h.ok && h.info.backend === 'omnivoice', JSON.stringify(h));
          const s = await om.sintetizarOmni(srv.url, { texto: 'hola', refAudio: muestra });
          check('/generate escribe un wav', s.audioPath && fs.existsSync(s.audioPath) && Math.abs(om.duracionWav(s.audioPath) - 0.5) < 0.05, JSON.stringify(s));
          const eo = await vb.estadoOmniServidor(srv.url);
          const crudo = JSON.parse((await vb.pedir(`${srv.url}/generate`, { method: 'POST', body: { text: 'x', ref_audio: muestra } })).body);
          check('/generate dice con cuántos pasos (FEAT-271)', crudo.pasos === 32, JSON.stringify(crudo));
          check('sin temperatura en el pedido usa la del modo, y la dice (BE-216)', crudo.temperatura === 0.7, JSON.stringify(crudo));
          const estadoCrudo = async () => JSON.parse((await vb.pedir(`${srv.url}/models/status`)).body);
          const antes = (await estadoCrudo()).liviano;
          fs.writeFileSync(path.join(srv.home, '.claude', 'antigravity.json'), JSON.stringify({ omnivoice_liviano: 'siempre', voicebox_idle_unload_minutes: 10, voicebox_idle_shutdown_minutes: 0 }));
          check('y el estado dice si el próximo sale liviano, con el ajuste al día', antes === false && (await estadoCrudo()).liviano === true);
          check('la muestra queda lista por su pedido', await vb.prepararMuestraOmni(srv.url, { audioPath: muestra, refText: 'a' }) === true);
          check('una que no existe: false, sin lanzar', await vb.prepararMuestraOmni(srv.url, { audioPath: path.join(dir, 'no.wav') }) === false);
          check('modelo cargado y sin generación en curso', eo.models[0].loaded && eo.generando === false && eo.generando_desde === null);
          check('escribe su estado para la statusline', fs.existsSync(path.join(srv.estado, 'omnivoice-estado.json')));
          const r400 = await vb.pedir(`${srv.url}/generate`, { method: 'POST', body: { text: 'x', ref_audio: path.join(dir, 'no.wav') } });
          check('muestra inexistente → 400 claro, no 500', r400.status === 400 && /no existe/.test(r400.body));
        } finally {
          await cerrar(srv);
        }
      });

      await group('servidor.py en modo FAKE: mientras carga (BE-214)', async () => {
        const con = async (caso, extra, fn) => {
          Object.assign(process.env, extra);
          let srv;
          try { srv = await abrir(caso, { voicebox_idle_unload_minutes: 10, voicebox_idle_shutdown_minutes: 0 }); } finally { for (const k of Object.keys(extra)) delete process.env[k]; }
          try { await fn(srv); } finally { await cerrar(srv); }
        };
        await con('cargando', { OMNIVOICE_FAKE_CARGA_S: '2' }, async (srv) => {
          check('en reposo, no', (await vb.estadoOmniServidor(srv.url)).cargando === false);
          let corte = null;
          await vb.cargarOmniServidor(srv.url, { timeout: 400 }).catch((err) => { corte = err; });
          const eo = await vb.estadoOmniServidor(srv.url);
          check('el cliente cortó y sigue cargando', Boolean(corte) && eo.cargando === true && eo.models[0].loaded === false, JSON.stringify(eo));
          const r = await vb.cargarOmniServidor(srv.url);
          check('otro pedido espera a que termine', r.loaded === true && r.already === true, JSON.stringify(r));
          const fin = await vb.estadoOmniServidor(srv.url);
          check('terminada: cargado y ya no «cargando»', fin.cargando === false && fin.models[0].loaded === true);
          check('el corte no se anota como una carga fallida', !/load fall/.test(srv.salida()) && !/Traceback/.test(srv.salida()), srv.salida().slice(-300));
        });
        // 2 s sin uso apagan el servidor; la carga tarda 4.
        process.env.OMNIVOICE_FAKE_CARGA_S = '4';
        let lenta;
        try { lenta = await abrir('lenta', { voicebox_idle_unload_minutes: 10, voicebox_idle_shutdown_minutes: 2 / 60 }); } finally { delete process.env.OMNIVOICE_FAKE_CARGA_S; }
        try {
          const r = await vb.cargarOmniServidor(lenta.url).catch((err) => ({ error: err.message }));
          check('no se apaga por inactividad a mitad de una carga', r.loaded === true && !lenta.salio(), JSON.stringify(r));
        } finally { await cerrar(lenta); }
        const anterior = await servidorJson({ 'GET /models/status': () => [200, { models: [{ model_name: 'omnivoice', loaded: false }], generando: false }] });
        try { check('un servidor anterior no lo manda: false', (await vb.estadoOmniServidor(anterior.url)).cargando === false); } finally { await new Promise((res) => anterior.server.close(res)); }
        await con('falla', { OMNIVOICE_FAKE_CARGA_FALLA: '1' }, async (srv) => {
          const e = await vb.cargarOmniServidor(srv.url).then(() => null, (err) => err);
          check('si la carga falla, llega el motivo y no queda «cargando»', e && e.status === 500 && /carga rota/.test(e.message) && (await vb.estadoOmniServidor(srv.url)).cargando === false, e && e.message);
          const otra = await vb.cargarOmniServidor(srv.url).then(() => null, (err) => err);
          check('ni deja el cerrojo tomado', otra && otra.status === 500, otra && otra.message);
        });
        await con('generando', { OMNIVOICE_FAKE_CARGA_S: '1.5', OMNIVOICE_FAKE_GENERA_S: '4' }, async (srv) => {
          const muestra = path.join(dir, 'm-generando.wav');
          wav(muestra, 1);
          let termino = false;
          const g = om.sintetizarOmni(srv.url, { texto: 'hola', refAudio: muestra }).then(() => { termino = true; });
          check('la carga de /generate también se ve', await esperarHasta(async () => { const e = await vb.estadoOmniServidor(srv.url); return e.cargando && !e.models[0].loaded; }, 1400, 50));
          await esperarHasta(async () => (await vb.estadoOmniServidor(srv.url)).models[0].loaded, 5000, 100);
          const r = await vb.cargarOmniServidor(srv.url);
          check('con el modelo cargado, no espera a la generación', r.already === true && termino === false, JSON.stringify({ r, termino }));
          await g;
        });
      });

      await group('servidor.py en modo FAKE: cargar sin generar (FEAT-056)', async () => {
        const srv = await abrir('carga', { voicebox_idle_unload_minutes: 0.05, voicebox_idle_shutdown_minutes: 0 });
        try {
          await vb.esperarSalud(srv.url, 30000);
          let eo = await vb.estadoOmniServidor(srv.url);
          check('arranca sin modelo', eo.models[0].loaded === false);
          const r = await vb.cargarOmniServidor(srv.url);
          eo = await vb.estadoOmniServidor(srv.url);
          check('load carga sin generar', r.loaded === true && r.already === false && eo.models[0].loaded === true && eo.generando === false, JSON.stringify(r));
          check('sin escribir audio', !fs.existsSync(path.join(srv.omni, 'generations')));
          const otra = await vb.cargarOmniServidor(srv.url);
          check('es idempotente', otra.loaded === true && otra.already === true);
          // 3 s de inactividad: 3 cargas cada 0,8 s dejan 2,2 s de margen.
          for (let i = 0; i < 3; i++) { await dormir(800); await vb.cargarOmniServidor(srv.url); }
          eo = await vb.estadoOmniServidor(srv.url);
          check('cargar reinicia la inactividad', eo.models[0].loaded === true);
          const descargo = await esperarHasta(async () => {
            const e = await vb.estadoOmniServidor(srv.url);
            return e.models[0].loaded === false;
          }, 15000);
          check('y sin uso se descarga igual', descargo);
        } finally {
          await cerrar(srv);
        }
      });

      // BE-043 — /tocar mantiene vivo el server; /health no (el invariante: un
      // sondeo nunca impide el apagado por inactividad).
      await group('servidor.py en modo FAKE: /tocar sí, /health no (BE-043)', async () => {
        const srv = await abrir('tocar', { voicebox_idle_unload_minutes: 0.05, voicebox_idle_shutdown_minutes: 0.2 });
        try {
          await vb.esperarSalud(srv.url, 30000);
          const t = await vb.pedir(`${srv.url}/tocar`, { method: 'POST', body: {} });
          check('POST /tocar → 200 con loaded', t.status === 200 && JSON.parse(t.body).loaded === false, t.body);
          // 6 s tocando cada 1 s: el apagado es a los 12 s.
          for (let i = 0; i < 6 && !srv.salio(); i++) { await dormir(1000); await vb.pedir(`${srv.url}/tocar`, { method: 'POST', body: {} }).catch(() => null); }
          check('tocar a intervalos lo mantiene vivo', !srv.salio() && (await vb.salud(srv.url)).ok);
          // Ahora solo /health, cada 0,5 s: tiene que apagarse igual.
          const limite = Date.now() + 30000;
          while (Date.now() < limite && !srv.salio()) {
            await dormir(500);
            await vb.salud(srv.url).catch(() => null);
          }
          check('/health repetido no lo mantiene vivo: se apaga solo', srv.salio());
        } finally {
          await cerrar(srv);
        }
      });

      await group('servidor.py en modo FAKE: el pin de omnivoice lo mantiene', async () => {
        const muestra = path.join(dir, 'm-pin.wav');
        wav(muestra, 1);
        const srv = await abrir('pin', { voicebox_idle_unload_minutes: 0.02, voicebox_idle_shutdown_minutes: 0.06 }, ({ estado }) => {
          fs.mkdirSync(estado, { recursive: true });
          fs.writeFileSync(path.join(estado, 'pin.json'), JSON.stringify({ model: 'omnivoice' }));
        });
        try {
          await vb.esperarSalud(srv.url, 30000);
          await om.sintetizarOmni(srv.url, { texto: 'hola', refAudio: muestra });
          await dormir(3000);
          const eo = await vb.estadoOmniServidor(srv.url);
          check('fijado: sigue cargado pasada la inactividad', eo.models[0] && eo.models[0].loaded === true, JSON.stringify(eo));
        } finally {
          await cerrar(srv);
        }
      });

      // BE-166: descarga y apagado, en su propio grupo y por polling.
      await group('servidor.py en modo FAKE: descarga y se apaga por inactividad', async () => {
        const muestra = path.join(dir, 'm-ciclo.wav');
        wav(muestra, 1);
        const srv = await abrir('ciclo', { voicebox_idle_unload_minutes: 0.02, voicebox_idle_shutdown_minutes: 0.2 });
        try {
          await vb.esperarSalud(srv.url, 30000);
          await om.sintetizarOmni(srv.url, { texto: 'hola', refAudio: muestra });
          const descargo = await esperarHasta(async () => {
            const e = await vb.estadoOmniServidor(srv.url);
            return e.models[0].loaded === false;
          }, 10000);
          check('sin uso → descarga el modelo', descargo);
          // BE-166: se sondea /health mientras se espera el exit, como en el grupo 3.
          const limite = Date.now() + 30000;
          while (Date.now() < limite && !srv.salio()) {
            await dormir(500);
            await vb.salud(srv.url).catch(() => null);
          }
          check('sin modelo ni uso → se apaga solo', srv.salio());
          check('y borra su estado', !fs.existsSync(path.join(srv.estado, 'omnivoice-estado.json')));
        } finally {
          await cerrar(srv);
        }
      });
    } finally { removeFixture(dir); }
  }

  process.exit(report() ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
