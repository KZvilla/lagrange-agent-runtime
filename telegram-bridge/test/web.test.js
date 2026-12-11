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
function botDePrueba({ allowedUserIds = new Set([USUARIO_OK]), logFile, ahora, vinculo } = {}) {
  const bot = createBot({ token: FAKE_TOKEN, allowedUserIds, logFile, ahora, vinculo });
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
// Test 87 [FEAT-052]: la salida de la terminal es un sustituto de `bot.api`: las
// tres llamadas que usa la cola, sin mandar nada, y un ctx que solo acepta chats
// `web:`.
{
  const { crearCanalWeb, crearCtxWeb, esChatWeb, CHAT_WEB_TERMINAL } = await import('../web/canal.js');
  assert.strictEqual(esChatWeb(CHAT_WEB_TERMINAL), true);
  assert.strictEqual(esChatWeb(Number(USUARIO_OK)), false, 'un id de Telegram no es chat web');
  assert.throws(() => crearCtxWeb(crearCanalWeb(), Number(USUARIO_OK)), /chatId web inválido/);

  const canal = crearCanalWeb();
  const ctx = crearCtxWeb(canal);
  assert.strictEqual(ctx.chat.id, CHAT_WEB_TERMINAL, 'sin decir otro, el chat es el de la terminal');
  const uno = await ctx.reply('<b>hola</b>', { parse_mode: 'HTML' });
  const dos = await ctx.reply('otra', { reply_markup: { inline_keyboard: [] } });
  assert(Number.isInteger(uno.message_id) && dos.message_id > uno.message_id, 'reply devuelve un message_id usable por editMessageText');
  assert.strictEqual(uno.text, '<b>hola</b>');
  assert.strictEqual(await canal.editMessageText(CHAT_WEB_TERMINAL, uno.message_id, 'progreso'), true);
  assert.strictEqual(await canal.sendChatAction(CHAT_WEB_TERMINAL, 'typing'), true);
}
console.log('✔ Test 87 [FEAT-052]: la salida de la terminal imita a bot.api y su ctx es acotado');

// Test 88 [FEAT-052]: una charla o un cast despachados desde la terminal salen por
// su canal y NUNCA por la API de Telegram. Los de Telegram siguen como antes.
{
  const botMod = await import('../bot.js');
  const { crearCanalWeb, crearCtxWeb, CHAT_WEB_TERMINAL } = await import('../web/canal.js');
  const { llamadas } = botDePrueba();
  botMod.resetRuntimeState();
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 88: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  // Un canal que anota lo que recibe.
  const eventos = [];
  const real = crearCanalWeb();
  const canal = {
    ...real,
    async sendMessage(chatId, texto) {
      const m = await real.sendMessage(chatId, texto);
      eventos.push({ tipo: 'mensaje', chatId, seq: m.message_id, texto });
      return m;
    },
    async editMessageText(chatId, ref, texto) { eventos.push({ tipo: 'progreso', chatId, ref, texto }); return true; }
  };
  botMod.conectarCanalWeb(canal);
  botMod.usarEjecutoresDePrueba({
    charlar: async ({ clave }) => ({ ok: true, clave, respuesta: 'Hola desde la web.', aplicadas: [{ tipo: 'agregar' }], rechazadas: [] }),
    castear: async () => ({ ok: false, error: 'agente roto' })
  });
  const cast = { agent: 'lector', prompt: 'revisá', cwd: os.tmpdir(), workspaceName: 'tmp' };

  try {
    const ctxWeb = crearCtxWeb(canal);

    // 1. Charla de la terminal: aviso, progreso y respuesta por el canal.
    await botMod.dispatchCharla(ctxWeb, { clave: 'alya', voz: 'Alya', texto: 'hola' });
    await esperar(() => eventos.some((e) => e.tipo === 'mensaje' && e.texto.includes('Hola desde la web')), 'llega la respuesta');
    await esperar(() => !botMod.carrilOcupado('alma'), 'el carril alma se libera');
    const aviso = eventos.find((e) => e.tipo === 'mensaje');
    assert(eventos.some((e) => e.tipo === 'progreso' && e.ref === aviso.seq), 'el progreso edita el aviso inicial');
    assert(eventos.some((e) => e.tipo === 'mensaje' && e.texto.includes('recordó 1')), 'con el pie de memoria');
    const respuesta = eventos.find((e) => e.texto?.includes('Hola desde la web'));
    assert.strictEqual(state.getReaccionable(respuesta.seq, CHAT_WEB_TERMINAL), null, 'la terminal no registra reaccionables');

    // 2. Cast que falla: el error sale por notifyChat, también al canal.
    await botMod.dispatchCast(ctxWeb, cast);
    await esperar(() => eventos.some((e) => e.texto?.includes('agente roto')), 'llega el error del cast');
    await esperar(() => !botMod.carrilOcupado('cast'), 'el carril cast se libera');
    assert.strictEqual(llamadas.length, 0, 'nada de lo web tocó la API de Telegram');

    // 3. Canal desconectado: lo que no pasa por ctx se descarta, no se desvía a Telegram.
    botMod.conectarCanalWeb(null);
    await botMod.dispatchCast(ctxWeb, cast);
    await esperar(() => !botMod.carrilOcupado('cast') && queue.getQueueLength('cast') === 0, 'el cast termina');
    assert.strictEqual(llamadas.length, 0, 'sin canal web, tampoco se usa la API de Telegram');

    // 4. Un chat de Telegram sigue saliendo por su API aunque la web esté conectada.
    botMod.conectarCanalWeb(canal);
    const antes = eventos.length;
    const ctxTg = {
      chat: { id: Number(USUARIO_OK), type: 'private' },
      reply: async () => ({ message_id: 7001 })
    };
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'hola' });
    await esperar(() => !botMod.carrilOcupado('alma') && llamadas.some((l) => l.method === 'editMessageText'), 'la charla de Telegram termina');
    assert(llamadas.every((l) => String(l.payload.chat_id) === USUARIO_OK), 'las llamadas van al chat de Telegram');
    assert.strictEqual(eventos.length, antes, 'y el canal web no recibe nada');
  } finally {
    botMod.resetRuntimeState();
  }
}
console.log('✔ Test 88 [FEAT-052]: la cola enruta la salida por chat, sin fugas a Telegram');

// Test 89 [FEAT-052]: las piezas que Telegram y la API v2 comparten. Cancelar por
// carril, la vista de la cola (con la voz de una charla encolada, que /queue
// mostraba como `undefined`), agentes castables y workspace por id.
{
  const botMod = await import('../bot.js');
  botMod.resetRuntimeState();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-home-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'antigravity-agents.json'), JSON.stringify({
    agents: {
      lector: { skill: 's', read_only: true, description: 'Lee y opina' },
      escritor: { skill: 's', read_only: false }
    }
  }));
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 89: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  let cancelados = 0;
  botMod.usarEjecutoresDePrueba({
    charlar: async ({ opciones }) => new Promise((resolve) => {
      opciones.onSpawn(() => { cancelados++; resolve({ ok: false, cancelled: true }); return true; });
    })
  });
  const ctx = { chat: { id: 'web:terminal', type: 'private' }, reply: async () => ({ message_id: 1 }) };

  try {
    assert.deepStrictEqual(botMod.agentesCasteables(home), [{ nombre: 'lector', descripcion: 'Lee y opina' }], 'solo los read-only');
    assert.strictEqual(botMod.resolverWorkspaceDeCast('web:terminal', 'no-existe'), null, 'un id desconocido no resuelve');

    await botMod.dispatchCharla(ctx, { clave: 'alya', voz: 'Alya', texto: 'primero' });
    await esperar(() => botMod.carrilOcupado('alma'), 'la charla arranca');
    await botMod.dispatchCharla(ctx, { clave: 'alya', voz: 'Alya', texto: 'segundo' });

    const alma = botMod.estadoDeCarriles().find((c) => c.carril === 'alma');
    assert.strictEqual(alma.enCurso.voz, 'Alya');
    assert.strictEqual(alma.enCurso.extracto, 'primero');
    assert.strictEqual(alma.pendientes[0].voz, 'Alya', 'la charla encolada conserva su voz');
    assert(!('ctx' in alma.enCurso) && !('prompt' in alma.enCurso), 'sin handles vivos ni prompt completo');

    assert.deepStrictEqual(botMod.cancelarCarriles(['cast']), { abortados: [], descartadas: 0 }, 'otro carril no toca la charla');
    assert.deepStrictEqual(botMod.cancelarCarriles(['alma', 'inventado'], 'web:terminal'), { abortados: ['alma'], descartadas: 1 });
    assert.strictEqual(cancelados, 1);
    assert.strictEqual(state.getModoCharla('web:terminal'), null, 'cancelar la charla apaga el modo de quien canceló');
    await esperar(() => !botMod.carrilOcupado('alma'), 'el carril se libera');
  } finally {
    botMod.resetRuntimeState();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
console.log('✔ Test 89 [FEAT-052]: cancelar, cola, agentes y workspace compartidos');

// Test 92 [BE-192]: lo retirado contesta una línea, y no sale en /help.
{
  const { bot, llamadas } = botDePrueba();
  let n = 9200;
  for (const comando of ['/web', '/nodo']) {
    const antes = llamadas.length;
    await bot.handleUpdate(comandoDe(comando, n++));
    assert.strictEqual(textosEnviados(llamadas.slice(antes)), 'Se retiró en la versión 4.0.0.', comando);
  }
  const antes = llamadas.length;
  await bot.handleUpdate(comandoDe('/help', n++));
  const ayuda = textosEnviados(llamadas.slice(antes));
  assert(ayuda.includes('/charla') && !/\/web|\/nodo|consola web/i.test(ayuda), '/help no los ofrece');

  // También en el bot de un alma, que no es para trabajar.
  const deAlma = botDePrueba({ vinculo: { tipo: 'alma', ref: 'alya' } });
  await deAlma.bot.handleUpdate(comandoDe('/web', n++));
  assert.strictEqual(textosEnviados(deAlma.llamadas), 'Se retiró en la versión 4.0.0.', 'en el bot de un alma');
  await deAlma.bot.handleUpdate(comandoDe('/run x', n++));
  assert(textosEnviados(deAlma.llamadas).includes('usá el bot general'), 'los demás, al bot general');
}
console.log('✔ Test 92 [BE-192]: /web y /nodo dicen que se retiraron');

// Test 142 [BE-052, BE-192]: dos daemons en la misma PC (Windows + WSL mirrored)
// comparten el loopback. Cada uno tiene su puerto; ocupado, se prueban los
// siguientes; con BRIDGE_WEB_PORT, ese y nada más.
{
  const net = await import('node:net');
  const botMod = await import('../bot.js');
  const { puertoWebPorDefecto, PUERTO_WEB_POR_DEFECTO, PUERTO_WEB_WSL } = await import('../web/servidor.js');
  assert.deepStrictEqual([puertoWebPorDefecto({ wsl: false }), puertoWebPorDefecto({ wsl: true })], [PUERTO_WEB_POR_DEFECTO, PUERTO_WEB_WSL]);
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-api-puerto-'));
  registrarTemporal(raiz);
  const escuchar = (puerto) => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(puerto, '127.0.0.1', () => resolve(s));
  });
  const ocupado = await escuchar(0);
  const puerto = ocupado.address().port;
  const errores = [];
  const errorOriginal = console.error;
  console.error = (m) => errores.push(String(m));
  let api = null;
  try {
    const opciones = { logFile: path.join(raiz, 'no.log'), archivoV2: path.join(raiz, 'api-v2.json') };
    api = await botMod.arrancarApiV2({ env: {}, puertoPorDefecto: puerto, ...opciones });
    const tomado = Number(new URL(api.url).port);
    assert(tomado > puerto && tomado <= puerto + 9, `toma uno de los siguientes: ${tomado}`);
    assert(errores.some((m) => m.includes(`${puerto} ocupado; la API v2 quedó en ${tomado}`)), errores.join('\n'));
    await new Promise((r) => api.servidor.close(r)); api = null;

    assert.strictEqual(await botMod.arrancarApiV2({ env: { BRIDGE_WEB_PORT: String(puerto) }, ...opciones }), null, 'un puerto fijado no tiene respaldo');
    assert(errores.some((m) => m.includes(`No se pudo escuchar en 127.0.0.1:${puerto}`)), errores.join('\n'));
    assert(!fs.existsSync(opciones.archivoV2), 'sin API no queda credencial');
  } finally {
    console.error = errorOriginal;
    if (api) await new Promise((r) => api.servidor.close(r));
    await new Promise((r) => ocupado.close(r));
    botMod.resetRuntimeState();
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 142 [BE-052]: el puerto de la API, con respaldo si nadie lo fijó');

// Test 106 [BE-192]: `bridge:daemon:update` espera la API del daemon nuevo, no un
// archivo del viejo.
{
  const { actualizarDaemon, ESPERA_API_MS } = await import('../actualizar.js');
  const correr = async (estados, { stop = 0, start = 0 } = {}) => {
    const verbos = []; const lineas = []; let t = 0; let i = 0;
    const codigo = await actualizarDaemon({
      correrVerbo: async (v) => { verbos.push(v); return v === 'stop' ? stop : start; },
      leerApi: () => estados[Math.min(i++, estados.length - 1)],
      log: (l) => lineas.push(l), ahora: () => t, dormir: async (ms) => { t += ms; }
    });
    return { codigo, verbos: verbos.join(), texto: lineas.join('\n'), ms: t };
  };
  const viejo = { url: 'http://127.0.0.1:1', pid: 10, vivo: true };
  const nuevo = { url: 'http://127.0.0.1:2', pid: 11, vivo: true };
  const bien = await correr([viejo, { ...viejo, vivo: false }, null, nuevo]);
  assert.deepStrictEqual([bien.codigo, bien.verbos], [0, 'stop,start']);
  assert(bien.texto.includes('PID 11') && bien.texto.includes(nuevo.url), bien.texto);
  const quedo = await correr([viejo]);
  assert(quedo.codigo === 0 && quedo.ms >= ESPERA_API_MS && /no apareció/.test(quedo.texto), 'la credencial del viejo no cuenta');
  assert.deepStrictEqual([(await correr([null], { stop: 1 })).verbos, (await correr([null], { start: 1 })).codigo], ['stop', 1], 'un verbo que falla corta');
}
console.log('✔ Test 106 [BE-192]: actualizar espera la API del daemon nuevo');
