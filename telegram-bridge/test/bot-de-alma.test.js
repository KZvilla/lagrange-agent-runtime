/**
 * FEAT-276 — El bot de un alma con el daemon andando: `bot.js` de verdad, en su proceso, contra un Telegram falso y un
 * KeePassXC falso. Nada sale a la red: el hijo carga antes un módulo que desvía `api.telegram.org` al servidor de acá, y
 * corta todo lo demás. Se lo mata antes de los 15 s, cuando empiezan las tareas diferidas del arranque.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA } from './harness.js';

const { stateFile } = crearEntorno();
const requireCjs = createRequire(import.meta.url);
const { crearKeepassFalso, asociacionDePrueba } = requireCjs('../../test/keepassxc-falso.js');
const kp = requireCjs('../../mcp-server/lib/keepassxc.js');
const semilla = requireCjs('../../mcp-server/almas/semilla.js');
const esq = await import('../web/v2/esquema.js');
const contrato = esq.cargarContrato();

const SECRETO = 'AAsecreto_de_mentira_para_probar_01';
const RAM = `2222222222:${SECRETO}`;
const REM = '3333333333:AAotro_secreto_de_mentira_para_probar';
const hasta = async (fn, que, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`no llegó: ${que}`); await new Promise((r) => setTimeout(r, 20)); } };

/** Un Telegram con lo justo. Como el de verdad, dos `getUpdates` a la vez del mismo bot dan 409 al primero. */
async function telegramFalso(conocidos) {
  const t = { conocidos: new Map(conocidos.map((x) => [x, `bot${x.split(':')[0][0]}_bot`])), enviados: [], conflictos: 0, sondeos: new Map(), cola: new Map(), vistos: [] };
  const servidor = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (d) => { cuerpo += d; });
    req.on('end', () => {
      const [, token, metodo] = /^\/bot([^/]+)\/(\w+)/.exec(req.url);
      const p = cuerpo ? JSON.parse(cuerpo) : {};
      const id = token.split(':')[0];
      const json = (codigo, j) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(codigo, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); } };
      t.vistos.push(`${id} ${metodo}`);
      if (!t.conocidos.has(token)) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      if (metodo === 'getMe') return json(200, { ok: true, result: { id: Number(id), is_bot: true, first_name: 'x', username: t.conocidos.get(token) } });
      if (metodo === 'sendMessage') { t.enviados.push({ id, ...p }); return json(200, { ok: true, result: { message_id: t.enviados.length, date: 0, chat: { id: p.chat_id, type: 'private' }, text: p.text } }); }
      if (metodo !== 'getUpdates') return json(200, { ok: true, result: true });
      const otro = t.sondeos.get(id);
      if (otro) { t.conflictos++; otro.cortar(); }
      const sondeo = {};
      const fin = (codigo, j) => { clearTimeout(sondeo.reloj); if (t.sondeos.get(id) === sondeo) t.sondeos.delete(id); json(codigo, j); };
      const entregar = () => { const pendientes = (t.cola.get(id) || []).filter((u) => u.update_id >= (p.offset || 0)); if (pendientes.length) { t.cola.set(id, []); fin(200, { ok: true, result: pendientes }); } return pendientes.length; };
      Object.assign(sondeo, { entregar, cortar: () => fin(409, { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' }) });
      t.sondeos.set(id, sondeo);
      res.on('close', () => fin(200, { ok: true, result: [] }));
      if (!entregar()) sondeo.reloj = setTimeout(() => fin(200, { ok: true, result: [] }), (p.timeout || 0) * 1000);
      return undefined;
    });
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  t.puerto = servidor.address().port;
  let n = 1;
  t.escribir = (id, text) => {
    const u = { update_id: n++, message: { message_id: n, date: Math.floor(Date.now() / 1000), chat: { id: 555, type: 'private' }, from: { id: 555, is_bot: false, first_name: 'U' }, text, ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.length }] } : {}) } };
    t.cola.set(id, [...(t.cola.get(id) || []), u]);
    t.sondeos.get(id)?.entregar();
  };
  t.cerrar = () => new Promise((r) => { servidor.close(r); servidor.closeAllConnections(); });
  return t;
}

const dir = path.dirname(stateFile);
const almasDir = path.join(dir, 'almas');
process.env.LAGRANGE_ALMAS_DIR = almasDir;
semilla.sembrar('ram', { name: 'Ram', personality: 'Seria', language: 'es' });
semilla.sembrar('rem', { name: 'Rem', personality: 'Serena', language: 'es' });

const telegram = await telegramFalso([FAKE_TOKEN, RAM, REM]);
const asociacion = asociacionDePrueba();
const keepass = await crearKeepassFalso({ bloqueada: true, asociaciones: { [asociacion.id]: asociacion.idKey }, entradas: { 'lagrange://telegram-rem': [{ password: REM }] } });

const preludio = path.join(dir, 'preludio.mjs');
fs.writeFileSync(preludio, `
import https from 'node:https';
import http from 'node:http';
const PUERTO = ${telegram.puerto};
https.request = (o, cb) => {
  if (String(o.hostname || o.host) !== 'api.telegram.org') throw new Error('sin red en la prueba');
  return http.request({ method: o.method, path: o.path, headers: o.headers, signal: o.signal, hostname: '127.0.0.1', port: PUERTO }, cb);
};
const real = globalThis.fetch;
globalThis.fetch = (url, o) => {
  const u = new URL(String(url));
  if (u.hostname === '127.0.0.1') return real(url, o);
  if (u.hostname !== 'api.telegram.org') return Promise.reject(new Error('sin red en la prueba'));
  return real('http://127.0.0.1:' + PUERTO + u.pathname, o);
};
`);
const envFile = path.join(dir, 'prueba.env');
const COMENTARIO = '# lo mío, que no se toca';
fs.writeFileSync(envFile, [COMENTARIO, `TELEGRAM_BOT_TOKEN=${FAKE_TOKEN}`, 'ALLOWED_USER_IDS=555', 'TELEGRAM_BOTS=rem', 'TELEGRAM_BOT_REM_TOKEN=keepassxc:telegram-rem', 'TELEGRAM_BOT_REM_VINCULO=alma:rem', ''].join('\r\n'));
const env = { ...process.env, TELEGRAM_BRIDGE_ENV_FILE: envFile, TELEGRAM_BRIDGE_DATA_DIR: dir, BRIDGE_WEB_PORT: '0', LAGRANGE_KEEPASSXC_SOCKET: keepass.ruta, WORKSPACE_DIR: dir, LAGRANGE_AGY_MODO: 'manual' };
for (const k of Object.keys(env)) if (/^(TELEGRAM_BOT|ALLOWED_USER_IDS|TELEGRAM_NOTIFY)/.test(k)) delete env[k];
kp.guardarAsociacion(asociacion, env);

const hijo = spawn(process.execPath, ['--import', pathToFileURL(preludio).href, path.join(import.meta.dirname, '..', 'bot.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const nacio = Date.now();
let log = '';
hijo.stdout.on('data', (d) => { log += d; });
hijo.stderr.on('data', (d) => { log += d; });
const alSalir = () => { try { hijo.kill('SIGKILL'); } catch {} };
process.once('exit', alSalir);
const mata = setTimeout(alSalir, 14000);

try {
  // --- S1: con la base bloqueada, el general anda y el alma espera.
  await hasta(() => log.includes('Bot conectado exitosamente como @bot1_bot'), `el general\n${log}`);
  assert(log.includes('• Bot rem: espera su token de KeePassXC'), log);
  assert(!log.includes('FATAL') && !/Bot rem descartado/.test(log), log);
  const credencial = await hasta(() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'api-v2.json'), 'utf8')); } catch { return null; } }, 'api-v2.json');
  const respuestas = [];
  const pedir = async (metodo, ruta, cuerpo) => {
    const r = await fetch(credencial.url + ruta, { method: metodo, headers: { authorization: `Bearer ${credencial.token}`, 'content-type': 'application/json' }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    respuestas.push(texto);
    return { status: r.status, j: JSON.parse(texto) };
  };
  const botDe = async (alma) => {
    const r = await pedir('GET', `/api/v2/sujetos/${alma}/bot`);
    assert.deepStrictEqual(esq.validar(contrato, 'respuestaBotDeAlma', r.j), []);
    return r.j.bot;
  };
  const capacidades = (await pedir('GET', '/api/v2/')).j;
  assert.strictEqual(capacidades.capacidades.botDeAlma, true);
  assert.deepStrictEqual(esq.validar(contrato, 'capacidades', capacidades), []);
  const espera = await botDe('rem');
  assert.deepStrictEqual([espera.estado, espera.codigo], ['esperando-keepassxc', 'bloqueada']);
  // FEAT-277 — Nadie le pidió a KeePassXC su ventana; quién espera sale en `salud`, y la ventana se abre solo a pedido.
  assert.strictEqual(capacidades.capacidades.desbloqueoAPedido, true);
  assert(!keepass.estado.pidieronDesbloqueo, 'el daemon abrió la ventana de KeePassXC por su cuenta');
  const salud = (await pedir('GET', '/api/v2/salud')).j;
  const { ok: _ok, ...agregado } = salud;
  assert.deepStrictEqual(esq.validar(contrato, 'salud', agregado), []);
  const aviso = salud.servicios.filter((x) => x.tipo === 'keepassxc');
  assert.deepStrictEqual(aviso.map((x) => [x.nombre, x.codigo]), [['rem', 'bloqueada']]);
  assert(!JSON.stringify(aviso).includes('telegram-rem'), 'el aviso nombra la entrada');
  assert.strictEqual((await fetch(`${credencial.url}/api/v2/secretos:desbloquear`, { method: 'POST' })).status, 401);
  assert(!keepass.estado.pidieronDesbloqueo);
  const ventana = await pedir('POST', '/api/v2/secretos:desbloquear');
  assert.deepStrictEqual([ventana.status, ventana.j], [200, { ok: true, desbloqueo: 'pedido' }]);
  assert.deepStrictEqual(esq.validar(contrato, 'respuestaDesbloqueo', ventana.j), []);
  assert.strictEqual(keepass.estado.pidieronDesbloqueo, 1);
  console.log('✔ Test 277a: el daemon no abre la ventana de KeePassXC; lo dice en salud, y se abre solo a pedido');
  assert.strictEqual((await botDe('ram')).estado, 'sin-bot');
  assert.strictEqual((await pedir('GET', '/api/v2/sujetos/nadie/bot')).status, 404);

  // Los eventos, como los lee la terminal.
  const eventos = [];
  const flujo = await fetch(`${credencial.url}/api/v2/eventos?temas=sujeto:*`, { headers: { authorization: `Bearer ${credencial.token}` } });
  (async () => { let b = ''; try { for await (const d of flujo.body) { b += Buffer.from(d).toString('utf8'); let i; while ((i = b.indexOf('\n\n')) >= 0) { const l = b.slice(0, i).split('\n').find((x) => x.startsWith('data: ')); b = b.slice(i + 2); if (l) eventos.push(JSON.parse(l.slice(6))); } } } catch {} })();

  keepass.desbloquear();
  await hasta(async () => (await botDe('rem')).estado === 'conectado', `rem al desbloquear\n${log}`);
  assert(log.includes('✅ Bot rem conectado como @bot3_bot'), log);
  const deMas = await pedir('POST', '/api/v2/secretos:desbloquear');
  assert.deepStrictEqual([deMas.status, deMas.j.motivo, keepass.estado.pidieronDesbloqueo], [409, 'nada-espera', 1], 'sin nadie que espere, la ventana no se abre');
  assert.strictEqual((await pedir('GET', '/api/v2/salud')).j.servicios.filter((x) => x.tipo === 'keepassxc').length, 0);
  console.log('✔ Test 276a: con KeePassXC bloqueado el daemon arranca, y el bot del alma entra solo al desbloquear');

  // --- S2: poner uno sin reiniciar.
  const puesto = await pedir('POST', '/api/v2/sujetos/ram/bot', { token: RAM });
  assert.strictEqual(puesto.status, 202);
  assert.deepStrictEqual(esq.validar(contrato, 'respuestaBotDeAlma', puesto.j), [], 'la promesa no viaja en la respuesta');
  assert.strictEqual(puesto.j.bot.estado, 'configurando');
  const listo = await hasta(async () => { const b = await botDe('ram'); return b.estado === 'conectado' && b; }, `ram\n${log}`);
  assert.deepStrictEqual(listo, { estado: 'conectado', usuario: 'bot2_bot', origen: 'keepassxc', motivo: null, paso: null, fallo: null, codigo: null });
  telegram.escribir('2222222222', '/help');
  await hasta(() => telegram.enviados.some((m) => m.id === '2222222222' && /Ram/.test(m.text)), 'el alma nueva contesta');
  const cambios = eventos.filter((e) => e.tipo === 'bot.cambio' && e.tema === 'sujeto:ram');
  assert(cambios.length >= 4 && cambios.at(-1).datos.bot.estado === 'conectado', JSON.stringify(cambios));
  for (const e of cambios) assert.deepStrictEqual(esq.validar(contrato, 'evento:bot.cambio', e.datos), []);
  console.log('✔ Test 276b: un bot puesto por la API contesta sin reiniciar, y el avance llega por eventos');

  // --- Quitarlo y volver a ponerlo en el momento: ningún 409, un solo sondeo.
  const quitado = await pedir('DELETE', '/api/v2/sujetos/ram/bot');
  assert.deepStrictEqual(quitado.j, { ok: true, bot: { estado: 'sin-bot', usuario: null, origen: null, motivo: null, paso: null, fallo: null, codigo: null }, queda: 'telegram-ram' });
  assert.strictEqual((await pedir('POST', '/api/v2/sujetos/ram/bot', { entrada: 'telegram-ram' })).status, 202);
  await hasta(async () => (await botDe('ram')).estado === 'conectado', `ram otra vez\n${log}`);
  await hasta(() => telegram.sondeos.has('2222222222'), 'el sondeo nuevo');
  assert.strictEqual(telegram.conflictos, 0, 'nunca hubo dos getUpdates del mismo bot a la vez');
  const antes = telegram.enviados.length;
  telegram.escribir('2222222222', '/help');
  await hasta(() => telegram.enviados.length > antes, 'contesta otra vez');
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(telegram.enviados.length, antes + 1, 'y una sola vez');

  // --- Quitarlo del todo: deja de escuchar, y los demás siguen.
  await pedir('DELETE', '/api/v2/sujetos/ram/bot');
  await hasta(() => !telegram.sondeos.has('2222222222'), 'deja de escuchar');
  telegram.escribir('2222222222', '/help');
  telegram.escribir('3333333333', '/help');
  await hasta(() => telegram.enviados.some((m) => m.id === '3333333333'), 'rem sigue');
  assert.strictEqual(telegram.enviados.length, antes + 2, 'el quitado no contesta');
  assert((await pedir('GET', '/api/v2/')).j.ok && telegram.sondeos.has(BOT_ID_PRUEBA), 'el general sigue');
  console.log('✔ Test 276c: quitar y volver a poner en el momento no da 409; quitado, no contesta y los demás siguen');

  // --- Un token que Telegram no reconoce.
  await pedir('POST', '/api/v2/sujetos/ram/bot', { token: '4444444444:AAmalo_de_mentira_para_probar_01' });
  const fallo = await hasta(async () => { const b = await botDe('ram'); return b.fallo && b; }, 'el fallo');
  assert.strictEqual(fallo.fallo, 'Telegram no reconoce ese token');
  assert.strictEqual(fallo.estado, 'sin-bot');
  assert(!keepass.estado.entradas['lagrange://telegram-ram-2'], 'no se guardó');

  // --- Nada de lo secreto quedó en ningún lado, y el .env es el de antes.
  const enElEnv = fs.readFileSync(envFile, 'utf8');
  assert(enElEnv.startsWith(`${COMENTARIO}\r\n`) && !/[^\r]\n/.test(enElEnv) && !enElEnv.includes('_RAM_') && enElEnv.includes('TELEGRAM_BOTS=rem\r\n'), enElEnv);
  const estadoEnDisco = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : '';
  for (const s of [SECRETO, REM.split(':')[1], 'AAmalo_de_mentira']) {
    for (const [donde, texto] of Object.entries({ log, 'las respuestas': respuestas.join(), 'los eventos': JSON.stringify(eventos), 'state.json': estadoEnDisco, 'el .env': enElEnv })) assert(!texto.includes(s), `el secreto está en ${donde}`);
  }
  assert(Date.now() - nacio < 13000, 'terminó antes de las tareas diferidas del arranque');
  console.log('✔ Test 276d: un token malo se dice y no se guarda; ningún secreto queda en el log, los eventos, las respuestas ni el estado');
} catch (err) {
  console.error(log);
  throw err;
} finally {
  clearTimeout(mata);
  const murio = new Promise((r) => hijo.once('exit', r));
  alSalir();
  if (hijo.exitCode === null && hijo.signalCode === null) await murio;
  await telegram.cerrar();
  await keepass.cerrar();
}

// ------------------------------------------------------------------------------
// En este proceso: lo que el daemon entero no deja ver.
// ------------------------------------------------------------------------------
{
  process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
  const botMod = await import('../bot.js');
  const state = await import('../state.js');
  const ID = '2222222222';
  const conf = { nombre: 'ram', botId: ID, token: RAM, vinculo: { tipo: 'alma', ref: 'ram' }, usuarios: new Set(['555']) };
  const crear = () => {
    const b = botMod.createBot({ token: RAM, allowedUserIds: conf.usuarios, vinculo: conf.vinculo, nombre: 'ram' });
    b.paradas = 0;
    b.stop = async () => { b.paradas++; };
    return b;
  };
  const alVigia = [];
  const vigia = { arranqueFallido: () => alVigia.push('fallo'), arranqueBueno: () => alVigia.push('bien'), olvidar: (n) => alVigia.push(`olvidar ${n}`) };

  // F1 — Quitado con un turno en curso: su respuesta y su error todavía salen por él.
  const primero = crear();
  state.abrirMesas([{ ref: { bot: ID, chat: -100 }, nombradas: ['otra_bot'] }]);
  state.abrirMesas([{ ref: { bot: ID, chat: -200 }, nombradas: ['otra_bot'] }]);
  state.abrirMesas([{ ref: { bot: '3333333333', chat: -100 }, nombradas: ['otra_bot'] }]);
  await botMod.pararBotDeAlma('ram', { vigia });
  assert.strictEqual(primero.paradas, 1);
  assert.strictEqual(botMod.salidaParaTests({ bot: ID, chat: 555 }), primero.api, 'la salida del turno en curso sigue');
  assert.deepStrictEqual(alVigia, ['olvidar ram']);
  assert(!state.getMesa({ bot: ID, chat: -100 }) && !state.getMesa({ bot: ID, chat: -200 }) && state.getMesa({ bot: '3333333333', chat: -100 }), 'se levantan sus mesas y no las de otro');
  await botMod.pararBotDeAlma('ram', { vigia });
  assert.strictEqual(primero.paradas, 1, 'parar dos veces no hace nada');

  // Retirado, no atiende.
  const salidas = [];
  primero.api.config.use(async (prev, method) => { salidas.push(method); return { ok: true, result: true }; });
  primero.botInfo = { id: Number(ID), is_bot: true, first_name: 'r', username: 'ram_bot' };
  await primero.handleUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: 555, type: 'private' }, from: { id: 555, is_bot: false, first_name: 'U' }, text: '/help', entities: [{ type: 'bot_command', offset: 0, length: 5 }] } });
  assert.deepStrictEqual(salidas, [], 'un pedido que llega tarde no se contesta');

  // Un reintento pendiente no revive a uno quitado ni duplica a uno vuelto a poner.
  crear();
  let intentos = 0;
  const falla = () => { intentos++; return Promise.reject(Object.assign(new Error('x'), { error: { error_code: 409, description: 'Conflict' } })); };
  botMod.arrancarBotExtra(conf, { iniciar: falla, reintentoMs: 30, vigia, menu: () => {} });
  await hasta(() => intentos >= 1, 'el primer intento');
  await new Promise((r) => setTimeout(r, 5));
  await botMod.pararBotDeAlma('ram', { vigia, conservar: ID });
  let buenos = 0;
  await botMod.iniciarBotDeAlma(conf, { iniciar: (b, alEmpezar) => { buenos++; alEmpezar({ username: 'ram_bot' }); return new Promise(() => {}); }, vigia, menu: () => {} });
  await new Promise((r) => setTimeout(r, 90));
  assert.deepStrictEqual([intentos, buenos], [1, 1], 'un solo arranque vivo');

  // Quitado mientras conectaba: cuando contesta, no se anota nada.
  await botMod.pararBotDeAlma('ram', { vigia });
  crear();
  let conectar;
  alVigia.length = 0;
  botMod.arrancarBotExtra(conf, { iniciar: (b, alEmpezar) => { conectar = () => alEmpezar({ username: 'ram_bot' }); return new Promise(() => {}); }, vigia, menu: () => alVigia.push('menú') });
  await botMod.pararBotDeAlma('ram', { vigia });
  conectar();
  assert.deepStrictEqual(alVigia, ['olvidar ram'], 'ni conectado ni menú');

  // El mismo bot espera a que el anterior termine de parar.
  const lento = crear();
  let soltar;
  lento.stop = () => new Promise((r) => { soltar = r; });
  const parada = botMod.pararBotDeAlma('ram', { vigia });
  let arranco = false;
  const arranque = botMod.iniciarBotDeAlma(conf, { iniciar: () => { arranco = true; return new Promise(() => {}); }, vigia, menu: () => {} });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(arranco, false, 'todavía no');
  soltar();
  await Promise.all([parada, arranque]);
  assert.strictEqual(arranco, true);
  // Y si parar se cuelga, sigue al tope.
  const colgado = crear();
  colgado.stop = () => new Promise(() => {});
  await botMod.pararBotDeAlma('ram', { vigia, topeMs: 20 });

  // La redacción es del proceso: también lo que no tiene la forma de siempre.
  crear();
  assert.strictEqual(botMod.taparParaTests(`a ${SECRETO} b`), 'a [REDACTED] b', 'la parte secreta suelta');
  botMod.resetRuntimeState();
  console.log('✔ Test 276e: quitado con un turno en curso, reintentos viejos, conexiones tardías, paradas lentas y redacción');
}
process.exit(0);
