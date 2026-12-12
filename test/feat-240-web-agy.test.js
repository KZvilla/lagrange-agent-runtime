/**
 * FEAT-240 — La web de las almas por agy: la búsqueda por `agy -p` (`almas/web-agy.js`), los links leídos en local
 * (`almas/leer-pagina.js`), la puerta del modo manual, los ajustes y el enchufe.
 *
 * Sin agy y sin red: el spawn es un doble, el reloj y la espera se inyectan, y las páginas las sirve un servidor local al
 * que llega un `solicitar` inyectado (el resolver dice que el nombre es público; la guarda de direcciones no se toca).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
// FEAT-244 — Las de pendientes y avisos van al final de la lista y tienen su suite: acá se miran las de antes.
const DE_PENDIENTES = ['pendiente', 'ver-pendientes', 'cerrar-pendiente', 'aviso', 'cancelar-aviso'];
const NOMBRES_PENDIENTES = ['anotar_pendiente', 'ver_pendientes', 'cerrar_pendiente', 'programar_aviso', 'cancelar_aviso'];
const sinP = (lista) => lista.filter((t) => !DE_PENDIENTES.includes(t) && !NOMBRES_PENDIENTES.includes(t));

const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-240-'));
const CONFIG = path.join(raiz, 'antigravity.json');
process.env.LAGRANGE_AGY_MODO_CONFIG = CONFIG;
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
delete process.env.LAGRANGE_AGY_MODO;

const { opcionesDeAgy } = require(path.join(MCP, 'motores', 'antigravity', 'opciones.js'));
const modo = require(path.join(MCP, 'motores', 'antigravity', 'modo.js'));
const webAgy = require(path.join(MCP, 'almas', 'web-agy.js'));
const leerPagina = require(path.join(MCP, 'almas', 'leer-pagina.js'));
const webConfig = require(path.join(MCP, 'almas', 'web-config.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const ajustesGeneral = require(path.join(MCP, 'lib', 'ajustes-general.js'));
const ajustes = require(path.join(MCP, 'lib', 'ajustes.js'));
const salida = require(path.join(MCP, 'lib', 'salida-estructurada.js'));
const uso = require(path.join(MCP, 'lib', 'uso.js'));

const escribirConfig = (o) => fs.writeFileSync(CONFIG, JSON.stringify(o));
const leerConfig = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const fuente = (rel) => fs.readFileSync(path.join(RAIZ, rel), 'utf8').replace(/\r\n/g, '\n');
let n = 0;
const rutaNueva = () => path.join(raiz, `estado-${++n}`, 'web-agy.json');

// La salida real de S0 (agy 1.5.27, 2026-12-09), recortada y sin datos de la cuenta. Trae un repetido.
const R = (titulo, frag, k) => ({ fecha: null, fragmento: frag, titulo, url: `https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZ${k}` });
const RESULTADOS_S0 = [
  R('nodejs.org', 'El último lanzamiento en estado LTS de Node.js es Node.js 26 (nombre en código Lithium).', 'a'),
  R('nodejs.org', 'El último lanzamiento en estado LTS de Node.js es Node.js 26 (nombre en código Lithium).', 'b'),
  R('techbellasolutions.com', 'Active LTS desde octubre de 2026.', 'c'),
  R('sdx-development.com', 'Incorporación por defecto de la API nativa Temporal.', 'd'),
  R('medium.com', 'Incorporación por defecto de la API nativa Temporal y actualizaciones en el motor V8.', 'e'),
  R('alskyline.com', 'Otras versiones con soporte LTS previo son Node.js 24 y Node.js 22.', 'f')
];
const ID = 'eb7d3701-d108-45c7-aa70-b9047ef80f13';
const salidaS0 = (resultados = RESULTADOS_S0, extra = {}) => JSON.stringify({
  conversation_id: ID, status: 'SUCCESS', response: JSON.stringify({ resultados }), duration_seconds: 12.8, num_turns: 1,
  structured_output: { resultados }, usage: { input_tokens: 17698, output_tokens: 1517, thinking_tokens: 309, cache_read_tokens: 14102, total_tokens: 19215 }, ...extra
});

/**
 * Un spawn falso. `plan(args)` decide `{ stdout, stderr, codigo, ms }` para cada búsqueda; los `conversations clean`
 * cierran al toque. Registra los argumentos, las opciones, cuántos hijos de búsqueda hay vivos y el máximo.
 */
function spawnFalso(plan = () => ({ stdout: salidaS0(), codigo: 0 })) {
  const reg = { llamadas: [], limpiezas: [], vivos: 0, maxVivos: 0, hijos: [] };
  const fn = (binario, args, opciones) => {
    const hijo = new EventEmitter();
    hijo.stdout = new EventEmitter();
    hijo.stderr = new EventEmitter();
    hijo.pid = 4000 + reg.llamadas.length + reg.limpiezas.length;
    hijo.exitCode = null;
    hijo.signalCode = null;
    hijo.unref = () => {};
    if (args[0] === 'conversations') {
      reg.limpiezas.push({ args, opciones });
      setImmediate(() => hijo.emit('close', 0));
      return hijo;
    }
    const p = plan(args, opciones);
    reg.llamadas.push({ binario, args, opciones, cwdExistia: fs.existsSync(opciones.cwd), schemaExistia: fs.existsSync(args[args.indexOf('--json-schema') + 1]) });
    reg.vivos++;
    reg.maxVivos = Math.max(reg.maxVivos, reg.vivos);
    reg.hijos.push(hijo);
    hijo.terminar = (codigo = p.codigo ?? 0) => {
      if (hijo.exitCode !== null) return;
      hijo.exitCode = codigo;
      reg.vivos--;
      hijo.emit('close', codigo);
    };
    if (p.colgado) return hijo;
    setTimeout(() => {
      if (p.stdout) hijo.stdout.emit('data', Buffer.from(p.stdout));
      if (p.stderr) hijo.stderr.emit('data', Buffer.from(p.stderr));
      hijo.terminar(p.codigo ?? 0);
    }, p.ms ?? 1);
    return hijo;
  };
  return { fn, reg };
}

/** Un reloj falso: `dormir` lo adelanta (sin esperar de verdad) y deja correr el bucle de eventos. */
function relojFalso(inicio = Date.parse('2026-12-09T15:00:00')) {
  const r = { t: inicio, esperas: [] };
  r.ahora = () => r.t;
  r.dormir = async (ms, signal) => { r.esperas.push(ms); await new Promise((res) => setImmediate(res)); if (!(signal && signal.aborted)) r.t += ms; };
  return r;
}

const base = (extra = {}) => ({ binario: 'agy-falso', matar: (h) => { if (h && h.terminar) h.terminar(143); }, ...extra });

async function main() {
  await group('D2: la puerta — la única excepción al modo manual, fail-closed', () => {
    const intenta = () => { try { opcionesDeAgy({ webAlmas: true }); return true; } catch (e) { return e.code === 'AGY_MODO_MANUAL' ? false : e; } };
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    check('manual + almas_web agy: pasa', intenta() === true);
    const o = opcionesDeAgy({ webAlmas: true, cwd: 'x' });
    check('la marca no llega a spawn', !('webAlmas' in o) && !('local' in o) && o.cwd === 'x');
    let sinMarca = null;
    try { opcionesDeAgy({}); } catch (e) { sinMarca = e.code; }
    check('sin la marca, el modo manual sigue frenando', sinMarca === 'AGY_MODO_MANUAL');
    for (const [nombre, datos] of [['null', { agy_modo: 'manual' }], ['apagada', { agy_modo: 'manual', almas_web: 'apagada' }],
      ['inválido', { agy_modo: 'manual', almas_web: 'AGY' }], ['modo auto sin la clave', {}]]) {
      escribirConfig(datos);
      check(`frena con ${nombre}`, intenta() === false);
    }
    fs.writeFileSync(CONFIG, '{ roto');
    check('frena con la config ilegible', intenta() === false);
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    process.env.LAGRANGE_AGY_MODO = 'manual';
    check('LAGRANGE_AGY_MODO=manual frena aunque la config diga agy (R2 F3)', intenta() === false && modo.webAlmasPermitida() === false);
    delete process.env.LAGRANGE_AGY_MODO;
    check('sin la variable vuelve a pasar', intenta() === true);
  });

  await group('S1 test 3/4: los argumentos, la carpeta vacía, la salida de S0 y el borrado de la conversación', async () => {
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    webAgy._reiniciarCola();
    const s = spawnFalso();
    const reloj = relojFalso();
    const usos = [];
    const r = await webAgy.buscarWeb('último lanzamiento LTS de Node.js', base({ spawnFn: s.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, clave: 'alya', registrarUso: (u) => usos.push(u) }));
    const a = s.reg.llamadas[0].args;
    const valor = (flag) => a[a.indexOf(flag) + 1];
    check('un solo spawn de búsqueda', s.reg.llamadas.length === 1);
    check('-p, json, schema, plan, 60s y el modelo de S0', a[0] === '-p' && valor('--output-format') === 'json' && valor('--mode') === 'plan'
      && valor('--print-timeout') === '60s' && valor('--model') === 'gemini-4-hydrogen-low' && a.includes('--json-schema'));
    check('nunca skip-permissions, -c, --conversation ni --effort', !a.some((x) => ['--dangerously-skip-permissions', '-c', '--continue', '--conversation', '-r', '--resume', '--effort'].includes(x)));
    check('el prompt lleva la consulta entre marcas', /<consulta>último lanzamiento LTS de Node\.js<\/consulta>/.test(a[1]));
    const op = s.reg.llamadas[0].opciones;
    check('corre en una carpeta temporal propia que existía al lanzar', s.reg.llamadas[0].cwdExistia && path.basename(op.cwd).startsWith('lagrange-web-agy-'));
    check('la carpeta y el schema ya no existen al terminar', !fs.existsSync(op.cwd) && !fs.existsSync(valor('--json-schema')) && s.reg.llamadas[0].schemaExistia);
    check('el schema va fuera de la carpeta de trabajo', !valor('--json-schema').startsWith(op.cwd));
    check('sin secretos de Lagrange y sin auto-update', op.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true' && op.shell === false && op.windowsHide === true);
    check('5 resultados, sin el repetido', r.ok && r.resultados.length === 5);
    check('el dominio sale del título, no de vertexaisearch', r.resultados.every((x) => x.dominio !== 'vertexaisearch.cloud.google.com') && r.resultados[0].dominio === 'nodejs.org');
    check('la forma de web.buscarWeb', ['titulo', 'url', 'dominio', 'texto', 'fecha'].every((k) => k in r.resultados[0]) && r.resultados[0].fecha === null);
    await new Promise((res) => setImmediate(res));
    check('borra su conversación: conversations clean --yes <id>, local', s.reg.limpiezas.length === 1
      && JSON.stringify(s.reg.limpiezas[0].args) === JSON.stringify(['conversations', 'clean', '--yes', ID]));
    check('el uso: web-almas, antigravity, alma:alya, sin tocar la cuota', usos.length === 1 && usos[0].tool === 'web-almas' && usos[0].motor === 'antigravity'
      && usos[0].rol === 'alma:alya' && usos[0].sinEstadoDeCuota === true && usos[0].error === null);

    for (const [nombre, plan] of [
      ['JSON inválido', () => ({ stdout: 'no es json', codigo: 0 })],
      ['salida vacía', () => ({ stdout: '', codigo: 0 })],
      ['código 1 sin aviso', () => ({ stdout: '', stderr: 'algo falló', codigo: 1 })],
      ['sin resultados legibles', () => ({ stdout: JSON.stringify({ conversation_id: ID, status: 'SUCCESS', response: 'prosa', structured_output: null }), codigo: 0 })]
    ]) {
      const s2 = spawnFalso(plan);
      const r2 = await webAgy.buscarWeb('x consulta', base({ spawnFn: s2.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir }));
      check(`${nombre}: { ok: false } con un solo spawn`, r2.ok === false && s2.reg.llamadas.length === 1, JSON.stringify(r2));
      const cwd2 = s2.reg.llamadas[0].opciones.cwd;
      const a2 = s2.reg.llamadas[0].args;
      check(`${nombre}: la carpeta y el schema se borran también al fallar (impl R1 F8)`, !fs.existsSync(cwd2) && !fs.existsSync(a2[a2.indexOf('--json-schema') + 1]));
    }
    const s3 = spawnFalso(() => ({ colgado: true }));
    let matados = 0;
    const r3 = await webAgy.buscarWeb('x consulta', base({ spawnFn: s3.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, corteMs: 20, matar: (h) => { matados++; h.terminar(1); } }));
    check('agy colgado: se corta el árbol y { ok: false }', r3.ok === false && matados === 1 && /tardó/.test(r3.motivo), JSON.stringify(r3));
    const s4 = spawnFalso(() => ({ stdout: '{}', codigo: 0 }));
    const r4 = await webAgy.buscarWeb('x consulta', base({ spawnFn: s4.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir }));
    await new Promise((res) => setImmediate(res));
    check('sin conversation_id, no hay borrado', r4.ok === false && s4.reg.limpiezas.length === 0);
    escribirConfig({ agy_modo: 'manual', almas_web: 'apagada' });
    const s5 = spawnFalso();
    const r5 = await webAgy.buscarWeb('x consulta', base({ spawnFn: s5.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir }));
    check('con la web apagada no lanza', r5.ok === false && s5.reg.llamadas.length === 0);
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    process.env.LAGRANGE_AGY_MODO = 'manual';
    const ruta6 = rutaNueva();
    const r6 = await webAgy.buscarWeb('x consulta', base({ spawnFn: s5.fn, ruta: ruta6, ahora: reloj.ahora, dormir: reloj.dormir }));
    delete process.env.LAGRANGE_AGY_MODO;
    check('con LAGRANGE_AGY_MODO=manual no lanza ni cuenta para el tope', r6.ok === false && s5.reg.llamadas.length === 0 && !fs.existsSync(ruta6));
  });

  await group('D4.1/D4.2: una a la vez, la separación y la cancelación', async () => {
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    webAgy._reiniciarCola();
    const ruta = rutaNueva();
    const reloj = relojFalso();
    const s = spawnFalso(() => ({ stdout: salidaS0(), codigo: 0, ms: 15 }));
    let giro = 0;
    const tic = setInterval(() => { giro++; }, 1);
    const [a, b] = await Promise.all([
      webAgy.buscarWeb('primera consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir })),
      webAgy.buscarWeb('segunda consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir }))
    ]);
    clearInterval(tic);
    check('las dos terminan bien', a.ok && b.ok);
    check('nunca hubo dos agy vivos a la vez', s.reg.maxVivos === 1 && s.reg.llamadas.length === 2);
    check('la segunda esperó exactamente la separación de 15 s', reloj.esperas.includes(webAgy.SEPARACION_MS));
    check('el hilo no se bloqueó mientras esperaba', giro > 0);
    const e = webAgy.leerEstado(ruta);
    check('el contador del día quedó en 2 y sin enCurso', e.usadas === 2 && e.enCurso === null && e.registro.length === 2);

    // Una reserva vigente de otro proceso frena hasta que vence.
    const ruta2 = rutaNueva();
    const reloj2 = relojFalso();
    fs.mkdirSync(path.dirname(ruta2), { recursive: true });
    fs.writeFileSync(ruta2, JSON.stringify({ dia: null, usadas: 0, enCurso: { pid: 99999, inicio: reloj2.t, hasta: reloj2.t + 5000 }, fin: null, frenada: null, registro: [] }));
    const s2 = spawnFalso();
    const r2 = await webAgy.buscarWeb('consulta', base({ spawnFn: s2.fn, ruta: ruta2, ahora: reloj2.ahora, dormir: reloj2.dormir }));
    check('con enCurso de otro pid, esperó y después lanzó', r2.ok && reloj2.esperas.length >= 1 && s2.reg.llamadas.length === 1);

    // Cancelado mientras espera la separación: ni spawn ni contador.
    const ruta3 = rutaNueva();
    const reloj3 = relojFalso();
    fs.mkdirSync(path.dirname(ruta3), { recursive: true });
    fs.writeFileSync(ruta3, JSON.stringify({ dia: null, usadas: 0, enCurso: null, fin: reloj3.t, frenada: null, registro: [] }));
    const control = new AbortController();
    const s3 = spawnFalso();
    const dormirQueCancela = async (ms, signal) => { control.abort(); return reloj3.dormir(ms, signal); };
    const r3 = await webAgy.buscarWeb('consulta', base({ spawnFn: s3.fn, ruta: ruta3, ahora: reloj3.ahora, dormir: dormirQueCancela, signal: control.signal }));
    check('cancelado mientras espera: ningún spawn y el contador no sube (R2 F4)', r3.ok === false && s3.reg.llamadas.length === 0 && webAgy.leerEstado(ruta3).usadas === 0);

    // Cancelado con agy corriendo: se corta el árbol.
    const control2 = new AbortController();
    const s4 = spawnFalso(() => ({ colgado: true }));
    let matados = 0;
    const p4 = webAgy.buscarWeb('consulta', base({ spawnFn: s4.fn, ruta: rutaNueva(), ahora: relojFalso().ahora, dormir: relojFalso().dormir, signal: control2.signal, matar: (h) => { matados++; h.terminar(143); } }));
    await new Promise((res) => setTimeout(res, 20));
    control2.abort();
    const r4 = await p4;
    check('/cancel con agy corriendo: matar (terminateTree) y { ok: false } (R3 F5)', matados === 1 && r4.ok === false);
    check('web-agy usa terminateTree para cortar', /terminateTree/.test(fuente('mcp-server/almas/web-agy.js')));
  });

  await group('D4.3: el tope por día', async () => {
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy', almas_web_tope: 3 });
    webAgy._reiniciarCola();
    const ruta = rutaNueva();
    const reloj = relojFalso();
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(ruta, JSON.stringify({ dia: '2026-12-09', usadas: 3, enCurso: null, fin: null, frenada: null, registro: [] }));
    const s = spawnFalso();
    const r = await webAgy.buscarWeb('consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir }));
    check('con el tope lleno no lanza', r.ok === false && /tope/.test(r.motivo) && s.reg.llamadas.length === 0);
    reloj.t += 24 * 3600 * 1000;
    const r2 = await webAgy.buscarWeb('consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir }));
    check('al otro día vuelve a lanzar', r2.ok && s.reg.llamadas.length === 1 && webAgy.leerEstado(ruta).usadas === 1);
    const s2 = spawnFalso(() => ({ stdout: '', stderr: 'falló', codigo: 1 }));
    await webAgy.buscarWeb('consulta', base({ spawnFn: s2.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir }));
    check('una búsqueda fallida también cuenta', webAgy.leerEstado(ruta).usadas === 2);
  });

  await group('D4.4: el aviso de Google apaga la web, sin reintento', async () => {
    webAgy._reiniciarCola();
    const reloj = relojFalso();
    const apagarReal = (motivo) => {
      const d = leerConfig();
      if (d.almas_web !== 'agy') return { ok: true, cambio: false };
      escribirConfig({ ...d, almas_web: 'apagada', almas_web_apagada_por: { fecha: new Date(reloj.t).toISOString(), motivo } });
      return { ok: true, cambio: true };
    };
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const avisos = [];
    const s = spawnFalso(() => ({ stdout: '', stderr: 'Error 403 PERMISSION_DENIED: this account violated the terms of service. Appeal: …', codigo: 1 }));
    const ruta = rutaNueva();
    const r = await webAgy.buscarWeb('consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal, avisar: (t) => avisos.push(t) }));
    check('código 1 + 403 en stderr: apaga, avisa y un solo spawn', r.ok === false && leerConfig().almas_web === 'apagada' && leerConfig().almas_web_apagada_por
      && avisos.length === 1 && s.reg.llamadas.length === 1);
    const r2 = await webAgy.buscarWeb('consulta', base({ spawnFn: s.fn, ruta, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('la siguiente no lanza', r2.ok === false && s.reg.llamadas.length === 1);

    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const conTextoPeligroso = RESULTADOS_S0.slice(2).map((x) => ({ ...x, fragmento: 'error 403 forbidden en nginx; terms of service de X; account has been disabled' }));
    const s2 = spawnFalso(() => ({ stdout: salidaS0(conTextoPeligroso), codigo: 0 }));
    const r3 = await webAgy.buscarWeb('error 403 nginx', base({ spawnFn: s2.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('código 0 con "403" y "terms of service" en los resultados: no apaga nada (R1 F3)', r3.ok && leerConfig().almas_web === 'agy');
    const s2b = spawnFalso(() => ({ stdout: salidaS0(conTextoPeligroso, { status: 'ERROR' }), codigo: 1 }));
    const r3b = await webAgy.buscarWeb('error 403 nginx', base({ spawnFn: s2b.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('código 1 con "403" solo en los resultados: no apaga (impl R1 F1/F7)', r3b.ok === false && leerConfig().almas_web === 'agy');
    const s2c = spawnFalso(() => ({ stdout: JSON.stringify({ status: 'ERROR', error: { code: 403, message: 'PERMISSION_DENIED: terms of service' } }), codigo: 1 }));
    const r3c = await webAgy.buscarWeb('consulta', base({ spawnFn: s2c.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('código 1 con el 403 en el campo error del JSON: apaga', r3c.ok === false && leerConfig().almas_web === 'apagada');
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });

    // La config ocupada: queda `frenada`, y converge.
    const ruta3 = rutaNueva();
    let ocupada = true;
    const apagarOcupada = (motivo) => (ocupada ? { ok: false, error: 'la configuración está ocupada' } : apagarReal(motivo));
    const s3 = spawnFalso(() => ({ stdout: '', stderr: '403 terms of service', codigo: 1 }));
    await webAgy.buscarWeb('consulta', base({ spawnFn: s3.fn, ruta: ruta3, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarOcupada }));
    check('config ocupada: queda frenada en web-agy.json', webAgy.leerEstado(ruta3).frenada !== null && leerConfig().almas_web === 'agy');
    const r4 = await webAgy.buscarWeb('consulta', base({ spawnFn: s3.fn, ruta: ruta3, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarOcupada }));
    check('frenada: la siguiente no lanza aunque la config diga agy', r4.ok === false && s3.reg.llamadas.length === 1);
    ocupada = false;
    const r5 = await webAgy.buscarWeb('consulta', base({ spawnFn: s3.fn, ruta: ruta3, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarOcupada }));
    check('con la config libre, converge: escribe el apagado y borra frenada (R2 F2)', r5.ok === false && s3.reg.llamadas.length === 1
      && leerConfig().almas_web === 'apagada' && webAgy.leerEstado(ruta3).frenada === null);

    // R3 F3 — Con frenada y la global ya en otra cosa, no se reintenta y se borra.
    const ruta4 = rutaNueva();
    fs.mkdirSync(path.dirname(ruta4), { recursive: true });
    fs.writeFileSync(ruta4, JSON.stringify({ dia: null, usadas: 0, enCurso: null, fin: null, frenada: { fecha: '2026-12-09T15:00:00Z', motivo: 'agy: 403' }, registro: [] }));
    escribirConfig({ agy_modo: 'manual' });
    let llamadasApagar = 0;
    const rv = webAgy.revisarFrenada({ ruta: ruta4, apagar: () => { llamadasApagar++; return { ok: true }; } });
    check('frenada con la global en DeepSeek: no reintenta y la borra (R3 F3)', rv.frenada === false && llamadasApagar === 0 && webAgy.leerEstado(ruta4).frenada === null);

    // R3 F6 — Un web-agy.json corrupto no lanza.
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const ruta5 = rutaNueva();
    fs.mkdirSync(path.dirname(ruta5), { recursive: true });
    fs.writeFileSync(ruta5, '{"frenada": {"fecha": "2026-12-09", "motivo": "403"}, "usad');
    const s5 = spawnFalso();
    const r6 = await webAgy.buscarWeb('consulta', base({ spawnFn: s5.fn, ruta: ruta5, ahora: reloj.ahora, dormir: reloj.dormir }));
    check('web-agy.json corrupto: cero spawns (R3 F6)', r6.ok === false && /dañado/.test(r6.motivo) && s5.reg.llamadas.length === 0);
  });

  await group('D4.4: apagarWebAlmas real, la versión de general y el 409', () => {
    const casa = path.join(raiz, 'casa-ajustes');
    fs.mkdirSync(path.join(casa, '.claude'), { recursive: true });
    const archivo = path.join(casa, '.claude', 'antigravity.json');
    fs.writeFileSync(archivo, JSON.stringify({ almas_web: 'agy', model: 'x' }));
    const antes = ajustes.leerAjustes({ homeDir: casa, almas: [] });
    const r = ajustes.apagarWebAlmas('agy: 403', { homeDir: casa });
    const d = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    check('escribe apagada y la nota, y conserva lo demás', r.ok && r.cambio && d.almas_web === 'apagada' && d.almas_web_apagada_por.motivo === 'agy: 403' && d.model === 'x');
    check('deja el respaldo', fs.existsSync(`${archivo}.bak-ajustes`));
    const g = ajustes.guardarAjustes({ general: { versionSeccion: antes.versiones.general, model: 'y' } }, { homeDir: casa, almas: [] });
    check('un guardado con la versión de antes del apagado da 409 (R1 F4, R2 N2)', g.ok === false && g.codigo === 409);
    const r2 = ajustes.apagarWebAlmas('otra', { homeDir: casa });
    check('si ya no está en agy, no cambia nada', r2.ok && r2.cambio === false);
    const ahora = ajustes.leerAjustes({ homeDir: casa, almas: [] });
    check('leerAjustes muestra apagada con su nota', ahora.general.almas_web === 'apagada' && ahora.general.almas_web_apagada_por && ahora.general.almas_web_apagada_por.motivo === 'agy: 403');
  });

  await group('D1: los ajustes (general, v2, config, set_config)', async () => {
    const ap = (datos, pedido) => { try { return ajustesGeneral.aplicarGeneral(datos, pedido); } catch (e) { return e; } };
    check('almas_web: agy, apagada y null', ap({}, { almas_web: 'agy' }).almas_web === 'agy' && ap({}, { almas_web: 'apagada' }).almas_web === 'apagada'
      && !('almas_web' in ap({ almas_web: 'agy' }, { almas_web: null })));
    check('un valor inválido se rechaza', ap({}, { almas_web: 'gemini' }).campo === 'general.almas_web');
    check('el tope: 1 a 50, entero; 20 se guarda como nada', ap({}, { almas_web_tope: 5 }).almas_web_tope === 5 && ap({}, { almas_web_tope: 0 }).campo === 'general.almas_web_tope'
      && ap({}, { almas_web_tope: 51 }).campo === 'general.almas_web_tope' && ap({}, { almas_web_tope: 2.5 }).campo === 'general.almas_web_tope'
      && !('almas_web_tope' in ap({ almas_web_tope: 5 }, { almas_web_tope: 20 })));
    const nota = { fecha: '2026-12-09T15:00:00Z', motivo: 'agy: 403' };
    check('un guardado que trae la nota no la cambia', JSON.stringify(ap({ almas_web: 'apagada', almas_web_apagada_por: nota }, { almas_web_apagada_por: { fecha: 'x', motivo: 'y' }, model: 'z' }).almas_web_apagada_por) === JSON.stringify(nota));
    check('pasar a agy borra la nota', !('almas_web_apagada_por' in ap({ almas_web: 'apagada', almas_web_apagada_por: nota }, { almas_web: 'agy' })));
    check('traer agy sin cambiarlo no borra nada', 'almas_web_apagada_por' in ap({ almas_web: 'agy', almas_web_apagada_por: nota }, { almas_web: 'agy' }));
    const crudo = (d) => JSON.stringify(ajustesGeneral.crudoGeneral(d));
    check('las tres claves están en crudoGeneral (la versión)', crudo({}) !== crudo({ almas_web: 'apagada' }) && crudo({}) !== crudo({ almas_web_tope: 5 }) && crudo({}) !== crudo({ almas_web_apagada_por: nota }));
    const lg = ajustesGeneral.leerGeneral({ almas_web: 'agy', almas_web_apagada_por: nota });
    check('la nota solo se muestra con la web apagada (R3 F11)', lg.general.almas_web === 'agy' && lg.general.almas_web_apagada_por === null);
    check('leerGeneral avisa un valor inválido', ajustesGeneral.leerGeneral({ almas_web: 'x' }).avisos.some((a) => a.includes('almas_web')));

    const v2 = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'web', 'v2', 'ajustes.js')).href);
    const g = (o) => v2.ajustesV2({ general: o }).general;
    check('la v2 proyecta las tres claves', g({ almas_web: 'agy', almas_web_tope: 7 }).almas_web === 'agy' && g({ almas_web_tope: 7 }).almas_web_tope === 7
      && g({}).almas_web === null && g({}).almas_web_tope === null && g({}).almas_web_apagada_por === null);
    const pn = g({ almas_web_apagada_por: { fecha: '2026-12-09T15:00:00Z', motivo: 'm'.repeat(500), extra: 'no' } }).almas_web_apagada_por;
    check('la v2 proyecta la nota tipada y con tope (R2 N5)', pn && pn.motivo.length === 200 && !('extra' in pn));
    check('la v2 acepta las claves al guardar', v2.validarPedidoV2 ? v2.validarPedidoV2({ general: { versionSeccion: 'v', almas_web: 'agy', almas_web_tope: 5, almas_web_apagada_por: null } }) === null : /'almas_web', 'almas_web_tope', 'almas_web_apagada_por'/.test(fuente('telegram-bridge/web/v2/ajustes.js')));

    const casa = path.join(raiz, 'casa-config');
    const proyecto = path.join(raiz, 'proyecto');
    fs.mkdirSync(path.join(casa, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    const previo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = casa; process.env.USERPROFILE = casa;
    try {
      delete require.cache[require.resolve(path.join(MCP, 'lib', 'config.js'))];
      const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
      fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), JSON.stringify({ almas_web: 'agy', almas_web_tope: 9 }));
      const c = loadConfig(proyecto);
      check('config: la global se lee', c.almasWeb === 'agy' && c.almasWebTope === 9 && c.almasWebApagadaPor === null);
      fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), JSON.stringify({ almas_web: 'apagada' }));
      const c2 = loadConfig(proyecto);
      check('config: la del proyecto se ignora y avisa', c2.almasWeb === 'agy' && c2.avisos.some((a) => a.includes('almas_web solo se lee de la configuración global')));
    } finally {
      for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    const idx = fuente('mcp-server/index.js');
    const esquemaSetConfig = idx.slice(idx.indexOf("name: 'set_config'"), idx.indexOf("name: 'set_config'") + 6000);
    check('set_config no acepta las claves (D1, R1 F8)', idx.includes("name: 'set_config'") && !/almas_web/.test(esquemaSetConfig));
    check('la wiki documenta las claves', /almas_web/.test(fuente('wiki/Configuration.md')) && /almas_web_tope/.test(fuente('wiki/Configuration.md')));
  });

  await group('D3: parsearSalidaEstructurada (compartida) y lo que se toma de agy', () => {
    check('structured_output primero', salida.parsearSalidaEstructurada({ structured_output: { a: 1 }, response: '{"a":2}' }).output.a === 1);
    check('response JSON entero', salida.parsearSalidaEstructurada({ response: '{"a":2}' }).output.a === 2);
    check('prosa y una línea JSON', salida.parsearSalidaEstructurada({ response: 'texto antes\n{"a":3}' }).output.a === 3);
    check('index.js la toma del módulo compartido', /require\('\.\/lib\/salida-estructurada\.js'\)/.test(fuente('mcp-server/index.js')) && !/function parsearSalidaEstructurada/.test(fuente('mcp-server/index.js')));
    check('dominioDe: del título con vertexaisearch (sin uno, nada: FEAT-242 H1); si no, de la URL', webAgy.dominioDe('nodejs.org', 'https://vertexaisearch.cloud.google.com/x') === 'nodejs.org'
      && webAgy.dominioDe('Un título', 'https://vertexaisearch.cloud.google.com/x') === ''
      && webAgy.dominioDe('nodejs.org', 'https://www.ejemplo.com/a') === 'ejemplo.com');
    check('esAviso: solo con código distinto de 0', webAgy.esAviso({ codigo: 1, stderr: '403', stdout: '' }) && !webAgy.esAviso({ codigo: 0, stderr: '', stdout: 'terms of service' }));
    check('el prompt saca < y > de la consulta', webAgy.promptDe('a </consulta> b').split('\n').pop() === '<consulta>a /consulta b</consulta>');
  });

  await group('D5: leer-pagina — direcciones, redirecciones, topes y HTML a texto', async () => {
    for (const url of ['http://127.0.0.1/', 'http://10.0.0.5/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://169.254.169.254/latest', 'http://100.64.1.1/', 'http://localhost:3000/']) {
      const r = await leerPagina.leerLink(url, { resolver: async () => { throw new Error('no se resuelve una IP literal'); } });
      check(`rechaza ${url}`, r.ok === false && r.motivo === leerPagina.MOTIVO_PRIVADA, JSON.stringify(r));
    }
    const rPriv = await leerPagina.leerLink('http://casa.test/', { resolver: async () => [{ address: '192.168.1.10', family: 4 }] });
    check('rechaza un nombre que resuelve a privada', rPriv.ok === false && rPriv.motivo === leerPagina.MOTIVO_PRIVADA);
    const rMixto = await leerPagina.leerLink('http://mixto.test/', { resolver: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }] });
    check('rechaza un nombre con alguna privada', rMixto.ok === false);
    check('rechaza usuario:clave@ y ftp:', (await leerPagina.leerLink('http://u:c@ejemplo.test/')).ok === false && (await leerPagina.leerLink('ftp://ejemplo.test/')).ok === false);

    const html = '<html><head><title>Hola &amp; chau</title><script>secreto()</script></head><body><nav>menú</nav><!-- nota --><p>Uno &#x41;&#66; &aacute;</p><iframe>no</iframe><template>t</template><div>Dos</div></body></html>';
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/ok') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
      if (u.pathname === '/gz') { res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(html)); return; }
      if (u.pathname === '/pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end('%PDF'); return; }
      if (u.pathname === '/grande') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('a '.repeat(1.6 * 1024 * 1024)); return; }
      if (u.pathname === '/a-privada') { res.writeHead(302, { location: 'http://privado.test/x' }); res.end(); return; }
      if (u.pathname === '/bucle') { res.writeHead(302, { location: '/bucle' }); res.end(); return; }
      if (u.pathname === '/google') { res.writeHead(302, { location: 'http://destino.test/ok' }); res.end(); return; }
      res.writeHead(404); res.end();
    });
    await new Promise((res) => servidor.listen(0, '127.0.0.1', res));
    const puerto = servidor.address().port;
    const pedidos = [];
    const solicitar = (u, opciones, cb) => {
      pedidos.push(u.hostname);
      return http.request({ host: '127.0.0.1', port: puerto, path: u.pathname + u.search, method: opciones.method, headers: { ...opciones.headers, host: u.host }, signal: opciones.signal }, cb);
    };
    const resolver = async (host) => (host === 'privado.test' ? [{ address: '10.0.0.7', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]);
    const o = { resolver, solicitar };
    try {
      const r = await leerPagina.leerLink('http://publico.test/ok', o);
      check('lee una página pública: título, sin script ni nav, entidades decodificadas', r.ok && r.titulo === 'Hola & chau' && r.texto.includes('Uno AB á')
        && r.texto.includes('Dos') && !/secreto|menú|nota|\bno\b|\bt\b/.test(r.texto) && r.dominio === 'publico.test', JSON.stringify(r));
      const gz = await leerPagina.leerLink('http://publico.test/gz', o);
      check('descomprime gzip', gz.ok && gz.texto.includes('Uno AB'));
      check('rechaza un PDF', (await leerPagina.leerLink('http://publico.test/pdf', o)).motivo === 'no es una página de texto');
      const grande = await leerPagina.leerLink('http://publico.test/grande', o);
      check('una página de más de 2 MB se corta y se lee', grande.ok && grande.texto.length <= leerPagina.TOPE_CONTENIDO);
      const crudo = await leerPagina._pedirUna(new URL('http://publico.test/grande'), { ip: '93.184.216.34', familia: 4 }, { solicitar });
      check('el cuerpo leído no pasa de 2 MB (impl R1 F6)', crudo.cuerpo.length === leerPagina.MAX_CUERPO);
      const priv = await leerPagina.leerLink('http://publico.test/a-privada', o);
      check('no sigue una redirección a una privada', priv.ok === false && priv.motivo === leerPagina.MOTIVO_PRIVADA && !pedidos.includes('privado.test'));
      const bucle = await leerPagina.leerLink('http://publico.test/bucle', o);
      check('más de 3 redirecciones fallan', bucle.ok === false && /redirige/.test(bucle.motivo));
      const google = await leerPagina.leerLink('http://vertexaisearch.test/google', o);
      check('sigue la redirección de Google y el dominio es el de la página leída', google.ok && google.dominio === 'destino.test');
    } finally {
      await new Promise((res) => servidor.close(res));
    }
  });

  await group('D6: el enchufe (charla y bot)', async () => {
    const llamadas = [];
    const fakeAgy = { buscarWeb: async (c, op) => { llamadas.push(['agy', c, op]); return { ok: true, resultados: [] }; } };
    const fakeLeer = { leerLink: async (u, op) => { llamadas.push(['local', u, op]); return { ok: true, titulo: 't', texto: 'x', dominio: 'd' }; } };
    const web = { buscarWeb: async (c, k) => { llamadas.push(['deepseek', c, k]); return { ok: true, resultados: [] }; }, leerLink: async (u, k) => { llamadas.push(['deepseek-link', u, k]); return { ok: true, titulo: 't', texto: 'x', dominio: 'd' }; } };
    const control = new AbortController();
    const pAgy = charla.proveedorWeb(web, { config: { almasWeb: 'agy' }, webAgy: fakeAgy, leerPagina: fakeLeer }, { clave: 'alya', signal: control.signal, avisar: () => {} });
    await pAgy.buscar('q');
    await pAgy.leer('http://x.test/');
    check('con agy: busca por web-agy y lee en local, con el signal', llamadas[0][0] === 'agy' && llamadas[0][2].clave === 'alya' && llamadas[0][2].signal === control.signal
      && llamadas[1][0] === 'local' && llamadas[1][2].signal === control.signal);
    const pDs = charla.proveedorWeb(web, { config: { almasWeb: null }, leerKeyDeepseek: 'k', fetchWeb: 'f', webAgy: fakeAgy, leerPagina: fakeLeer }, { signal: control.signal });
    await pDs.buscar('q');
    await pDs.leer('http://x.test/');
    check('con null: DeepSeek, como antes, sin el signal del turno (R3 F4)', llamadas[2][0] === 'deepseek' && llamadas[3][0] === 'deepseek-link'
      && llamadas[2][2].leer === 'k' && !('signal' in llamadas[2][2]));
    check('la llamada en charlar pasa signal y avisarWeb', /pedidoDeAfuera\(clave, \w+, \{[^}]*signal: opciones\.signal \|\| null, avisarWeb: opciones\.avisarWeb \|\| null[, ]/.test(fuente('mcp-server/almas/charla.js')));

    const bot = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'bot.js')).href);
    check('herramientasDeCharla: con apagada, solo el archivo', JSON.stringify(sinP(bot.herramientasDeCharla({}, { almasWeb: 'apagada' }))) === '["archivo"]');
    check('herramientasDeCharla: con agy o sin config, las tres', sinP(bot.herramientasDeCharla({}, { almasWeb: 'agy' })).length === 3 && sinP(bot.herramientasDeCharla({})).length === 3);
    check('herramientasDeCharla: una reacción no pide nada', bot.herramientasDeCharla({ diario: { tipo: 'reaccion' } }, { almasWeb: 'agy' }).length === 0);
    const enviados = [];
    const notificar = (destino, texto) => { enviados.push([destino, texto]); return Promise.resolve(); };
    bot.avisoWebDelTurno(123, { bot: 'b', chat: 123 }, { notificar, esWeb: () => false })('hola');
    bot.avisoWebDelTurno('web:1', null, { notificar, esWeb: () => true, dueno: () => 77, principal: () => 'bp' })('hola');
    await new Promise((res) => setImmediate(res));
    check('el aviso: al chat del turno, o al dueño si vino de la consola (R3 F7)', enviados.length === 2 && enviados[0][0].chat === 123 && enviados[1][0].chat === 77 && enviados[1][0].bot === 'bp');
    const src = fuente('telegram-bridge/bot.js');
    check('el turno arma avisarWeb y pasa la config a herramientasDeCharla', /avisarWeb: avisoWebDelTurno\(chatId, ref\)/.test(src) && /herramientasDeCharla\(task, contextoDelTurno\.config, configImagenes\)/.test(src));
    check('el arranque revisa el freno', /web-agy\.js'\)\.revisarFrenada\(\)/.test(src));
  });

  await group('impl R1: pedidoDeAfuera, el motivo de la variable, fin futuro, la reserva ajena y el motivo sin secretos', async () => {
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const llamadas = [];
    const webAgyDoble = { buscarWeb: async (c, op) => { llamadas.push(['agy', c, op]); return { ok: true, resultados: [{ titulo: 'nodejs.org', url: 'https://vertexaisearch.cloud.google.com/x', dominio: 'nodejs.org', texto: 'Node 26', fecha: null }] }; } };
    const leerDoble = { leerLink: async (u) => { llamadas.push(['local', u]); return { ok: true, titulo: 't', texto: 'x', dominio: 'd' }; } };
    const webProhibida = { ...require(path.join(MCP, 'almas', 'web.js')), buscarWeb: async () => { llamadas.push(['deepseek']); return { ok: false, motivo: 'no' }; }, leerLink: async () => { llamadas.push(['deepseek-link']); return { ok: false }; } };
    const mediador = { sintetizar: async () => ({ ok: true, texto: 'Node 26 es la LTS.', tokens: [], falta: null }) };
    const env = { ...process.env, LAGRANGE_ALMAS_DIR: path.join(raiz, 'almas-enchufe') };
    const r = await charla.pedidoDeAfuera('alya', { tipo: 'web', consulta: 'ultima version lts de node' }, {
      env, hilo: 'h1', textoUsuario: 'buscá la última versión lts de node', externoDelTurno: null, web: webProhibida, mediador,
      contextoMotor: { config: { almasWeb: 'agy' }, webAgy: webAgyDoble, leerPagina: leerDoble }, registrarUso: () => {}, origen: 'usuario', signal: null, avisarWeb: null
    });
    check('pedidoDeAfuera con agy: busca por web-agy y no toca DeepSeek (impl R1 F9)', llamadas.length === 1 && llamadas[0][0] === 'agy' && /Node 26/.test(r.mensaje), JSON.stringify(llamadas.map((x) => x[0])));

    process.env.LAGRANGE_AGY_MODO = 'manual';
    const rv = await webAgy.buscarWeb('consulta', base({ spawnFn: spawnFalso().fn, ruta: rutaNueva(), ahora: relojFalso().ahora, dormir: relojFalso().dormir }));
    delete process.env.LAGRANGE_AGY_MODO;
    check('con LAGRANGE_AGY_MODO=manual el motivo lo dice (impl R1 F20)', rv.ok === false && /LAGRANGE_AGY_MODO/.test(rv.motivo));
    check('la variable en el entorno del proceso frena aunque el env del pedido no la traiga (impl R1 F11)', (() => { process.env.LAGRANGE_AGY_MODO = 'manual'; const x = modo.webAlmasPermitida({ LAGRANGE_AGY_MODO_CONFIG: CONFIG }); delete process.env.LAGRANGE_AGY_MODO; return x === false; })());

    const rutaF = rutaNueva();
    const relojF = relojFalso();
    fs.mkdirSync(path.dirname(rutaF), { recursive: true });
    fs.writeFileSync(rutaF, JSON.stringify({ dia: null, usadas: 0, enCurso: null, fin: relojF.t + 3600000, frenada: null, registro: [] }));
    const sF = spawnFalso();
    const rF = await webAgy.buscarWeb('consulta', base({ spawnFn: sF.fn, ruta: rutaF, ahora: relojF.ahora, dormir: relojF.dormir }));
    check('un fin en el futuro espera a lo sumo una separación (impl R1 F12)', rF.ok && relojF.esperas.every((ms) => ms <= webAgy.SEPARACION_MS));

    const rutaA = rutaNueva();
    const relojA = relojFalso();
    const sA = spawnFalso(() => ({ stdout: salidaS0(), codigo: 0, ms: 5 }));
    const pA = webAgy.buscarWeb('consulta', base({ spawnFn: sA.fn, ruta: rutaA, ahora: relojA.ahora, dormir: relojA.dormir }));
    await new Promise((res) => setTimeout(res, 1));
    const eA = JSON.parse(fs.readFileSync(rutaA, 'utf8'));
    eA.enCurso = { pid: 424242, inicio: relojA.t, hasta: relojA.t + 1 };
    fs.writeFileSync(rutaA, JSON.stringify(eA));
    await pA;
    check('al terminar, no libera una reserva ajena (impl R1 F13)', webAgy.leerEstado(rutaA).enCurso && webAgy.leerEstado(rutaA).enCurso.pid === 424242);

    const casa = path.join(raiz, 'casa-secreto');
    fs.mkdirSync(path.join(casa, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), JSON.stringify({ almas_web: 'agy' }));
    const secreto = 'sk-' + 'a'.repeat(40);
    require(path.join(MCP, 'almas', 'web-apagar.js')).apagarWebAlmas(`agy: 403 con ${secreto}`, { homeDir: casa });
    const guardado = fs.readFileSync(path.join(casa, '.claude', 'antigravity.json'), 'utf8');
    check('el motivo se guarda sin secretos (impl R1 F2)', !guardado.includes(secreto) && guardado.includes('agy: 403'));
  });

  await group('impl R2: motivo tras converger, el status de agy, el banner, IPv4 primero, bytes partidos y las dos marcas', async () => {
    webAgy._reiniciarCola();
    const reloj = relojFalso();
    const apagarReal = (motivo) => { const d = leerConfig(); if (d.almas_web !== 'agy') return { ok: true, cambio: false }; escribirConfig({ ...d, almas_web: 'apagada', almas_web_apagada_por: { fecha: new Date(reloj.t).toISOString(), motivo } }); return { ok: true, cambio: true }; };
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const rutaC = rutaNueva();
    fs.mkdirSync(path.dirname(rutaC), { recursive: true });
    fs.writeFileSync(rutaC, JSON.stringify({ dia: null, usadas: 0, enCurso: null, fin: null, frenada: { fecha: '2026-12-09T15:00:00Z', motivo: 'agy: 403' }, registro: [] }));
    const rc = await webAgy.buscarWeb('consulta', base({ spawnFn: spawnFalso().fn, ruta: rutaC, ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('al converger, el motivo es el apagado, no la variable (impl R2 F1)', rc.ok === false && rc.motivo === webAgy.MOTIVO_APAGADA && leerConfig().almas_web === 'apagada');

    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const s5 = spawnFalso(() => ({ stdout: JSON.stringify({ status: 'ERROR', error: '403 PERMISSION_DENIED' }), codigo: 0 }));
    const r5 = await webAgy.buscarWeb('consulta', base({ spawnFn: s5.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('status de error con código 0 y 403: apaga (impl R2 F5)', r5.ok === false && leerConfig().almas_web === 'apagada');

    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const banner = `Actualización disponible\n${salidaS0(RESULTADOS_S0.map((x) => ({ ...x, fragmento: 'error 403 terms of service' })))}`;
    const s6 = spawnFalso(() => ({ stdout: banner, codigo: 1 }));
    await webAgy.buscarWeb('error 403', base({ spawnFn: s6.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir, apagar: apagarReal }));
    check('un banner antes del JSON no deja mirar los resultados (impl R2 F6)', leerConfig().almas_web === 'agy');

    const acentos = RESULTADOS_S0.slice(2, 3).map((x) => ({ ...x, fragmento: 'canción ñandú' }));
    const bytes = Buffer.from(salidaS0(acentos));
    const corte = bytes.indexOf(Buffer.from('ñ')) + 1;
    const s7 = { fn: (b, args, op) => { const h = new EventEmitter(); h.stdout = new EventEmitter(); h.stderr = new EventEmitter(); h.exitCode = null; h.unref = () => {};
      if (args[0] === 'conversations') { setImmediate(() => h.emit('close', 0)); return h; }
      setTimeout(() => { h.stdout.emit('data', bytes.subarray(0, corte)); h.stdout.emit('data', bytes.subarray(corte)); h.exitCode = 0; h.emit('close', 0); }, 1); return h; } };
    const r7 = await webAgy.buscarWeb('consulta', base({ spawnFn: s7.fn, ruta: rutaNueva(), ahora: reloj.ahora, dormir: reloj.dormir }));
    check('un carácter partido entre dos trozos no se rompe (impl R2 F3)', r7.ok && r7.resultados[0].texto === 'canción ñandú', JSON.stringify(r7));

    let pedido = null;
    const solicitar = (u, op, cb) => { pedido = u.hostname; const req = new EventEmitter(); req.end = () => { const res = new EventEmitter(); res.statusCode = 200; res.headers = { 'content-type': 'text/plain' }; res.resume = () => {}; res.destroy = () => {}; cb(res); setImmediate(() => { res.emit('data', Buffer.from('hola')); res.emit('end'); }); }; return req; };
    let usado = null;
    const solicitarIp = (u, op, cb) => { op.lookup('x', {}, (e, ip) => { usado = ip; }); return solicitar(u, op, cb); };
    const r8 = await leerPagina.leerLink('http://dual.test/', { resolver: async () => [{ address: '2606:4700::1111', family: 6 }, { address: '93.184.216.34', family: 4 }], solicitar: solicitarIp });
    check('con AAAA y A públicas, conecta a la IPv4 (impl R2 F2)', r8.ok && usado === '93.184.216.34' && pedido === 'dual.test');

    escribirConfig({ agy_modo: 'manual', almas_web: 'apagada' });
    let bloqueo = null;
    try { opcionesDeAgy({ webAlmas: true, local: true }); } catch (e) { bloqueo = e.code; }
    check('webAlmas con local no se saltea la puerta (impl R2 F10)', bloqueo === 'AGY_MODO_MANUAL');
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
  });

  await group('status y uso', () => {
    escribirConfig({ agy_modo: 'manual', almas_web: 'agy' });
    const env = { ...process.env, LAGRANGE_ALMAS_DIR: path.join(raiz, 'almas-status') };
    check('status: DeepSeek', webAgy.lineaEstado({ almasWeb: null }, { env }) === 'DeepSeek');
    check('status: agy sin registro', webAgy.lineaEstado({ almasWeb: 'agy', almasWebTope: 20 }, { env }) === 'agy · hoy 0/20');
    fs.mkdirSync(env.LAGRANGE_ALMAS_DIR, { recursive: true });
    const hoy = require(path.join(MCP, 'lib', 'fecha-hoy.js')).diaLocal(Date.now());
    fs.writeFileSync(path.join(env.LAGRANGE_ALMAS_DIR, 'web-agy.json'), JSON.stringify({ dia: hoy, usadas: 4, registro: [] }));
    check('status: agy con el contador de hoy', webAgy.lineaEstado({ almasWeb: 'agy', almasWebTope: 20 }, { env }) === 'agy · hoy 4/20');
    check('status: apagada con la nota', /apagada \(sola, por un aviso de Google, 2026-12-09 15:00/.test(webAgy.lineaEstado({ almasWeb: 'apagada', almasWebApagadaPor: { fecha: '2026-12-09T15:00:00Z', motivo: 'x' } }, { env })));
    check('status: la línea está en agy_status', /Souls web search \(FEAT-240\): \$\{lineaWebAlmas\(config\)\}/.test(fuente('mcp-server/index.js')));

    const almacen = uso.crearAlmacenUso({ ruta: path.join(raiz, 'uso.json') });
    almacen.registrarLlamada({ tool: 'run', motor: 'antigravity', error: 'HTTP 429 quota' });
    const estadoAntes = JSON.parse(fs.readFileSync(path.join(raiz, 'uso.json'), 'utf8')).quota_status;
    almacen.registrarLlamada({ tool: 'web-almas', motor: 'antigravity', error: null, sinEstadoDeCuota: true });
    const estadoDespues = JSON.parse(fs.readFileSync(path.join(raiz, 'uso.json'), 'utf8')).quota_status;
    check('una búsqueda exitosa no cambia quota_status (R2 N4)', /RATE_LIMITED/.test(estadoAntes) && estadoDespues === estadoAntes);
  });

  check('web-config: el tope por defecto es 20', webConfig.TOPE_DEFECTO === 20);
  for (const d of [raiz]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
