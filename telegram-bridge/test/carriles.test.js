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
// ==============================================================================
// FEAT-026, FEAT-045: un carril de charlas al lado del principal. (Los casts y su
// carril se retiraron en 4.0.0, BE-192.)
// ==============================================================================

// Test 59 [FEAT-026]: una cola por carril. Con [run, charla] esperando, la charla
// sale por su carril aunque el run esté primero: con una sola cola y un
// shift(), quedaba bloqueada detrás (head-of-line).
{
  queue.clearQueue();
  const run = { prompt: 'run', mode: 'accept-edits' };
  const charla = { prompt: 'charla', mode: 'alma', kind: 'alma', clave: 'alya', voz: 'Alya' };
  assert.strictEqual(queue.enqueueTask(run), 1, 'posición dentro del carril principal');
  assert.strictEqual(queue.enqueueTask(charla), 1, 'posición dentro del carril de charlas');
  assert.strictEqual(run.carril, 'principal');
  assert.strictEqual(charla.carril, 'alma');
  assert.strictEqual(queue.getQueueLength(), 2, 'sin carril: el total');
  assert.strictEqual(queue.getQueueLength('alma'), 1);

  const todo = queue.getQueueSnapshot();
  assert.deepStrictEqual(todo.map((t) => t.carril), ['principal', 'alma'], 'snapshot: primero el principal');
  assert.strictEqual(todo[1].voz, 'Alya', 'el snapshot trae la voz de la charla');
  assert.strictEqual(todo[1].kind, 'alma');
  assert.strictEqual(queue.getQueueSnapshot('alma').length, 1, 'snapshot de un solo carril');

  assert.strictEqual(queue.dequeueTask('alma'), charla, 'la charla sale aunque el run esté antes');
  assert.strictEqual(queue.getQueueLength('principal'), 1, 'y el run sigue en su cola');
  queue.enqueueTask({ ...charla });
  assert.strictEqual(queue.clearQueue('alma'), 1, 'vaciar un carril');
  assert.strictEqual(queue.getQueueLength(), 1, 'deja el otro intacto');
  assert.strictEqual(queue.clearQueue(), 1);
  assert.throws(() => queue.dequeueTask('otro'), /Carril desconocido/);
  assert.throws(() => queue.dequeueTask('cast'), /Carril desconocido/, 'el de casts ya no existe');
}
console.log('✔ Test 59 [FEAT-026]: una cola por carril, sin head-of-line blocking');

// Test 60 [FEAT-026]: una charla arranca mientras un /run sigue en curso, la
// segunda espera a la primera, y /cancel alma corta solo su carril. Con
// ejecutores falsos: la rama de ejecución real lanza agy.
{
  const botMod = await import('../bot.js');
  const { bot, llamadas } = botDePrueba();
  botMod.resetRuntimeState();
  // Espera determinista: sondea la condición en vez de dormir un tiempo fijo,
  // que bajo carga daría falsos rojos. Si no se cumple en 2 s, falla con motivo.
  const esperarQue = async (condicion, motivo) => {
    const limite = Date.now() + 2000;
    while (!condicion()) {
      if (Date.now() > limite) throw new Error(`Test 60: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const diferido = () => { let resolver; const promesa = new Promise((r) => { resolver = r; }); return { promesa, resolver }; };

  const run = diferido();
  let runIniciado = 0;
  let cancelRun = 0;
  let llamadasCharlar = 0;
  let cancelCharla = 0;
  const opcionesDeCharla = [];
  botMod.usarEjecutoresDePrueba({
    runAgyTask: async ({ onSpawn }) => {
      runIniciado++;
      onSpawn(() => { cancelRun++; run.resolver({ success: false, cancelled: true }); return true; });
      return run.promesa;
    },
    charlar: async ({ opciones }) => {
      llamadasCharlar++;
      opcionesDeCharla.push(opciones);
      const d = diferido();
      opciones.onSpawn(() => { cancelCharla++; d.resolver({ ok: false, cancelled: true }); return true; });
      return d.promesa;
    }
  });
  assert.strictEqual(botMod.ejecutoresSonLosReales(), false, 'los ejecutores falsos están puestos');

  const avisos = [];
  const ctx = {
    chat: { id: Number(USUARIO_OK) },
    reply: async (t) => { avisos.push(t); return { message_id: 900 + avisos.length }; }
  };
  const charla = { clave: 'alya', voz: 'Alya', texto: 'hola' };

  try {
    await bot.handleUpdate(comandoDe('/run correr la suite completa', 800));
    await esperarQue(() => runIniciado === 1, 'el run arranca');

    await botMod.dispatchCharla(ctx, charla);
    await esperarQue(() => llamadasCharlar === 1, 'la charla arranca');
    assert(cancelRun === 0 && botMod.carrilOcupado('principal'), 'la charla arrancó CON el run todavía en curso');
    assert(avisos[0].includes('Pensando'), 'y su aviso no dice que está esperando');

    // Sin espera a propósito: dispatchCharla ya la dejó en su cola y el
    // carril está ocupado, así que no hay nada asíncrono que pudiera arrancarla.
    await botMod.dispatchCharla(ctx, { ...charla, texto: 'segundo mensaje' });
    assert.strictEqual(llamadasCharlar, 1, 'la segunda no arranca: una a la vez por carril');
    assert(avisos[1].includes('Hay otra charla en curso') && avisos[1].includes('#2'), 'y su aviso lo dice');
    assert.strictEqual(queue.getQueueLength('alma'), 1, 'queda en la cola de charlas');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/queue', 801));
    const vista = textosEnviados(llamadas);
    assert(vista.includes('Principal') && vista.includes('Alya'), '/queue muestra los dos carriles');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/cancel alma', 802));
    assert(cancelCharla === 1 && cancelRun === 0, '/cancel alma corta la charla y no el run');
    assert.strictEqual(queue.getQueueLength('alma'), 0, 'y vacía la cola de charlas');
    assert(textosEnviados(llamadas).includes('abortad'), 'el mensaje dice qué se cortó');
    await esperarQue(() => !botMod.carrilOcupado('alma'), 'el carril de charlas queda libre');
    assert(botMod.carrilOcupado('principal'), 'y el run sigue en curso');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/cancel foo', 803));
    assert(textosEnviados(llamadas).includes('No se canceló nada') && cancelRun === 0, 'un argumento desconocido no cancela nada');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/cancel CAST', 804));
    assert.strictEqual(textosEnviados(llamadas), 'Se retiró en la versión 4.0.0.', 'el de los casts, retirado, y el argumento se normaliza');
    assert.strictEqual(cancelRun, 0, 'sin cortar nada');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/cancel', 805));
    assert.strictEqual(cancelRun, 1, '/cancel corta el run');
    assert(textosEnviados(llamadas).includes('tarea en curso abortada'));
    await esperarQue(() => !botMod.carrilOcupado('principal'), 'el carril principal queda libre');

    llamadas.length = 0;
    await bot.handleUpdate(comandoDe('/queue', 806));
    assert(textosEnviados(llamadas).includes('No hay nada en curso'), 'los dos carriles quedaron libres');
  } finally {
    botMod.resetRuntimeState();
  }
  assert.strictEqual(botMod.ejecutoresSonLosReales(), true, 'resetRuntimeState vuelve a los ejecutores reales');
}
console.log('✔ Test 60 [FEAT-026]: la charla corre al lado del run, una a la vez, y /cancel alma corta solo su carril');

// Test 61 [FEAT-026]: /status informa cada carril por separado.
{
  const { bot, llamadas } = botDePrueba();
  resetRuntimeState();
  await bot.handleUpdate(comandoDe('/status', 810));
  const estado = textosEnviados(llamadas);
  assert(estado.includes('Cola principal') && estado.includes('Cola de charla') && !estado.includes('casts'), '/status muestra los dos carriles');
  resetRuntimeState();
}
console.log('✔ Test 61 [FEAT-026]: /status muestra los dos carriles');
