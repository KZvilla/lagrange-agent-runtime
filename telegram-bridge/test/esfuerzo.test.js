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
// Test 70 [BE-015]: compatibilidad de --effort y modelos en executor
{
  const executor = await import('../executor.js');
  const { spawn: spawnReal } = await import('node:child_process');

  assert.strictEqual(executor.modeloAdmiteEsfuerzo(null), false, 'sin modelo no se arriesga effort');
  assert.strictEqual(executor.modeloAdmiteEsfuerzo('claude-opus-4-6-thinking'), false, 'rechaza Claude Opus');
  assert.strictEqual(executor.modeloAdmiteEsfuerzo('claude-sonnet-4-6'), false, 'rechaza Claude Sonnet');
  assert.strictEqual(executor.modeloAdmiteEsfuerzo('gpt-oss-120b-medium'), false, 'rechaza GPT-OSS');
  assert.strictEqual(executor.modeloAdmiteEsfuerzo('gemini-3.8-flash-high'), false, 'rechaza sufijado');
  assert.strictEqual(executor.modeloAdmiteEsfuerzo('gemini-3.8-flash'), true, 'acepta base');

  let capturados = [];
  const fakeSpawn = (bin, args) => {
    capturados = args;
    return spawnReal(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({event:"result",result:{status:"SUCCESS",response:"ok"}})+"\\n")']);
  };

  const envPrevio = { ...process.env };
  delete process.env.AGY_EFFORT;
  delete process.env.AGY_MODEL;
  try {
    await executor.runAgyTask({ prompt: 'test', spawnFn: fakeSpawn });
    assert(!capturados.includes('--effort'), 'sin AGY_EFFORT no se añade --effort');
    assert(!capturados.includes('--model'), 'sin AGY_MODEL no se añade --model');

    assert.deepStrictEqual(executor.modeloPorDefecto(), { model: null, effortPorDefecto: null }, 'sin .env no hay modelo ni esfuerzo por defecto');

    // El incidente: AGY_EFFORT en el entorno del daemon y ningún modelo.
    process.env.AGY_EFFORT = 'high';
    assert.deepStrictEqual(executor.modeloPorDefecto(), { model: null, effortPorDefecto: 'high' }, 'modeloPorDefecto lee el entorno en cada llamada');
    await executor.runAgyTask({ prompt: 'test', spawnFn: fakeSpawn });
    assert(!capturados.includes('--effort'), 'AGY_EFFORT sin modelo no añade --effort');

    await executor.runAgyTask({ prompt: 'test', model: 'claude-opus-4-6-thinking', spawnFn: fakeSpawn });
    assert(!capturados.includes('--effort'), 'AGY_EFFORT con modelo Claude se omite');
    assert(capturados.includes('--model'), 'pero sí se pasa --model');

    await executor.runAgyTask({ prompt: 'test', model: 'gemini-3.8-flash', spawnFn: fakeSpawn });
    assert(capturados.includes('--effort'), 'AGY_EFFORT con modelo Gemini se pasa --effort');
    assert(capturados.includes('--model'), 'y también --model');

    // Paridad con el MCP: un pedido explícito incompatible se corta antes del spawn.
    capturados = null;
    const rVal = await executor.runAgyTask({ prompt: 'test', model: 'claude-opus-4-6-thinking', effort: 'high', spawnFn: fakeSpawn });
    assert.strictEqual(capturados, null, 'pedido explícito incompatible no llega a lanzar agy');
    assert(!rVal.success && /no admite effort/.test(rVal.error), 'y explica el motivo');

    const rArgs = await executor.runAgyArgs(['--model', 'gemini-3.8-flash-high', '--effort', 'low', '-p', 'x'], { spawnFn: fakeSpawn });
    assert.strictEqual(capturados, null, 'runAgyArgs (las almas) tampoco lanza agy');
    assert(!rArgs.success && /ya fija el esfuerzo/.test(rArgs.error), 'y explica la colisión');
  } finally {
    for (const [k, v] of Object.entries(envPrevio)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
console.log('✔ Test 70 [BE-015]: compatibilidad de --effort y modelos en executor');

