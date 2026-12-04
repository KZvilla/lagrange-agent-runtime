/**
 * BE-187 — Los tests corren sin home real.
 *
 * `test/lib/home-falso.js` mueve HOME, USERPROFILE, LOCALAPPDATA y APPDATA a un temporal de la corrida; las entradas
 * de tests (assert, cierre, mcp-client, entorno-de-tests, el harness y el runner del bridge, test-mcp) lo usan, y un
 * control estático exige que toda suite aísle antes de cargar producción.
 */
const { check, group, report } = require('./lib/assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { armarHomeFalso, homeRealDelUsuario, temporalDe, MARCA } = require('./lib/home-falso');
const { usoTemporalNecesario } = require('./lib/mcp-client');
const { crear } = require('./lib/control-aislacion');
const { entornoDeTests } = require('../scripts/entorno-de-tests.js');
const { rutaAsociacion } = require('../mcp-server/lib/keepassxc.js');

const REPO = path.join(__dirname, '..');
const mismo = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const dentro = (hijo, padre) => path.resolve(hijo).toLowerCase().startsWith(path.resolve(padre).toLowerCase() + path.sep);
const real = homeRealDelUsuario();
const temporales = [];
process.once('exit', () => { for (const d of temporales) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temporales.push(d); return d; };

(async () => {
  await group('esta suite ya corre sin home real (assert.js lo armó)', () => {
    check('LAGRANGE_TESTS_HOME fijado y existe', Boolean(process.env[MARCA]) && fs.existsSync(process.env[MARCA]));
    check('os.homedir() no es el home real', !mismo(os.homedir(), real), os.homedir());
    check('HOME y USERPROFILE apuntan al home falso (o a uno movido encima)', ![process.env.HOME, process.env.USERPROFILE].some((h) => h && mismo(h, real)));
    if (process.platform === 'win32') check('LOCALAPPDATA no es el real', !dentro(process.env.LOCALAPPDATA, real) || dentro(process.env.LOCALAPPDATA, process.env[MARCA]));
    check('sin XDG_* en el proceso', !Object.keys(process.env).some((k) => /^XDG_(CONFIG|STATE|DATA)_HOME$/i.test(k)));
  });

  await group('armarHomeFalso: un home nuevo', () => {
    const base = { PATH: process.env.PATH, HOME: 'C:\\real', USERPROFILE: 'C:\\real', LocalAppData: 'C:\\real\\AppData\\Local', APPDATA: 'C:\\real\\AppData\\Roaming', XDG_CONFIG_HOME: '/x', xdg_state_home: '/y', XDG_DATA_HOME: '/z', OTRA: '1' };
    const r = armarHomeFalso(base, { pythonReal: null });
    temporales.push(r.home);
    check('crea lagrange-home-* en el temporal', path.basename(r.home).startsWith('lagrange-home-') && fs.existsSync(r.home));
    check('HOME y USERPROFILE al home falso', r.env.HOME === r.home && r.env.USERPROFILE === r.home);
    check('LOCALAPPDATA y APPDATA a sus subcarpetas, que existen', r.env.LOCALAPPDATA === path.join(r.home, 'AppData', 'Local') && fs.existsSync(r.env.LOCALAPPDATA) && fs.existsSync(r.env.APPDATA));
    check('sin la clave real con otra capitalización (LocalAppData)', !('LocalAppData' in r.env));
    check('sin XDG_*, tampoco en minúsculas', !Object.keys(r.env).some((k) => /^XDG_/i.test(k)));
    check('marca LAGRANGE_TESTS_HOME', r.env[MARCA] === r.home);
    check('el resto del env intacto', r.env.OTRA === '1' && r.env.PATH === process.env.PATH);
    check('no fija identidad de git (S0: no hace falta)', !Object.keys(r.env).some((k) => /^GIT_/.test(k)));
    check('no toca el objeto recibido', base.HOME === 'C:\\real' && base.XDG_CONFIG_HOME === '/x');
    r.limpiar();
    check('limpiar() lo borra', !fs.existsSync(r.home));
    r.limpiar();
    check('limpiar() dos veces no tira', true);
  });

  await group('armarHomeFalso: heredado', () => {
    const fixture = tmp('be187-fixture-');
    const env = { [MARCA]: process.env[MARCA], HOME: fixture, USERPROFILE: fixture, XDG_STATE_HOME: '/y' };
    const r = armarHomeFalso(env);
    check('no crea otro: devuelve el heredado', r.home === process.env[MARCA]);
    check('no pisa el HOME que la suite movió encima', r.env.HOME === fixture && r.env.USERPROFILE === fixture);
    check('borra los XDG_* igual (D1 regla 2)', !('XDG_STATE_HOME' in r.env));
    r.limpiar();
    check('limpiar() no borra el heredado', fs.existsSync(process.env[MARCA]));
  });

  await group('Python: la junction a la carpeta real, sin tocarla al limpiar (S0 §3)', () => {
    const pyReal = tmp('be187-python-real-');
    fs.mkdirSync(path.join(pyReal, 'pythoncore-3.15-64'));
    fs.writeFileSync(path.join(pyReal, 'pythoncore-3.15-64', 'python.exe'), 'x');
    const r = armarHomeFalso({ PATH: '' }, { pythonReal: pyReal });
    const enlace = path.join(r.env.LOCALAPPDATA, 'Python');
    check('el home falso ve los runtimes instalados', fs.existsSync(path.join(enlace, 'pythoncore-3.15-64', 'python.exe')));
    check('es un enlace, no una copia', fs.lstatSync(enlace).isSymbolicLink());
    r.limpiar();
    check('limpiar() borra el home', !fs.existsSync(r.home));
    check('y la carpeta real sigue entera', fs.existsSync(path.join(pyReal, 'pythoncore-3.15-64', 'python.exe')));
    const sin = armarHomeFalso({ PATH: '' }, { pythonReal: null });
    check('sin Python, no hay enlace', !fs.existsSync(path.join(sin.env.LOCALAPPDATA, 'Python')));
    sin.limpiar();
  });

  await group('entornoDeTests', () => {
    const sinMarca = { ...process.env, XDG_CONFIG_HOME: '/x' };
    delete sinMarca[MARCA];
    delete sinMarca.LAGRANGE_TESTS_AISLADOS;
    const a = entornoDeTests(sinMarca);
    check('arma un home falso nuevo', Boolean(a.env[MARCA]) && a.env[MARCA] !== process.env[MARCA] && a.env.HOME === a.env[MARCA]);
    check('sin XDG_*', !('XDG_CONFIG_HOME' in a.env));
    const b = entornoDeTests(a.env);
    check('un entorno ya aislado se hereda con su home', b.env[MARCA] === a.env[MARCA] && b.env.HOME === a.env.HOME);
    const sinHome = { ...a.env };
    delete sinHome[MARCA];
    const c = entornoDeTests(sinHome);
    check('aislado sin home falso: yaAislado() no alcanza, arma uno', Boolean(c.env[MARCA]) && c.env[MARCA] !== a.env[MARCA]);
    const fixture = tmp('be187-fixture-');
    const d = entornoDeTests({ ...process.env, HOME: fixture, USERPROFILE: fixture }, { respetarDataDir: true });
    check('con el home heredado no pisa el HOME movido por la suite', d.env.HOME === fixture && d.env.USERPROFILE === fixture);
    const hijo = spawnSync(process.execPath, ['-e', 'process.stdout.write(require("os").homedir())'], { env: a.env, encoding: 'utf8' });
    check('os.homedir() en un hijo es el home falso', mismo(hijo.stdout, a.env[MARCA]), hijo.stdout);
    const homeA = a.env[MARCA];
    a.limpiar();
    c.limpiar();
    d.limpiar();
    check('limpiar() borra el home falso', !fs.existsSync(homeA));
  });

  await group('BE-188 D1: el home falso también es el temporal de la corrida', () => {
    const marca = process.env[MARCA];
    check('os.tmpdir() de la suite queda dentro del home falso', dentro(os.tmpdir(), marca), os.tmpdir());
    const propio = fs.mkdtempSync(path.join(os.tmpdir(), 'be188-'));
    check('un mkdtemp de la suite no cae en el TEMP real', dentro(propio, marca));
    const hijo = spawnSync(process.execPath, ['-e', 'process.stdout.write(require("os").tmpdir())'], { env: process.env, encoding: 'utf8' });
    check('ni el de un hijo', dentro(hijo.stdout, marca), hijo.stdout);

    const base = { PATH: process.env.PATH, TEMP: 'C:\\real\\Temp', tmp: 'C:\\real\\Temp', TmpDir: '/real/tmp' };
    const r = armarHomeFalso(base, { pythonReal: null });
    temporales.push(r.home);
    const temp = path.join(r.home, 'Temp');
    check('TEMP, TMP y TMPDIR a <home>/Temp, que existe', r.env.TEMP === temp && r.env.TMP === temp && r.env.TMPDIR === temp && fs.existsSync(temp));
    check('sin las claves reales con otra capitalización', !('tmp' in r.env) && !('TmpDir' in r.env));
    check('el home se creó en el temporal de quien lo arma', mismo(path.dirname(r.home), os.tmpdir()));
    fs.mkdirSync(path.join(temp, 'una-suite-que-no-limpia-x'));
    r.limpiar();
    check('limpiar() se lleva el temporal con lo que haya adentro', !fs.existsSync(temp));

    const fixture = tmp('be188-temp-de-la-suite-');
    const h = armarHomeFalso({ [MARCA]: marca, TEMP: fixture, TMP: fixture, TMPDIR: fixture });
    check('heredado: no pisa un TEMP que la suite movió encima', h.env.TEMP === fixture && h.env.TMP === fixture && h.env.TMPDIR === fixture);
  });

  await group('BE-188: temporalDe sigue el orden de os.tmpdir()', () => {
    check('Windows: TEMP antes que TMP', temporalDe({ TMP: 'C:\\b', TEMP: 'C:\\a' }, 'win32') === path.resolve('C:\\a'));
    check('Windows: TMP si no hay TEMP, sin distinguir mayúsculas', temporalDe({ tmp: 'C:\\b' }, 'win32') === path.resolve('C:\\b'));
    check('Windows ignora TMPDIR', temporalDe({ TMPDIR: 'C:\\c', TEMP: 'C:\\a' }, 'win32') === path.resolve('C:\\a'));
    // Auditoría b2a6ab F1 — Sin TEMP ni TMP, Windows no toma TMPDIR de respaldo: cae al del proceso.
    check('Windows ignora TMPDIR aunque falten TEMP y TMP', temporalDe({ TMPDIR: 'C:\\c' }, 'win32') === path.resolve(os.tmpdir()));
    check('POSIX: TMPDIR primero', temporalDe({ TEMP: '/a', TMP: '/b', TMPDIR: '/c' }, 'linux') === path.resolve('/c'));
    // Auditoría b2a6ab F2 — En POSIX las variables distinguen mayúsculas, como en os.tmpdir().
    check('POSIX distingue mayúsculas', temporalDe({ tmpdir: '/a', TMP: '/b' }, 'linux') === path.resolve('/b'));
    check('sin ninguna, el del proceso', temporalDe({}) === path.resolve(os.tmpdir()));
  });

  await group('BE-188: entornoDeTests arma la raíz en el temporal del hijo', () => {
    const sinMarca = { ...process.env };
    delete sinMarca[MARCA];
    delete sinMarca.LAGRANGE_TESTS_AISLADOS;
    const a = entornoDeTests(sinMarca);
    const raiz = path.dirname(a.env.TELEGRAM_BRIDGE_DATA_DIR);
    check('la raíz lagrange-tests-* cuelga del TEMP del hijo', mismo(path.dirname(raiz), a.env.TEMP) && path.basename(raiz).startsWith('lagrange-tests-'));
    check('y queda dentro del home falso que arma', dentro(raiz, a.env[MARCA]));
    const b = entornoDeTests(a.env);
    check('evaluado desde el hijo, yaAislado lo reconoce: mismo data dir', b.env.TELEGRAM_BRIDGE_DATA_DIR === a.env.TELEGRAM_BRIDGE_DATA_DIR);
    const sinGuarda = { ...sinMarca, TELEGRAM_BRIDGE_DATA_DIR: tmp('be188-dd-') };
    delete sinGuarda.LAGRANGE_TESTS_HOME_CONFIG; // la de assert.js se hereda a propósito (BE-186)
    const d = entornoDeTests(sinGuarda, { respetarDataDir: true });
    check('con dataDir del test, la guarda va al TEMP del hijo', dentro(d.env.LAGRANGE_TESTS_HOME_CONFIG, d.env[MARCA]));
    const homeA = a.env[MARCA];
    const homeD = d.env[MARCA];
    b.limpiar();
    a.limpiar();
    d.limpiar();
    check('limpiar() borra home, temporal y raíz juntos', !fs.existsSync(homeA) && !fs.existsSync(raiz) && !fs.existsSync(homeD));
  });

  await group('keepassxc con un env sintético cae en el home falso (el origen de este plan)', () => {
    const ruta = rutaAsociacion({});
    check('la asociación no apunta al home real', !dentro(ruta, real) || dentro(ruta, process.env[MARCA]), ruta);
  });

  await group('mcp-client: el archivo de uso por servidor (auditoría 806e42, F1)', () => {
    const marca = process.env[MARCA];
    check('home falso de la corrida → archivo propio', usoTemporalNecesario({ [MARCA]: marca, HOME: marca, USERPROFILE: marca }));
    check('home real → archivo propio (como FEAT-179)', usoTemporalNecesario({ HOME: real, USERPROFILE: real }));
    const fixture = tmp('be187-fixture-');
    check('home movido por la suite → usa el suyo', !usoTemporalNecesario({ [MARCA]: marca, HOME: fixture, USERPROFILE: fixture }));
    check('LAGRANGE_USAGE_FILE fijado → se respeta', !usoTemporalNecesario({ [MARCA]: marca, HOME: marca, LAGRANGE_USAGE_FILE: 'x' }));
  });

  await group('control estático: toda suite aísla antes de cargar producción', () => {
    const fallas = crear(REPO).fallas();
    check('ninguna suite ni ayudante falla', fallas.length === 0, fallas.map((f) => `${f.archivo} (prod ${f.primeraProduccion && f.primeraProduccion.destino}:${f.primeraProduccion && f.primeraProduccion.linea})`).join('; '));

    // Suites sintéticas, en un repo de juguete con la misma forma.
    const raiz = tmp('be187-control-');
    for (const d of ['test/lib', 'mcp-server', 'telegram-bridge/test']) fs.mkdirSync(path.join(raiz, d), { recursive: true });
    fs.writeFileSync(path.join(raiz, 'telegram-bridge', 'package.json'), '{"type":"module"}');
    for (const f of ['test/lib/assert.js', 'test/lib/home-falso.js', 'mcp-server/x.js', 'telegram-bridge/test/harness.js', 'telegram-bridge/bot.js']) fs.writeFileSync(path.join(raiz, f), '');
    const casos = {
      'test/bien.test.js': ["require('./lib/assert');", "require('../mcp-server/x.js');"],
      'test/invertida.test.js': ["require('../mcp-server/x.js');", "require('./lib/assert');"],
      'test/path-join.test.js': ["const path = require('path');", "require(path.join(__dirname, '..', 'mcp-server', 'x.js'));", "require('./lib/assert');"],
      'test/sin-aislar.test.js': ["require('../mcp-server/x.js');"],
      'telegram-bridge/test/esm-bien.test.js': ["import './harness.js';", "import '../bot.js';"],
      'telegram-bridge/test/esm-invertida.test.js': ["import '../bot.js';", "import './harness.js';"],
      'telegram-bridge/test/esm-dinamico.test.js': ["const m = await import('../bot.js');"],
      'telegram-bridge/test/esm-dinamico-bien.test.js': ["import './harness.js';", "const m = await import('../bot.js');"],
      'test/comentado.test.js': ["// require('./lib/assert');", "require('../mcp-server/x.js');"],
      'test/comentado-al-final.test.js': ["const a = 1; // require('./lib/assert');", "require('../mcp-server/x.js');"],
      'telegram-bridge/test/esm-comentado.test.js': ["// import './harness.js';", "import '../bot.js';"],
      'test/home-falso-sin-llamar.test.js': ["const { MARCA } = require('./lib/home-falso');", "require('../mcp-server/x.js');"],
      'test/home-falso-llamado.test.js': ["require('./lib/home-falso').asegurarHomeFalso();", "require('../mcp-server/x.js');"],
      'test/url-en-string.test.js': ["require('./lib/assert');", "const u = 'http://x/y';", "require('../mcp-server/x.js');"]
    };
    for (const [f, lineas] of Object.entries(casos)) fs.writeFileSync(path.join(raiz, f), lineas.join('\n'));
    const c = crear(raiz);
    const ok = (f) => c.revisar(path.join(raiz, f)).ok;
    check('aisla y después carga producción: pasa', ok('test/bien.test.js'));
    check('producción antes del arnés: falla', !ok('test/invertida.test.js'));
    check('require(path.join(__dirname, …)) cuenta como producción', !ok('test/path-join.test.js'));
    check('producción sin arnés: falla', !ok('test/sin-aislar.test.js'));
    check('ESM con el harness primero: pasa', ok('telegram-bridge/test/esm-bien.test.js'));
    check('ESM con producción antes del harness (rutas relativas ../bot.js): falla', !ok('telegram-bridge/test/esm-invertida.test.js'));
    check('ESM con import() dinámico sin harness: falla', !ok('telegram-bridge/test/esm-dinamico.test.js'));
    check('ESM con harness estático e import() dinámico después: pasa', ok('telegram-bridge/test/esm-dinamico-bien.test.js'));
    check('un arnés comentado con // no cuenta (auditoría 6af772, F1)', !ok('test/comentado.test.js'));
    check('tampoco en un comentario al final de una línea', !ok('test/comentado-al-final.test.js'));
    check('ni el import del harness comentado en ESM', !ok('telegram-bridge/test/esm-comentado.test.js'));
    check('home-falso sin asegurarHomeFalso() no aísla (auditoría 6af772, F2)', !ok('test/home-falso-sin-llamar.test.js'));
    check('require(home-falso).asegurarHomeFalso() sí', ok('test/home-falso-llamado.test.js'));
    check('un // dentro de una URL no se toma como comentario', ok('test/url-en-string.test.js'));
  });

  report();
})().catch((err) => { console.error(err); process.exit(1); });
