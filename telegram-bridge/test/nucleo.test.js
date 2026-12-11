import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, tg, registrarTemporal } from './harness.js';

const { stateFile: TEST_STATE_FILE } = crearEntorno();
const { resolveAgyBin, getAgyStatus, loadPolicy, resolveWorkspace, resolveExtraDirs } = await import('../executor.js');
const { formatElapsed } = await import('../formatter.js');
const state = await import('../state.js');
const queue = await import('../queue.js');
const claudeLauncher = await import('../claude-launcher.js');

process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const {
  createBot, resetRuntimeState, avisoDeDespacho, buildWorkspacesKeyboard,
  buildStopMessageAndKeyboard, armarPromptDeReaccion, ALLOWED_UPDATES, iniciarPolling
} = await import('../bot.js');

const testChatId = 999999999;

const USUARIO_OK = '555000111';
const USUARIO_AJENO = '999888777';

/**
 * Construye un bot cuyas llamadas a la API se capturan en lugar de salir a la
 * red. Un transformer que no llama a `prev` corta la petición en seco.
 */
function botDePrueba({ allowedUserIds = new Set([USUARIO_OK]), logFile, ahora } = {}) {
  const bot = createBot({ token: FAKE_TOKEN, allowedUserIds, logFile, ahora });
  const llamadas = [];
  bot.api.config.use(async (prev, method, payload) => {
    llamadas.push({ method, payload });
    if (method === 'sendMessage') {
      return { ok: true, result: { message_id: llamadas.length, date: 0, chat: { id: 1 }, text: payload.text } };
    }
    return { ok: true, result: true };
  });
  bot.botInfo = {
    id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'test', username: 'test_bot',
    can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business_account: false, has_main_web_app: false
  };
  return { bot, llamadas };
}

function updateDeTexto({ userId, chatId = userId, chatType = 'private', text = 'hola', updateId = 1 }) {
  return {
    update_id: updateId,
    message: {
      message_id: 100 + updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(chatId), type: chatType, title: chatType === 'private' ? undefined : 'Grupo' },
      from: { id: Number(userId), is_bot: false, first_name: 'Test' },
      text
    }
  };
}
const { execFileSync: execFileSyncReal } = await import('node:child_process');
const DENY_POR_DEFECTO = ['.env*', '**/*.key', '**/*.pem'];

/** Repo git real en un temporal, con identidad propia: sin ella `commit` falla en CI. */
function repoDeLectura() {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lectura-')));
  const g = (...args) => execFileSyncReal('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSyncReal('git', ['init', '-q', repo], { stdio: 'ignore' });
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  return { repo, g };
}

function comandoDe(text, updateId, userId = USUARIO_OK) {
  const cmd = text.split(/\s/)[0];
  return {
    update_id: updateId,
    message: {
      message_id: 1000 + updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(userId), type: 'private' },
      from: { id: Number(userId), is_bot: false, first_name: 'Test' },
      text,
      entities: [{ type: 'bot_command', offset: 0, length: cmd.length }]
    }
  };
}

const textosEnviados = (llamadas) => llamadas.filter((c) => c.method === 'sendMessage').map((c) => c.payload.text).join('\n');
const updateDeReaccion = ({
  userId = USUARIO_OK,
  chatId = userId,
  chatType = 'private',
  messageId,
  oldReaction = [],
  newReaction = [],
  updateId
}) => ({
  update_id: updateId,
  message_reaction: {
    chat: { id: Number(chatId), type: chatType, title: chatType === 'private' ? undefined : 'Grupo' },
    message_id: messageId,
    user: { id: Number(userId), is_bot: false, first_name: 'Test' },
    date: Math.floor(Date.now() / 1000),
    old_reaction: oldReaction,
    new_reaction: newReaction
  }
});

const emoji = (valor) => ({ type: 'emoji', emoji: valor });
// Test 120 [BE-020]: una reacción sobre una nota de voz se responde en texto y
// además con voz; sobre texto, solo texto. La voz no frena la cola, no se apila
// sobre otra síntesis y su falla no se lleva el texto.
{
  const botMod = await import('../bot.js');
  const almasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'almas-voz-'));
  process.env.LAGRANGE_ALMAS_DIR = almasDir;
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  let reloj = 500_000;
  const { bot, llamadas } = botDePrueba({ ahora: () => reloj });
  // La nota de voz devuelve un mensaje, como Telegram.
  bot.api.config.use(async (prev, method, payload) => {
    if (method === 'sendVoice' || method === 'sendAudio') {
      llamadas.push({ method, payload });
      return { ok: true, result: { message_id: 90000 + llamadas.length, date: 0, chat: { id: Number(USUARIO_OK) } } };
    }
    return prev(method, payload);
  });
  botMod.resetRuntimeState();
  const sintesis = [];
  let resultadoVoz = 'ok';
  botMod.usarEjecutoresDePrueba({
    charlar: async (args) => ({ ok: true, clave: args.clave, respuesta: 'Ya te escuché, no insistas.', aplicadas: [], rechazadas: [] }),
    sintetizar: async (op) => {
      sintesis.push(op);
      if (resultadoVoz === 'falla') return { ok: false, motivo: 'voicebox_caido' };
      const wavPath = path.join(almasDir, `voz-${sintesis.length}.wav`);
      fs.writeFileSync(wavPath, 'RIFF....WAVEfmt prueba');
      return { ok: true, wavPath };
    }
  });
  const esperar = async (cond, ms = 3000) => {
    const limite = Date.now() + ms;
    while (!cond() && Date.now() < limite) await new Promise((r) => setTimeout(r, 5));
  };
  const chat = Number(USUARIO_OK);
  const voces = () => llamadas.filter((x) => x.method === 'sendVoice');

  try {
    // 1. Sobre una nota de voz: texto primero, después la voz.
    state.registrarReaccionable(84000, { alma: 'alya', modalidad: 'voz', extracto: 'Te mandé un audio.' }, tg(chat));
    await bot.handleUpdate(updateDeReaccion({ messageId: 84000, newReaction: [emoji('❤')], updateId: 2000 }));
    await esperar(() => voces().length === 1);
    const texto = llamadas.find((x) => x.method === 'sendMessage' && String(x.payload.text).includes('no insistas'));
    assert(texto, 'la respuesta en texto sale igual');
    assert.strictEqual(voces().length, 1, 'y además sale una nota de voz');
    assert(llamadas.indexOf(texto) < llamadas.indexOf(voces()[0]), 'el texto va primero');
    assert.strictEqual(sintesis[0].voz, 'Alya', 'con la voz del alma');
    assert.strictEqual(sintesis[0].texto, 'Ya te escuché, no insistas.', 'leyendo la respuesta');
    assert.deepStrictEqual(voces()[0].payload.reply_parameters, { message_id: 84000, allow_sending_without_reply: true }, 'la voz también responde al mensaje reaccionado');
    await esperar(() => !fs.existsSync(path.join(almasDir, 'voz-1.wav')));
    assert(!fs.existsSync(path.join(almasDir, 'voz-1.wav')), 'el wav se borra después de mandarlo');
    const idVoz = 90000 + llamadas.indexOf(voces()[0]) + 1;
    const registrada = state.getReaccionable(idVoz, tg(chat));
    assert(registrada && registrada.modalidad === 'voz', 'la nota nueva es reaccionable como voz');

    // 2. Sobre texto: solo texto.
    reloj += 20_000;
    state.registrarReaccionable(84001, { alma: 'alya', modalidad: 'texto', extracto: 'Te escribí.' }, tg(chat));
    const antes = sintesis.length;
    await bot.handleUpdate(updateDeReaccion({ messageId: 84001, newReaction: [emoji('👍')], updateId: 2001 }));
    await esperar(() => !botMod.carrilOcupado('alma'));
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(sintesis.length, antes, 'una reacción sobre texto no sintetiza');

    // 3. La síntesis falla: el texto ya llegó y nada revienta.
    reloj += 20_000;
    resultadoVoz = 'falla';
    const mensajesAntes = llamadas.filter((x) => x.method === 'sendMessage').length;
    state.registrarReaccionable(84002, { alma: 'alya', modalidad: 'voz', extracto: 'Otro audio.' }, tg(chat));
    await bot.handleUpdate(updateDeReaccion({ messageId: 84002, newReaction: [emoji('🔥')], updateId: 2002 }));
    await esperar(() => sintesis.length === antes + 1);
    await new Promise((r) => setTimeout(r, 50));
    assert(llamadas.filter((x) => x.method === 'sendMessage').slice(mensajesAntes).some((x) => String(x.payload.text).includes('no insistas')), 'el texto llegó aunque la voz falló');
    assert.strictEqual(voces().length, 1, 'y no se mandó ninguna nota');

    // 4. Con otra síntesis en curso, no se apila GPU.
    resultadoVoz = 'ok';
    const task = { voz: 'Alya', clave: 'alya' };
    const ctxFalso = { chat: { id: chat }, replyWithVoice: async () => { throw new Error('no debería llamarse'); } };
    let soltar;
    botMod.usarEjecutoresDePrueba({ sintetizar: () => new Promise((r) => { soltar = r; }) });
    const primera = botMod.responderConVoz(ctxFalso, task, { respuesta: 'uno' });
    const segunda = await botMod.responderConVoz(ctxFalso, task, { respuesta: 'dos' });
    assert.deepStrictEqual(segunda, { ok: false, motivo: 'ocupado' }, 'con el cerrojo tomado no sintetiza');
    soltar({ ok: false, motivo: 'cancelada' });
    await primera;
    const liberado = await botMod.escucharTarea('t_noexiste');
    assert.strictEqual(liberado.codigo, 404, 'y al terminar el cerrojo queda libre para la web');
  } finally {
    botMod.resetRuntimeState();
    delete process.env.LAGRANGE_ALMAS_DIR;
    try { fs.rmSync(almasDir, { recursive: true, force: true }); } catch {}
  }
}
console.log('✔ Test 120 [BE-020]: una reacción sobre voz se responde también con voz, sin frenar ni apilar');

// Test 127 [FEAT-075]: motor, modelo y esfuerzo por alma desde la terminal.
// Solo roles de sujetos existentes (`alma:<clave>`, `consolidar:<clave>`), los de
// intención y las reglas generales; validación estricta sin tocar el archivo; claude dispara sondas en
// segundo plano; y el estado "corriendo" sale del testigo.
{
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { crearNucleoWeb } = await import('../web/nucleo.js');
  const motoresMod = req('../../mcp-server/motores/index.js');
  const { catalogo } = req('../../mcp-server/motores/niveles.js');
  const { guardarRol, rutaConfigGlobal } = req('../../mcp-server/motores/config-motores.js');
  const { validarRoles } = req('../../mcp-server/motores/roles.js');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-feat075-'));
  const ruta = rutaConfigGlobal(home);
  const disparos = [];
  let sondasCorriendo = false;
  let huellas = 0;
  const motores = {
    config: () => {
      if (!fs.existsSync(ruta)) return { motores: {}, avisos: [] };
      const r = validarRoles(JSON.parse(fs.readFileSync(ruta, 'utf8')).motores?.roles);
      return { motores: { roles: r.roles }, avisos: r.avisos };
    },
    elegir: (config, rol) => { const e = motoresMod.elegir(config, rol); return { motor: e.motor.id, modelo: e.modelo, esfuerzo: e.esfuerzo }; },
    catalogo,
    guardarRol: (rol, entrada) => guardarRol(rol, entrada, { homeDir: home }),
    sondasClaude: () => ({
      corriendo: () => sondasCorriendo,
      huellaActual: () => { huellas++; return { versionCli: '1' }; },
      leerSondas: async (perfil, { huella } = {}) => { assert(huella, 'la huella llega calculada'); return { ok: false, motivo: 'todavía no se verificó' }; },
      dispararSiHaceFalta: async () => { disparos.push('claude'); return []; }
    })
  };
  const bot = {
    almasDisponibles: () => [{ clave: 'alya', voz: 'Alya' }, { clave: 'tm', voz: 'TM' }]
  };
  const nucleo = crearNucleoWeb({ bot, almas: {}, motores });
  try {
    assert.strictEqual((await crearNucleoWeb({ bot, almas: {} }).motoresV2()).codigo, 503, 'sin motores inyectados');

    const inicial = await nucleo.motoresV2();
    assert.deepStrictEqual(inicial.sujetos.map((s) => s.rol), ['alma:alya', 'alma:tm', 'consolidar:alya', 'consolidar:tm']);
    assert(inicial.sujetos.every((s) => s.efectivo.motor === 'antigravity' && s.origen === null && s.propio === null), 'sin config: todo antigravity, por defecto');
    assert.strictEqual(inicial.sondas, null, 'sin claude no se leen sondas');
    assert(inicial.catalogo.some((c) => c.motor === 'claude'), 'trae el catálogo');

    for (const rol of ['alma:nadie', '', 'alma:TM', 'consolidar:nadie', 'consolidar:TM']) {
      assert.strictEqual((await nucleo.guardarMotor({ rol, motor: 'antigravity' })).codigo, 404, `rol no editable: ${rol}`);
    }
    for (const rol of ['cast', 'cast:revisor']) {
      const r = await nucleo.guardarMotor({ rol, motor: 'claude', modelo: 'sonnet' });
      assert(r.codigo === 400 && r.campo === 'rol' && /se retiró en 4\.0\.0/.test(r.error), `${rol}: ${JSON.stringify(r)}`);
    }
    const haiku = await nucleo.guardarMotor({ rol: 'alma:tm', motor: 'claude', modelo: 'claude-haiku-4-5', esfuerzo: 'high' });
    assert.strictEqual(haiku.codigo, 400);
    assert.match(haiku.error, /no admite esfuerzo/);
    assert(!fs.existsSync(ruta), 'un rechazo no crea el archivo');
    assert.strictEqual(disparos.length, 0, 'ni dispara sondas');

    const ok = await nucleo.guardarMotor({ rol: 'alma:tm', motor: 'claude', modelo: 'sonnet', esfuerzo: 'medium' });
    assert.strictEqual(ok.ok, true, ok.error);
    const tm = ok.sujetos.find((s) => s.rol === 'alma:tm');
    assert.deepStrictEqual(tm.efectivo, { motor: 'claude', modelo: 'sonnet', esfuerzo: 'medium' });
    assert.strictEqual(tm.origen, 'alma:tm');
    assert.strictEqual(ok.sujetos.find((s) => s.rol === 'alma:alya').efectivo.motor, 'antigravity', 'la otra alma no cambia');
    assert.deepStrictEqual(disparos, ['claude'], 'claude dispara sondas si hacen falta');
    assert.deepStrictEqual(ok.sondas, { claude: { estado: 'no-vigentes', motivo: 'todavía no se verificó' } });
    assert.strictEqual(huellas, 1, 'una huella por pedido, no una por perfil (where.exe es síncrono)');
    sondasCorriendo = true;
    assert.strictEqual((await nucleo.motoresV2()).sondas.claude.estado, 'corriendo', 'el testigo manda');
    sondasCorriendo = false;

    const otra = await nucleo.guardarMotor({ rol: 'alma:alya', motor: 'antigravity', modelo: 'gemini-3.1-pro', esfuerzo: 'high' });
    assert.strictEqual(otra.sujetos.find((s) => s.rol === 'alma:alya').efectivo.modelo, 'gemini-3.1-pro');
    assert.strictEqual(disparos.length, 1, 'agy no dispara sondas de claude');

    // FEAT-079 — La consolidación del alma se edita aparte y no toca su charla.
    const cons = await nucleo.guardarMotor({ rol: 'consolidar:tm', motor: 'antigravity', modelo: 'gemini-3.8-flash', esfuerzo: 'low' });
    assert.strictEqual(cons.ok, true, cons.error);
    const consTm = cons.sujetos.find((s) => s.rol === 'consolidar:tm');
    assert.deepStrictEqual([consTm.tipo, consTm.general, consTm.origen, consTm.efectivo.modelo], ['consolidacion', 'consolidar', 'consolidar:tm', 'gemini-3.8-flash']);
    assert.strictEqual(cons.sujetos.find((s) => s.rol === 'alma:tm').efectivo.motor, 'claude', 'la charla del alma sigue en claude');
    assert.strictEqual(cons.sujetos.find((s) => s.rol === 'consolidar:alya').origen, null, 'la otra alma no cambia');

    const quitado = await nucleo.guardarMotor({ rol: 'alma:tm', quitar: true });
    assert.strictEqual(quitado.sujetos.find((s) => s.rol === 'alma:tm').origen, null, 'vuelve a heredar');
    assert.strictEqual(JSON.parse(fs.readFileSync(ruta, 'utf8')).motores.roles['alma:alya'].esfuerzo, 'high', 'quitar uno no toca los demás');

  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
console.log('✔ Test 127 [FEAT-075]: motor por alma desde la API');

// Test 133 [FEAT-081, FEAT-171]: buscar en lo que el alma supo, desde el panel.
// FEAT-171 — Busca en el archivo local con la misma regla que la charla: sin
// servicio. El núcleo valida, recorta a 10 y marca lo que sigue también en la
// memoria caliente.
{
  const { crearNucleoWeb, TOPE_PROFUNDA } = await import('../web/nucleo.js');
  const { createRequire } = await import('node:module');
  const archivoReal = createRequire(import.meta.url)('../../mcp-server/almas/archivo.js');
  const bot = { almasDisponibles: () => [{ clave: 'alya', voz: 'Alya' }] };
  const recuerdos = {
    leer: (_ruta, prefijo) => ({ prefijo }),
    entradas: (m) => (m.prefijo === 'm' ? [{ id: 'm1', texto: 'uno' }] : [{ id: 'u2', texto: 'dos' }]),
    usado: () => 3,
    TOPE_MEMORIA: 100,
    TOPE_USUARIO: 100
  };
  const rutas = { rutasDe: () => ({ memoria: 'memoria.md' }), rutaUsuario: () => 'usuario.md' };
  let respuesta = null;
  const pedidos = [];
  const archivo = {
    ID_VALIDO: archivoReal.ID_VALIDO,
    tokensSignificativos: archivoReal.tokensSignificativos,
    leer: (_clave, o = {}) => (o.compartido ? [{ id: 'tu1', fecha: '2026-10-18', texto: 'compartido', tema: null }] : [{ id: 'm9', fecha: '2026-09-21', texto: 'archivado', tema: 'juegos' }]),
    buscar: (clave, q, opciones) => {
      pedidos.push({ clave, q, opciones });
      if (respuesta instanceof Error) throw respuesta;
      return respuesta;
    }
  };
  const nucleo = crearNucleoWeb({ bot, almas: { recuerdos, rutas, archivo } });

  assert.strictEqual((await nucleo.buscarProfunda('nadie', 'qué toma de mañana')).codigo, 404, 'alma inexistente');
  assert.strictEqual((await nucleo.buscarProfunda('alya', 'x'.repeat(501))).codigo, 400, 'consulta larga');
  const vacia = await nucleo.buscarProfunda('alya', 'hola, ¿cómo estás?');
  assert.strictEqual(vacia.codigo, 422, 'sin palabras que digan de qué se habla');
  assert.strictEqual(vacia.error, 'Escribí de qué querés buscar.');
  assert.strictEqual(pedidos.length, 0, 'sin leer el archivo');
  const sinModulo = crearNucleoWeb({ bot, almas: { recuerdos, rutas } });
  assert.strictEqual((await sinModulo.buscarProfunda('alya', 'qué toma de mañana')).codigo, 503, 'sin el módulo inyectado');
  assert.strictEqual(sinModulo.memoria('alya').profunda, false, 'sin módulo, apagada');
  assert.deepStrictEqual(sinModulo.memoria('alya').archivo, [], 'y sin archivo');

  respuesta = new Error('explotó en C:\interno');
  const excepcion = await nucleo.buscarProfunda('alya', 'qué toma de mañana');
  assert.strictEqual(excepcion.codigo, 503, 'una excepción es 503');
  assert(!JSON.stringify(excepcion).includes('interno'), 'sin el motivo');

  const resultados = [
    { id: 'm1', texto: 'sigue en su memoria', fecha: '2026-09-18' },
    { id: 'U2', texto: 'sigue en lo que saben', fecha: '2026-09-18' },
    { id: 'm9', texto: 'se archivó', fecha: null },
    { id: 'tmabc', texto: 'rechazado por tope', fecha: '2026-10-01' },
    { id: 'raro!', texto: 'id con otra forma' },
    ...Array.from({ length: 7 }, (_, i) => ({ id: null, texto: `sin id ${i}` }))
  ];
  respuesta = { resultados, omitidas: [] };
  const r = await nucleo.buscarProfunda('alya', 'qué toma de mañana');
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(pedidos.at(-1).opciones.limite, TOPE_PROFUNDA, 'pide el tope');
  assert.strictEqual(r.resultados.length, TOPE_PROFUNDA, 'recorta a 10 aunque vengan 12');
  assert.deepStrictEqual(r.resultados.slice(0, 5).map((e) => [e.id, e.enArchivo]),
    [['m1', true], ['u2', true], ['m9', false], ['tmabc', false], [null, false]], 'enArchivo (también en la memoria caliente) e ids');
  assert.strictEqual(r.resultados[2].creado, null, 'sin fecha, null');
  assert.strictEqual(r.resultados[3].creado, '2026-10-01', 'la fecha del archivo');
  assert(r.resultados.every((e) => Object.keys(e).sort().join() === 'creado,enArchivo,id,texto'), 'solo los campos de la vista');

  const m = nucleo.memoria('alya');
  assert.strictEqual(m.profunda, true, 'memoria() dice que hay buscador');
  assert.deepStrictEqual(m.archivo.map((e) => e.id), ['m9', 'tu1'], 'y trae lo archivado, del alma y compartido');
  assert.strictEqual(m.archivo[0].tema, 'juegos');

}
console.log('✔ Test 133 [FEAT-081, FEAT-171]: el archivo del alma en el panel');

// Test 136 [FEAT-085]: cuenta de Claude por rol en la API. La
// muestra y la CONSERVA al cambiar el modelo (no la edita: se asigna con
// set_config); las sondas se leen y disparan por cuenta; el pie la nombra.
{
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { crearNucleoWeb } = await import('../web/nucleo.js');
  const { etiquetaDeMotor } = await import('../bot.js');
  const motoresMod = req('../../mcp-server/motores/index.js');
  const { catalogo } = req('../../mcp-server/motores/niveles.js');
  const { guardarRol, rutaConfigGlobal } = req('../../mcp-server/motores/config-motores.js');
  const { validarRoles } = req('../../mcp-server/motores/roles.js');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-feat085-'));
  const ruta = rutaConfigGlobal(home);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, JSON.stringify({ motores: {
    cuentas: { trabajo: { configDir: path.join(home, '.claude-work') } },
    roles: { 'alma:alya': { motor: 'claude', modelo: 'sonnet', cuenta: 'trabajo' } }
  } }));
  const leidas = [];
  const disparadas = [];
  const motores = {
    config: () => {
      const r = validarRoles(JSON.parse(fs.readFileSync(ruta, 'utf8')).motores?.roles);
      return { motores: { roles: r.roles }, avisos: r.avisos };
    },
    elegir: (config, rol) => { const e = motoresMod.elegir(config, rol); return { motor: e.motor.id, modelo: e.modelo, esfuerzo: e.esfuerzo, cuenta: e.cuenta }; },
    catalogo,
    guardarRol: (rol, entrada) => guardarRol(rol, entrada, { homeDir: home }),
    sondasClaude: (clave) => ({
      corriendo: () => false,
      huellaActual: () => ({ versionCli: '1' }),
      leerSondas: async () => { leidas.push(clave); return { ok: clave === 'claude@trabajo', motivo: 'no' }; },
      dispararSiHaceFalta: async () => { disparadas.push(clave); return []; }
    })
  };
  const bot = { almasDisponibles: () => [{ clave: 'alya', voz: 'Alya' }] };
  const nucleo = crearNucleoWeb({ bot, almas: {}, motores });
  try {
    const vista = await nucleo.motoresV2();
    const deAlya = vista.sujetos.find((s) => s.rol === 'alma:alya');
    assert.strictEqual(deAlya.efectivo.cuenta, 'trabajo', 'la vista trae la cuenta');
    assert.deepStrictEqual(Object.keys(vista.sondas), ['claude@trabajo'], 'las sondas son las de la cuenta');
    assert(leidas.every((c) => c === 'claude@trabajo'), 'y se leen con su clave');

    // La terminal manda { motor, modelo, esfuerzo }: la cuenta no puede caerse.
    const cambio = await nucleo.guardarMotor({ rol: 'alma:alya', motor: 'claude', modelo: 'opus', esfuerzo: null });
    assert.strictEqual(cambio.ok, true, cambio.error);
    const guardado = JSON.parse(fs.readFileSync(ruta, 'utf8')).motores;
    assert.deepStrictEqual(guardado.roles['alma:alya'], { motor: 'claude', modelo: 'opus', esfuerzo: null, cuenta: 'trabajo' }, 'cambiar el modelo conserva la cuenta');
    assert.deepStrictEqual(guardado.cuentas, { trabajo: { configDir: path.join(home, '.claude-work') } }, 'y las cuentas quedan como estaban');
    assert.deepStrictEqual(disparadas, ['claude@trabajo'], 'dispara las sondas de la cuenta, no las de claude');

    assert.strictEqual(etiquetaDeMotor({ motor: 'claude', modeloReal: 'claude-sonnet-5', cuenta: 'trabajo' }), 'claude-sonnet-5 · claude · cuenta trabajo');
    assert.strictEqual(etiquetaDeMotor({ motor: 'claude', modeloReal: 'claude-sonnet-5' }), 'claude-sonnet-5 · claude', 'sin cuenta, el pie de siempre');
    // FEAT-173 — Un turno de Go que cayó a agy se avisa; Go normal lleva su pie; agy normal, nada.
    assert.strictEqual(etiquetaDeMotor({ motor: 'antigravity', fallback: { motivo: 'opencode-go' } }), 'agy (fallback: OpenCode Go no pudo)');
    assert.strictEqual(etiquetaDeMotor({ motor: 'opencode-go', modeloReal: 'deepseek-v4.1-flash' }), 'deepseek-v4.1-flash · opencode-go');
    assert.strictEqual(etiquetaDeMotor({ motor: 'antigravity' }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
console.log('✔ Test 136 [FEAT-085]: cuenta de Claude por rol en la API');

// Test 137 [FEAT-086]: la API dice a qué modelo resolvió el alias de cada
// rol (lo observado en turnos), solo si corresponde a lo configurado hoy, y
// marca un cambio reciente; los IDs completos se ofrecen después de los alias.
{
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { crearNucleoWeb, CAMBIO_RECIENTE_MS } = await import('../web/nucleo.js');
  const motoresMod = req('../../mcp-server/motores/index.js');
  const { catalogo } = req('../../mcp-server/motores/niveles.js');

  const AHORA = Date.parse('2026-09-25T12:00:00Z');
  let tabla = {
    'alma:alya': { motor: 'claude', modelo: 'opus' },
    'alma:fijo': { motor: 'claude', modelo: 'claude-opus-5' },
    'alma:viejo': { motor: 'claude', modelo: 'sonnet' }
  };
  const resoluciones = {
    'alma:alya': { alias: 'opus', cuenta: null, modelo: 'claude-opus-5-5', visto_en: '2026-09-25T11:00:00Z', anterior: { modelo: 'claude-opus-5', hasta: '2026-09-24T10:00:00Z' }, cambio_en: '2026-09-24T12:00:00Z' },
    // De otra configuración (el rol pedía haiku): no se muestra.
    'alma:viejo': { alias: 'haiku', cuenta: null, modelo: 'claude-haiku-4-5', visto_en: '2026-09-20T11:00:00Z', anterior: null, cambio_en: null }
  };
  const motores = {
    config: () => ({ motores: { roles: tabla }, avisos: [] }),
    elegir: (config, rol) => { const e = motoresMod.elegir(config, rol); return { motor: e.motor.id, modelo: e.modelo, esfuerzo: e.esfuerzo, cuenta: e.cuenta }; },
    catalogo,
    guardarRol: () => ({ ok: true, roles: tabla }),
    sondasClaude: () => ({ corriendo: () => false, huellaActual: () => ({}), leerSondas: async () => ({ ok: true }), dispararSiHaceFalta: async () => [] }),
    resoluciones: () => resoluciones
  };
  const bot = { almasDisponibles: () => ['alya', 'fijo', 'viejo'].map((clave) => ({ clave, voz: clave })) };
  const nucleo = crearNucleoWeb({ bot, almas: {}, motores, ahora: () => AHORA });
  const suj = async (rol) => (await nucleo.motoresV2()).sujetos.find((s) => s.rol === rol);

  const deAlya = await suj('alma:alya');
  assert.deepStrictEqual([deAlya.resolucion.modelo, deAlya.resolucion.anterior, deAlya.resolucion.cambioReciente], ['claude-opus-5-5', 'claude-opus-5', true]);
  assert.strictEqual((await suj('alma:viejo')).resolucion, null, 'una resolución de otro alias no se muestra');
  assert.strictEqual((await suj('alma:fijo')).resolucion, null, 'un ID sin turnos todavía no trae resolución');

  const pasado = crearNucleoWeb({ bot, almas: {}, motores, ahora: () => AHORA + CAMBIO_RECIENTE_MS });
  const tarde = (await pasado.motoresV2()).sujetos.find((s) => s.rol === 'alma:alya');
  assert.strictEqual(tarde.resolucion.cambioReciente, false, 'pasada una semana, el cambio deja de marcarse');

  tabla = { ...tabla, 'alma:alya': { motor: 'claude', modelo: 'opus', cuenta: 'trabajo' } };
  assert.strictEqual((await suj('alma:alya')).resolucion, null, 'con otra cuenta, la resolución vieja no vale');

  const sinResoluciones = crearNucleoWeb({ bot, almas: {}, motores: { ...motores, resoluciones: undefined } });
  assert((await sinResoluciones.motoresV2()).sujetos.every((s) => s.resolucion === null), 'sin historia, sin resolución (y no rompe)');

  const cat = (await nucleo.motoresV2()).catalogo.find((c) => c.motor === 'claude').modelos.map((m) => m.modelo);
  assert(cat.indexOf('claude-opus-5-5') > cat.indexOf('haiku'), 'los IDs van después de los alias');
}
console.log('✔ Test 137 [FEAT-086]: a qué modelo resuelve el alias de cada rol, en la API');
