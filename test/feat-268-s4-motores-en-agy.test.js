/**
 * FEAT-268 S4 — `plan`, `review` y `audit` dentro de agy (`LAGRANGE_HOST=agy`), siempre por OpenCode Go:
 * - el interruptor `agy_motores_en_agy` (apagado, solo global) en `tools/list`, `tools/call` y `set_config`;
 * - los argumentos: motor fijo, carpeta obligatoria, plazo de agy, y lo que se rechaza;
 * - el turno: una corrida por vez entre procesos;
 * - el instalador: el plazo en la entrada y un `mcp_config.json` de 0 bytes.
 * Ninguna prueba lanza agy (binario falso con captura) ni llama a Go (sin key).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const { startServer } = require('./lib/mcp-client');
const { temporalQueSeBorra } = require('./lib/temporales');

const RAIZ = path.join(__dirname, '..');
const RUTA_MODULO = path.join(RAIZ, 'mcp-server', 'lib', 'motores-en-agy.js');
const enAgy = require(RUTA_MODULO);
const porHost = require(path.join(RAIZ, 'mcp-server', 'lib', 'herramientas-por-host.js'));
const { loadConfig } = require(path.join(RAIZ, 'mcp-server', 'lib', 'config.js'));
const SCRIPT_INSTALL = path.join(RAIZ, 'scripts', 'agy-plugin.mjs');

const texto = (r) => ((r && r.result && r.result.content) || (r && r.content) || []).map((c) => c.text || '').join('\n');
const esError = (r) => Boolean(r && ((r.result && r.result.isError) || r.isError));
const SIEMPRE = ['audit_queue', 'status', 'usage'];
const CON_MOTORES = [...SIEMPRE, 'audit', 'plan', 'review'].sort();
const LLAMADAS = { plan: { task: 'x' }, review: { review_target: 'git diff' }, audit: { target: 'EL PLAN', audit_mode: 'plan' } };
const CARPETA = process.platform === 'win32' ? 'C:\\proyecto' : '/proyecto';

function repo() {
  const dir = fs.realpathSync(temporalQueSeBorra('feat268s4-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'uno\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'inicio');
  return dir;
}

/** Un servidor con su home y, si se pide, con la configuración global y el plazo de agy. */
async function conServidor({ config = null, host = 'agy', plazo = '1800', modo = 'manual', home = temporalQueSeBorra('feat268s4-home-') }, fn) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  if (config) fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify(config));
  const capture = path.join(home, 'capture.jsonl');
  fs.writeFileSync(capture, '');
  const s = startServer({
    cwd: home, captureFile: capture,
    env: {
      LAGRANGE_HOST: host, LAGRANGE_PLAZO_MCP_S: plazo, LAGRANGE_AGY_MODO: modo, HOME: home, USERPROFILE: home,
      TELEGRAM_BRIDGE_DATA_DIR: path.join(home, 'datos'), CLAUDE_CONFIG_DIR: null, OPENCODE_GO_API_KEY: null, DEEPSEEK_API_KEY: null
    }
  });
  try {
    await s.initialize({ name: 'antigravity-client', version: 'v1.0.0' }, '2025-11-25');
    const nombres = async () => ((await s.listTools()).result.tools || []);
    const llamar = (name, args) => s.request('tools/call', { name, arguments: args });
    const lanzamientos = () => fs.readFileSync(capture, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.args && !c.event);
    return await fn({ nombres, llamar, lanzamientos, home });
  } finally { await s.stop(); }
}

async function main() {
  await group('lista por host (puro)', () => {
    const todas = ['run', 'audit_queue', 'status', 'usage', 'plan', 'review', 'audit', 'research'].map((name) => ({ name }));
    const ve = (op) => porHost.visibles('agy', todas, op).map((t) => t.name).sort().join();
    check('sin el interruptor, las tres de siempre', ve() === SIEMPRE.join() && ve({ motores: false }) === SIEMPRE.join());
    check('con el interruptor, plan, review y audit de más', ve({ motores: true }) === CON_MOTORES.join(), ve({ motores: true }));
    check('run y research siguen fuera', !porHost.permitida('agy', 'run', { motores: true }) && !porHost.permitida('agy', 'research', { motores: true }));
    check('el rechazo de audit nombra el interruptor', /agy_motores_en_agy/.test(porHost.textoNoDisponible('agy', 'audit')));
    check('el de run lista lo que de verdad está', /audit_queue, status, usage\)/.test(porHost.textoNoDisponible('agy', 'run')) && /usage, plan, review, audit\)/.test(porHost.textoNoDisponible('agy', 'run', { motores: true })));
  });

  await group('preparar: motor, carpeta, plazo y lo que se rechaza', () => {
    const op = (extra = {}) => ({ plazoS: 1800, plazoDeFabrica: () => 25, ...extra });
    const p = (args, extra, name = 'agy_audit') => enAgy.preparar(name, { target: 'x', cwd: CARPETA, ...args }, op(extra));
    check('sin engine, OpenCode Go', p({}).args?.engine === 'opencode-go');
    check('engine null y opencode-go valen', p({ engine: null }).args?.engine === 'opencode-go' && p({ engine: 'opencode-go' }).args?.engine === 'opencode-go');
    check('engine agy y deepseek: error', /opencode-go/.test(p({ engine: 'agy' }).error || '') && Boolean(p({ engine: 'deepseek' }).error));
    check('request_id (pedido): error que manda a audit_queue', /audit_queue/.test(p({ pedido: 'a1b2c3' }).error || ''));
    check('conversation_id: error', /conversation_id/.test(p({ conversation_id: 'z' }).error || ''));
    check('permissions: error, no se ignora callado', /deny_paths/.test(p({ permissions: { deny_paths: ['secreto'] } }).error || ''));
    check('sin cwd, vacío o relativo: error', [undefined, '', '  ', 'proyecto', './x', 7].every((cwd) => /cwd/.test(p({ cwd }).error || '')));
    check('Windows: con unidad o de red, sí; sin unidad, no', enAgy.esAbsoluta('C:\\x', 'win32') && enAgy.esAbsoluta('c:/x', 'win32') && enAgy.esAbsoluta('\\\\srv\\x', 'win32')
      && !enAgy.esAbsoluta('\\x', 'win32') && !enAgy.esAbsoluta('/x', 'win32') && !enAgy.esAbsoluta('C:x', 'win32'));
    check('fuera de Windows: desde la raíz', enAgy.esAbsoluta('/x', 'linux') && !enAgy.esAbsoluta('x', 'linux'));
    check('sin la marca del plazo: error que dice cómo instalar', (p({}, { plazoS: null }).error || '').includes('npm run agy:plugin -- --mcp'));
    check('la marca: 1800 sí; ausente, texto, corta o negativa, no', enAgy.leerPlazo('1800') === 1800 && enAgy.leerPlazo('300') === 300 && [undefined, '', 'x', '180', '299', '-1800', '1800.5'].every((v) => enAgy.leerPlazo(v) === null));
    check('el tope deja margen: 27', p({ timeout_minutes: 27 }).args?.timeout_minutes === 27 && /entre 1 y 27/.test(p({ timeout_minutes: 28 }).error || ''));
    check('0, decimales y texto: error', [0, 1.5, '20', -1].every((t) => Boolean(p({ timeout_minutes: t }).error)));
    check('el de fábrica se usa, y si pasa baja al tope', p({}).args?.timeout_minutes === 25 && p({}, { plazoDeFabrica: () => 60 }).args?.timeout_minutes === 27);
    let pedida = null;
    const recortada = p({ cwd: ` ${CARPETA} ` }, { plazoDeFabrica: (c) => { pedida = c; return 25; } }).args;
    check('el plazo de fábrica es el de la misma carpeta que se lee', pedida === CARPETA && recortada?.cwd === CARPETA);
    const limpio = p({ session_id: 's', esperar_segundos: 5 }).args || {};
    check('session_id y wait_seconds no pasan; lo demás, sí', !('session_id' in limpio) && !('esperar_segundos' in limpio) && limpio.target === 'x');
    check('el error no toca los argumentos de quien llama', (() => { const a = { target: 'x', cwd: CARPETA }; enAgy.preparar('agy_audit', a, op()); return !('engine' in a); })());
  });

  await group('turno: una corrida por vez', async () => {
    const ruta = path.join(temporalQueSeBorra('feat268s4-turno-'), '.claude', 'turno.json');
    const con = (fn, extra = {}) => enAgy.conTurno({ name: 'agy_audit', minutos: 25, ruta, ...extra }, fn);
    let segunda = null;
    const primera = await con(async () => { segunda = await con(async () => 'entró'); return 'ok'; });
    check('la primera corre y la segunda no', primera === 'ok' && esError(segunda) && /una por vez/.test(texto(segunda)), JSON.stringify(segunda));
    check('el error dice qué corre y desde cuándo', /\(audit, desde las \d\d:\d\d\)/.test(texto(segunda)), texto(segunda));
    check('al terminar queda libre', !fs.existsSync(ruta) && await con(async () => 'ok') === 'ok');
    let lanzo = false;
    try { await con(async () => { throw new Error('falló'); }); } catch { lanzo = true; }
    check('si la llamada falla, se suelta y el error sigue', lanzo && !fs.existsSync(ruta));

    const poner = (t) => fs.writeFileSync(ruta, JSON.stringify({ token: 'ajeno', desde: new Date().toISOString(), herramienta: 'plan', ...t }));
    const muerto = spawnSync(process.execPath, ['-e', '0']).pid;
    poner({ pid: muerto, venceMs: Date.now() + 1e6 });
    check('el de un proceso muerto está libre', await con(async () => 'ok') === 'ok');
    const vivo = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
    try {
      poner({ pid: vivo.pid, venceMs: Date.now() + 1e6 });
      check('el de un proceso vivo no', esError(await con(async () => 'ok')));
      poner({ pid: vivo.pid, venceMs: Date.now() - 1 });
      check('vencido, sí', await con(async () => 'ok') === 'ok');
      await con(async () => { poner({ pid: vivo.pid, venceMs: Date.now() + 1e6 }); });
      check('quien no tiene el token no lo suelta', fs.existsSync(ruta) && JSON.parse(fs.readFileSync(ruta, 'utf8')).token === 'ajeno');
    } finally { vivo.kill(); }
    poner({ pid: process.pid, venceMs: Date.now() + 1e6 });
    check('uno de este proceso que quedó sin soltar está libre', await con(async () => 'ok') === 'ok');
    let vence = 0;
    await con(async () => { vence = JSON.parse(fs.readFileSync(ruta, 'utf8')).venceMs; }, { minutos: 27, ahora: 1e13 });
    check('vence bien después del plazo de la corrida', vence === 1e13 + 37 * 60 * 1000);

    const tapada = path.join(path.dirname(ruta), 'archivo');
    fs.writeFileSync(tapada, '');
    let corrio = false;
    const sinTurno = await con(async () => { corrio = true; }, { ruta: path.join(tapada, 'turno.json') });
    check('si no se puede anotar, no se lanza', esError(sinTurno) && !corrio && /No se lanzó nada/.test(texto(sinTurno)), texto(sinTurno));

    const guion = `require(${JSON.stringify(RUTA_MODULO)}).conTurno({ name: 'agy_plan', minutos: 5, ruta: ${JSON.stringify(ruta)} }, () => new Promise((r) => setTimeout(() => r('ENTRO'), 1500))).then((r) => console.log(r === 'ENTRO' ? r : 'NO'));`;
    const salidas = await Promise.all(Array.from({ length: 4 }, () => new Promise((ok) => {
      const h = spawn(process.execPath, ['-e', guion], { stdio: ['ignore', 'pipe', 'inherit'] });
      let t = '';
      h.stdout.on('data', (d) => { t += d; });
      h.on('close', () => ok(t.trim()));
    })));
    check('cuatro procesos a la vez: entra uno solo', salidas.filter((x) => x === 'ENTRO').length === 1 && salidas.filter((x) => x === 'NO').length === 3, salidas.join());
  });

  const dir = repo();
  await group('servidor en agy, apagado', () => conServidor({ config: { agy_modo: 'manual' } }, async ({ nombres, llamar, lanzamientos }) => {
    check('las tres de siempre', (await nombres()).map((t) => t.name).sort().join() === SIEMPRE.join());
    const r = await llamar('audit', { ...LLAMADAS.audit, cwd: dir });
    check('audit rechazada: dice cómo se prende', esError(r) && /agy_motores_en_agy/.test(texto(r)), texto(r));
    check('nada lanzado', lanzamientos().length === 0);
  }));

  for (const modo of ['manual', 'auto']) {
    await group(`servidor en agy, prendido, agy_modo ${modo}`, () => conServidor({ modo, config: { agy_motores_en_agy: true, fallback_agy: 'deepseek' } }, async ({ nombres, llamar, lanzamientos, home }) => {
      const tools = await nombres();
      check('las seis', tools.map((t) => t.name).sort().join() === CON_MOTORES.join(), tools.map((t) => t.name).join());
      for (const nombre of Object.keys(LLAMADAS)) {
        const t = tools.find((x) => x.name === nombre);
        const props = Object.keys(t.inputSchema.properties);
        check(`${nombre}: sin lo que no vale en agy`, ['engine', 'request_id', 'wait_seconds', 'conversation_id', 'session_id', 'permissions'].every((k) => !props.includes(k)), props.join());
        check(`${nombre}: pide su argumento y cwd, que están`, t.inputSchema.required.length === 2 && t.inputSchema.required.includes('cwd') && t.inputSchema.required.every((k) => props.includes(k)), t.inputSchema.required.join());
        check(`${nombre}: la descripción dice Go y no Antigravity`, /OpenCode Go/.test(t.description) && !/Antigravity|Gemini|Hydrogen/i.test(JSON.stringify(t)));
        const r = await llamar(nombre, { ...LLAMADAS[nombre], cwd: dir });
        check(`${nombre}: va a OpenCode Go, sin respaldo`, esError(r) && /Engine: opencode-go \(requested; agy was not launched\)/.test(texto(r)) && !/Fallback:/.test(texto(r)), texto(r).slice(0, 400));
      }
      check('plan conserva el modo consulta', tools.find((t) => t.name === 'plan').inputSchema.properties.mode.enum.includes('consultation'));
      const cola = await llamar('audit', { request_id: 'a1b2c3', target: 'x', cwd: dir });
      check('request_id por su nombre público: rechazado', esError(cola) && /audit_queue/.test(texto(cola)), texto(cola));
      const sinCarpeta = await llamar('audit', LLAMADAS.audit);
      check('sin cwd: rechazado', esError(sinCarpeta) && /cwd/.test(texto(sinCarpeta)));
      const otro = await llamar('audit', { ...LLAMADAS.audit, cwd: dir, engine: 'agy' });
      check('engine agy: rechazado', esError(otro) && /opencode-go/.test(texto(otro)));
      const turno = enAgy.rutaTurno(home);
      check('el turno quedó suelto', !fs.existsSync(turno));
      fs.writeFileSync(turno, JSON.stringify({ token: 't', pid: process.pid, desde: new Date().toISOString(), herramienta: 'plan', venceMs: Date.now() + 1e6 }));
      const ocupada = await llamar('review', { ...LLAMADAS.review, cwd: dir });
      check('con otra en curso: avisa y no corre', esError(ocupada) && /ya hay una corrida/.test(texto(ocupada)) && !/Engine:/.test(texto(ocupada)), texto(ocupada));
      check('un rechazo no deja historial', !fs.existsSync(path.join(dir, '.lagrange', 'historial')));
      fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), '{}');
      check('apagarlo rige enseguida', esError(await llamar('plan', { ...LLAMADAS.plan, cwd: dir })) && (await nombres()).length === 3);
      check('agy no se lanzó nunca', lanzamientos().length === 0, JSON.stringify(lanzamientos()));
    }));
  }

  await group('servidor en agy, sin el plazo instalado', () => conServidor({ plazo: null, config: { agy_motores_en_agy: true } }, async ({ llamar }) => {
    const r = await llamar('audit', { ...LLAMADAS.audit, cwd: dir });
    check('error enseguida, con el comando', esError(r) && texto(r).includes('npm run agy:plugin -- --mcp') && !/Engine:/.test(texto(r)), texto(r));
  }));

  await group('fuera de agy no cambia nada', async () => {
    const leer = (config, host) => conServidor({ config, host, modo: 'auto' }, async ({ nombres }) => JSON.stringify(await nombres()));
    for (const host of [null, 'opencode']) {
      const [sin, con] = [await leer({}, host), await leer({ agy_motores_en_agy: true }, host)];
      check(`${host || 'sin host'}: las mismas tools y esquemas`, sin === con && /"engine"/.test(sin) && !/Required: absolute path/.test(sin));
    }
  });

  await group('configuración', async () => {
    const home = temporalQueSeBorra('feat268s4-cfg-');
    const archivo = path.join(home, '.claude', 'antigravity.json');
    const leer = () => JSON.parse(fs.readFileSync(archivo, 'utf8'));
    await conServidor({ home, host: null, modo: 'auto', config: {} }, async ({ llamar }) => {
      let r = await llamar('set_config', { agy_motores_en_agy: true });
      check('se guarda y lo dice', !esError(r) && leer().agy_motores_en_agy === true && /Engines inside agy: on/.test(texto(r)), texto(r).slice(0, 300));
      r = await llamar('set_config', { agy_motores_en_agy: true, scope: 'project', cwd: home });
      check('en project: rechazado', esError(r) && /global/.test(texto(r)));
      r = await llamar('set_config', { agy_motores_en_agy: 'si' });
      check('no booleano: rechazado', esError(r) && leer().agy_motores_en_agy === true);
      r = await llamar('set_config', { agy_motores_en_agy: false });
      check('false borra la clave', !esError(r) && !('agy_motores_en_agy' in leer()));
    });
    const proyecto = temporalQueSeBorra('feat268s4-proy-');
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), JSON.stringify({ agy_motores_en_agy: true }));
    const c = loadConfig(proyecto);
    check('la del proyecto se ignora, con aviso', c.agyMotoresEnAgy === false && c.avisos.some((a) => /agy_motores_en_agy/.test(a)), JSON.stringify(c.avisos));
  });

  const inst = await import(pathToFileURL(SCRIPT_INSTALL).href);
  const correr = (home, args) => spawnSync(process.execPath, [SCRIPT_INSTALL, '--home', home, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } });
  await group('instalador', () => {
    const e = inst.entradaMcp('C:\\x\\mcp-server\\index.js');
    check('la entrada lleva el plazo, y la marca dice lo mismo', e.timeoutSeconds === 1800 && enAgy.leerPlazo(e.env.LAGRANGE_PLAZO_MCP_S) === e.timeoutSeconds && e.env.LAGRANGE_HOST === 'agy');
    const home = temporalQueSeBorra('feat268s4-inst-');
    const mcp = inst.rutaMcpConfig(home);
    const leer = () => JSON.parse(fs.readFileSync(mcp, 'utf8')).mcpServers.lagrange;
    fs.mkdirSync(path.dirname(mcp), { recursive: true });
    fs.writeFileSync(mcp, '');
    const r = correr(home, ['--mcp']);
    check('mcp_config.json de 0 bytes: instala, con respaldo', r.status === 0 && leer().timeoutSeconds === 1800 && fs.readdirSync(path.join(path.dirname(mcp), '.backups')).length === 1, r.stderr);
    fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { lagrange: { command: 'node', args: ['C:/viejo/mcp-server/index.js'], env: { LAGRANGE_HOST: 'agy' } } } }));
    check('sobre una entrada de antes, sin --force', correr(home, ['--mcp']).status === 0 && leer().timeoutSeconds === 1800 && leer().env.LAGRANGE_PLAZO_MCP_S === '1800');
    const settings = inst.rutaSettings(home);
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, ' \n');
    check('settings.json vacío: la status line se instala', correr(home, ['--statusline']).status === 0 && Boolean(JSON.parse(fs.readFileSync(settings, 'utf8')).statusLine));
    fs.writeFileSync(mcp, '{roto');
    check('un JSON roto sigue fallando y no se toca', correr(home, ['--mcp']).status !== 0 && fs.readFileSync(mcp, 'utf8') === '{roto');
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
