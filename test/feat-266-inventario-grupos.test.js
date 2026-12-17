/**
 * FEAT-266 S2 — Los grupos voz, motores y cuentas, servicios y archivos; `armar` entero contra el contrato v2; la ruta
 * GET /api/v2/instalacion. Todo en carpetas temporales con lo demás inyectado: ni Voicebox, ni KeePassXC, ni el daemon.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { check, group, report } = require('./lib/assert');
const { grupoVoz, repoDeMotor } = require('../mcp-server/inventario/voz.js');
const { grupoMotores } = require('../mcp-server/inventario/motores.js');
const { grupoServicios } = require('../mcp-server/inventario/servicios.js');
const { armar, buscar } = require('../mcp-server/inventario/index.js');
const inst = require('../mcp-server/lib/instalaciones.js');

const borrar = (d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); } catch {} };
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat266g-'));
const escribir = (p, t = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const por = (g, nombre) => g.elementos.find((e) => e.nombre === nombre);
const SECRETO = 'sk-SECRETO-literal-1234567890';

(async () => {
  await group('voz: Voicebox, OmniVoice y la caché de Hugging Face', () => {
    const home = path.join(raiz, 'h1');
    const env = { HF_HUB_CACHE: path.join(raiz, 'hub'), VOICEBOX_DIR: path.join(raiz, 'vb'), OMNIVOICE_DIR: path.join(raiz, 'omni'), USERPROFILE: home };
    escribir(path.join(env.VOICEBOX_DIR, 'backends', 'cuda', 'voicebox-server-cuda.exe'));
    fs.mkdirSync(path.join(env.VOICEBOX_DIR, 'profiles', 'uno'), { recursive: true });
    fs.mkdirSync(path.join(env.VOICEBOX_DIR, 'profiles', 'dos'), { recursive: true });
    escribir(path.join(env.HF_HUB_CACHE, 'models--Qwen--Qwen3-TTS-12Hz-1.7B-Base', 'snapshots', 'r1', 'model.safetensors'), '12345');
    escribir(path.join(env.HF_HUB_CACHE, 'models--hexgrad--Kokoro-82M', 'snapshots', 'r1', 'k.pth'), '1234567');
    fs.mkdirSync(path.join(env.HF_HUB_CACHE, 'models--Qwen--Qwen3-TTS-12Hz-0.6B-Base', 'snapshots', 'r1'), { recursive: true });
    const config = { voice_setup: {
      defaults: { es: { audio: { provider: 'omnivoice', profile: 'Marie' } } },
      fallbacks: { es: [{ provider: 'voicebox', engine: 'qwen', model_size: '0.6B', profile: 'P' }, { provider: 'voicebox', engine: 'qwen', model_size: '1.7B', profile: 'Q' }, { provider: 'voicebox', engine: 'raro', profile: 'R' }] }
    } };
    const g = grupoVoz({ config, env, home });
    check('el repo de cada motor', repoDeMotor('qwen', '1.7B') === 'Qwen/Qwen3-TTS-12Hz-1.7B-Base' && repoDeMotor('qwen_custom_voice', '0.6B') === 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice' && repoDeMotor('kokoro') === null);
    check('Voicebox: el backend cuda está', por(g, 'Voicebox (backend)').estado === 'presente' && /cuda/.test(por(g, 'Voicebox (backend)').ruta));
    check('Voicebox: cuenta los perfiles (sin abrir su base)', /2 perfiles/.test(por(g, 'Voicebox (perfiles de voz)').detalle));
    check('el modelo 1.7B está, con tamaño', por(g, 'Qwen/Qwen3-TTS-12Hz-1.7B-Base').estado === 'presente' && por(g, 'Qwen/Qwen3-TTS-12Hz-1.7B-Base').tamano === 5);
    check('el 0.6B sin archivos bajados falta, y lo baja Voicebox', por(g, 'Qwen/Qwen3-TTS-12Hz-0.6B-Base').estado === 'falta' && /Voicebox/.test(por(g, 'Qwen/Qwen3-TTS-12Hz-0.6B-Base').detalle));
    check('un motor desconocido va a avisos, no se inventa un repo', g.avisos.some((a) => /motor raro/.test(a)));
    check('OmniVoice sin instalar: entorno y modelo faltan, con npm run omnivoice:install', por(g, 'OmniVoice (entorno de Python)').estado === 'falta' && /omnivoice:install/.test(por(g, 'OmniVoice (modelo k2-fsa/OmniVoice)').detalle));
    check('«sin uso»: Kokoro, que ninguna voz pide, con su tamaño; y el aviso de caché compartida', g.sin_uso.some((x) => x.tipo === 'hf:hexgrad/Kokoro-82M' && x.tamano === 7) && g.avisos.some((a) => /compartida/.test(a)));
    check('«sin uso» no repite lo pedido', !g.sin_uso.some((x) => /1\.7B-Base|0\.6B-Base/.test(x.tipo)));
  });

  await group('motores y cuentas: sin leer ningún secreto', () => {
    const home = path.join(raiz, 'h2');
    escribir(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [inst.PLUGIN_EXACTO]: [{ scope: 'user', version: '4.15.0', installPath: 'x' }] } }));
    fs.mkdirSync(path.join(home, '.claude-otra'), { recursive: true });
    const config = { motores: { cuentas: { trabajo: { configDir: '~/.claude-work' } }, roles: { alma: { motor: 'opencode-go', modelo: 'm', esfuerzo: 'high' }, cast: { motor: 'claude', modelo: 'haiku' }, plan: { motor: 'deepseek' } } } };
    const g = grupoMotores({
      config, home,
      envBridge: { OPENCODE_GO_API_KEY: SECRETO, DEEPSEEK_API_KEY: 'keepassxc:deepseek' },
      resolverAgy: () => 'agy.exe', resolverClaude: () => ({ ok: true, bin: path.join(home, 'claude.exe') }), buscar: () => null
    });
    const json = JSON.stringify(g);
    check('el valor de un secreto nunca sale', !json.includes(SECRETO) && !json.includes(SECRETO.slice(3, 15)));
    check('la clave literal está presente', por(g, 'Clave de OpenCode Go').estado === 'presente');
    check('la de KeePassXC sin leer es desconocida, no falta', por(g, 'Clave de DeepSeek').estado === 'desconocido' && /keepassxc:deepseek/.test(por(g, 'Clave de DeepSeek').detalle));
    check('los tokens de descarga: la referencia por defecto, desconocidos', por(g, 'Token de Hugging Face (descargas)').estado === 'desconocido' && /referencia por defecto/.test(por(g, 'Token de Civitai (descargas)').detalle));
    check('agy sin ruta absoluta ni rol que lo use: no-configurado', por(g, 'Antigravity CLI (agy)').estado === 'no-configurado');
    check('las cuentas: principal con su versión, trabajo falta, la .claude-otra del home aparece',
      /4\.15\.0/.test(por(g, 'Cuenta principal').detalle) && por(g, 'Cuenta trabajo').estado === 'falta' && por(g, 'Cuenta claude-otra').estado === 'presente');
    check('roles: alma (Go con clave literal) presente, cast (claude) presente, plan (deepseek en KeePassXC) desconocido',
      por(g, 'Rol alma').estado === 'presente' && por(g, 'Rol cast').estado === 'presente' && por(g, 'Rol plan').estado === 'desconocido');
    check('opencode, opcional', por(g, 'opencode').estado === 'no-configurado');
  });

  await group('servicios y archivos', () => {
    const home = path.join(raiz, 'h3');
    const datos = path.join(raiz, 'datos');
    escribir(path.join(datos, 'state.json'), '{}');
    escribir(path.join(datos, '.env'), `OPENCODE_GO_API_KEY=${SECRETO}`);
    escribir(path.join(home, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'node C:/x/mcp-server/fanout-statusline.js' } }));
    const rutaConfig = path.join(home, '.claude', 'antigravity.json');
    escribir(rutaConfig, '{}');
    const g = grupoServicios({ home, datos, envArchivo: path.join(datos, '.env'), daemon: { vivo: true, pid: 4242 }, rutaConfig, memoria: () => null });
    check('el daemon corre, con su pid', por(g, 'Daemon de Telegram (bridge)').estado === 'presente' && /4242/.test(por(g, 'Daemon de Telegram (bridge)').detalle));
    check('el .env está y no se muestra', por(g, '.env del bridge').estado === 'presente' && !JSON.stringify(g).includes(SECRETO));
    check('memoria sin configurar', por(g, 'Servicio de memoria (mcp-memory)').estado === 'no-configurado');
    check('la statusline es la de Lagrange', por(g, 'Statusline de Lagrange').estado === 'presente');
    check('la carpeta de datos, con tamaño', por(g, 'Datos del bridge (estado, buzones, encargos, historia)').tamano > 0);
    const g2 = grupoServicios({ home: path.join(raiz, 'vacio'), datos: null, daemon: { vivo: false, motivo: 'sin-lock' }, rutaConfig: path.join(raiz, 'no.json'), memoria: () => { throw new Error('x'); } });
    check('sin lock: el daemon no-configurado; sin config: falta; una memoria que tira no rompe el grupo',
      por(g2, 'Daemon de Telegram (bridge)').estado === 'no-configurado' && por(g2, 'Configuración (antigravity.json)').estado === 'falta' && por(g2, 'Servicio de memoria (mcp-memory)').estado === 'no-configurado');
    // Lagrange Desktop (pista J): solo en Windows, por su carpeta en LOCALAPPDATA y el exe de term\origen.json.
    const lad = path.join(raiz, 'lad');
    const conDesktop = (env, plataforma = 'win32') => grupoServicios({ home, env, datos: null, rutaConfig, memoria: () => null, plataforma });
    const dsk = (g) => g.elementos.find((e) => e.id === 'servicios:desktop');
    check('en otro sistema no se lista', !dsk(conDesktop({ LOCALAPPDATA: lad }, 'linux')));
    const sin = dsk(conDesktop({ LOCALAPPDATA: lad }));
    check('sin la carpeta: no-configurado, con la pista J', sin.estado === 'no-configurado' && sin.pista === 'J' && sin.ruta === null && /pista J/.test(sin.detalle));
    check('sin LOCALAPPDATA: desconocido', dsk(conDesktop({})).estado === 'desconocido');
    const base = path.join(lad, 'Lagrange Desktop');
    escribir(path.join(base, 'term', 'ajustes.json'), '{}');
    const soloDatos = conDesktop({ LOCALAPPDATA: lad });
    check('con la carpeta y sin origen.json: presente, la carpeta como ruta y en carpetas', dsk(soloDatos).estado === 'presente' && dsk(soloDatos).ruta === base && /origen\.json/.test(dsk(soloDatos).detalle) && soloDatos.carpetas.some((c) => c.ruta === base && c.existe));
    const exe = path.join(raiz, 'build', 'lagrange-term.exe');
    escribir(exe, 'MZ');
    escribir(path.join(base, 'term', 'origen.json'), JSON.stringify({ ruta: exe, escrito: 1 }));
    const conExe = dsk(conDesktop({ LOCALAPPDATA: lad }));
    check('con origen.json: el exe como ruta', conExe.estado === 'presente' && conExe.ruta === exe && conExe.detalle === null);
    const otro = path.join(raiz, 'build', 'cmd.exe');
    escribir(otro, 'MZ');
    escribir(path.join(base, 'term', 'origen.json'), JSON.stringify({ ruta: otro }));
    check('un origen que no es lagrange-term.exe no cuenta', dsk(conDesktop({ LOCALAPPDATA: lad })).ruta === base);
    escribir(path.join(base, 'term', 'origen.json'), '{roto');
    check('un origen.json roto no rompe el grupo', dsk(conDesktop({ LOCALAPPDATA: lad })).estado === 'presente');
  });

  await group('armar: los cuatro grupos, contra el contrato v2', async () => {
    const home = path.join(raiz, 'h4');
    fs.mkdirSync(home, { recursive: true });
    const inv = await armar({
      home, env: { USERPROFILE: home, HF_HUB_CACHE: path.join(raiz, 'hub'), VOICEBOX_DIR: path.join(raiz, 'vb'), OMNIVOICE_DIR: path.join(raiz, 'omni') },
      config: { motores: { roles: {} } }, rutaConfig: path.join(home, '.claude', 'antigravity.json'),
      bridge: { datos: null, envArchivo: null, envBridge: { DEEPSEEK_API_KEY: SECRETO }, daemon: null },
      motores: { resolverAgy: () => null, resolverClaude: () => ({ ok: false, motivo: 'no' }), buscar: () => null }
    });
    check('cuatro grupos en orden', inv.grupos.map((g) => g.id).join() === 'imagenes,voz,motores,servicios');
    check('ningún secreto en todo el inventario', !JSON.stringify(inv).includes(SECRETO));
    const { cargarContrato, validar } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'esquema.js')).href);
    const errores = validar(cargarContrato(), 'instalacion', { ok: true, ...inv });
    check('valida contra el agregado instalacion', errores.length === 0, errores.slice(0, 3).join(' | '));
    const malo = JSON.parse(JSON.stringify({ ok: true, ...inv }));
    malo.grupos[0].elementos[0].estado = 'roto';
    check('un estado inventado no valida', validar(cargarContrato(), 'instalacion', malo).length > 0);
    check('buscar un elemento por id', buscar(inv, 'imagenes:comfyui') && buscar(inv, 'nada') === null);
    const roto = await armar({ home, env: {}, config: { imagenes: 5, voice_setup: { defaults: { es: { audio: { provider: 'voicebox', engine: 'qwen' } } } } }, rutaConfig: 'x', bridge: { datos: null, envArchivo: null, envBridge: {}, daemon: null }, motores: { resolverAgy: () => { throw new Error('el resolvedor explotó'); }, resolverClaude: () => ({ ok: false }), buscar: () => null } });
    const m = roto.grupos.find((g) => g.id === 'motores');
    check('un grupo que tira queda vacío con su error, y los demás siguen', m.elementos.length === 0 && /el resolvedor explotó/.test(m.avisos[0]) && roto.grupos.length === 4);
  });

  await group('la ruta GET /api/v2/instalacion', async () => {
    const { rutasLecturaV2 } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'lecturas.js')).href);
    const base = { nucleo: {}, estadoDeCarriles: () => ({}), recorte: 10, arranque: 'a' };
    const sin = rutasLecturaV2(base);
    check('sin inventario no hay ruta', !sin.some((r) => r.patron.test('/api/v2/instalacion')));
    let llamadas = 0;
    const con = rutasLecturaV2({ ...base, inventario: async () => { llamadas++; return { version: 1, generado: 'g', grupos: [], avisos: [] }; } });
    const r = con.find((x) => x.metodo === 'GET' && x.patron.test('/api/v2/instalacion'));
    check('con inventario, la ruta existe (y con / al final)', r && r.patron.test('/api/v2/instalacion/'));
    check('armar la lista de rutas no arma el inventario', llamadas === 0);
    const resp = await r.fn({});
    check('cada pedido lo arma una vez y responde ok', llamadas === 1 && resp.ok === true && resp.version === 1);
  });

  borrar(raiz);
  report();
})();
