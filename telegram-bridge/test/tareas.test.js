import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, tg, registrarTemporal, apiDePrueba } from './harness.js';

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
// Test 93 [FEAT-053]: el registro de tareas. Persistencia inmediata, topes,
// redacción, filtro por sujeto, cierre con fecha, reinicio que no miente y un
// archivo ilegible que se aparta en vez de pisarse.
{
  const tareas = await import('../tareas.js');
  const ruta = tareas.rutaTareas();
  assert.strictEqual(path.dirname(ruta), path.dirname(TEST_STATE_FILE), 'vive junto al state.json (aislado en los tests)');
  try { fs.rmSync(ruta, { force: true }); } catch {}
  tareas.reiniciarParaTests();

  const avisos = [];
  const baja = tareas.suscribir((t) => avisos.push([t.id, t.estado]));
  const alma = { tipo: 'alma', clave: 'alya', voz: 'Alya' };
  const t1 = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: `hola ${FAKE_TOKEN}` });
  assert(t1.id.startsWith('t_') && t1.estado === 'en_cola' && t1.creada);
  assert(!t1.pedido.includes(FAKE_TOKEN), 'el pedido se guarda redactado');
  assert.strictEqual(JSON.parse(fs.readFileSync(ruta, 'utf8')).tareas.length, 1, 'se escribe en el acto, sin esperar');

  const trabajo = tareas.crear({ carril: 'principal', origen: 'telegram', sujeto: { tipo: 'trabajo', modo: 'plan' }, pedido: 'x'.repeat(500) });
  assert(trabajo.pedido.length < 120, 'del trabajo solo queda un extracto');

  tareas.actualizar(t1.id, { estado: 'en_curso' });
  assert(tareas.obtener(t1.id).iniciada, 'pasar a en_curso pone la fecha de inicio');
  tareas.actualizar(t1.id, { estado: 'ok', resultado: '**hola** de vuelta\n' + 'y'.repeat(tareas.TOPE_TEXTO + 10), memoria: { recordo: 1 }, id: 'pisado', carril: 'otro' });
  const cerrada = tareas.obtener(t1.id);
  assert(cerrada.terminada, 'cerrar pone la fecha de fin');
  assert(cerrada.resultado.endsWith('[recortado]') && cerrada.resultado.length < tareas.TOPE_TEXTO + 40, 'el resultado se recorta');
  assert(cerrada.resultadoHtml.startsWith('<b>hola</b>'), 'y se guarda su HTML acotado');
  assert.strictEqual(cerrada.carril, 'alma', 'los campos no actualizables se ignoran');
  assert.strictEqual(tareas.actualizar(t1.id, { estado: 'inventado' }).estado, 'ok', 'un estado desconocido se ignora');
  assert.strictEqual(tareas.actualizar('t_nadie', { estado: 'ok' }), null);

  assert.strictEqual(
    tareas.prepararMarkdown('## Título\n- uno\n  * dos\n```\n# código\n- igual\n```'),
    '**Título**\n• uno\n  • dos\n```\n# código\n- igual\n```',
    'títulos y listas se adaptan para la web, sin tocar el código');

  const r = tareas.resumen(cerrada);
  assert(!('resultado' in r) && !('resultadoHtml' in r) && r.tieneResultado === true, 'el resumen no lleva los textos');

  const agente = tareas.crear({ carril: 'cast', origen: 'telegram', sujeto: { tipo: 'agente', nombre: 'lector' }, pedido: 'revisá', proyecto: 'app' });
  assert.deepStrictEqual(tareas.listar({ sujeto: 'alma:alya' }).map((t) => t.id), [t1.id], 'filtro por sujeto');
  assert.deepStrictEqual(tareas.listar().map((t) => t.id), [t1.id, trabajo.id, agente.id], 'de la más vieja a la más nueva');

  // Reinicio: lo abierto pasa a interrumpida, lo cerrado no se toca.
  tareas.reiniciarParaTests();
  assert.strictEqual(tareas.recuperarAlArrancar(), 2, 'el trabajo y el cast quedaron abiertos');
  assert.strictEqual(tareas.obtener(agente.id).estado, 'interrumpida');
  assert(tareas.obtener(agente.id).error.includes('reinició'));
  assert.strictEqual(tareas.obtener(t1.id).estado, 'ok');
  assert.strictEqual(tareas.recuperarAlArrancar(), 0, 'la segunda vez no hay nada que hacer');
  assert(avisos.length >= 4, 'los cambios se avisan a los suscriptores');
  baja();

  // Tope: se van las más viejas cerradas, nunca una abierta.
  const CERRADOS = ['ok', 'error', 'cancelada', 'interrumpida'];
  const cerradasAntes = tareas.listar().filter((t) => CERRADOS.includes(t.estado)).length;
  const masVieja = tareas.listar().find((t) => CERRADOS.includes(t.estado));
  const abierta = tareas.crear({ carril: 'cast', origen: 'web', sujeto: { tipo: 'agente', nombre: 'lector' }, pedido: 'la abierta' });
  // Una tarjeta de Por hacer tiene su propio tope y no entra en este recorte:
  // ni se expulsa ni se archiva, por vieja que sea.
  const porHacer = tareas.crearTarjeta({ titulo: 'la de por hacer', pedido: 'no me toques', sujeto: alma });
  for (let i = 0; i < tareas.TOPE_TAREAS + 5; i++) {
    const t = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: `n${i}` });
    tareas.actualizar(t.id, { estado: 'ok' });
  }
  const todas = tareas.listar();
  assert.strictEqual(todas.filter((t) => CERRADOS.includes(t.estado)).length, tareas.TOPE_TAREAS, 'respeta el tope de cerradas');
  assert(todas.some((t) => t.id === abierta.id), 'la tarea abierta sobrevive al recorte');
  assert(todas.some((t) => t.id === porHacer.tarea.id), 'la tarjeta de Por hacer también');

  // BE-028: lo que el tope expulsa se archiva antes de desaparecer, entero.
  {
    const { createRequire } = await import('node:module');
    const historia = createRequire(import.meta.url)('../../mcp-server/lib/historia.js');
    const dirHistoria = path.dirname(ruta);
    const meses = historia.mesesArchivados(dirHistoria);
    assert(meses.length > 0, 'la expulsión dejó un archivo mensual');
    const archivadas = meses.flatMap((m) => historia.leerMes(dirHistoria, m));
    // La invariante que importa: ninguna cerrada desaparece sin archivarse.
    const creadasCerradas = cerradasAntes + tareas.TOPE_TAREAS + 5;
    assert.strictEqual(archivadas.length, creadasCerradas - tareas.TOPE_TAREAS, 'se archivó todo lo que el tope expulsó');
    assert(archivadas.every((t) => CERRADOS.includes(t.estado)), 'solo se archivan cerradas');
    assert(!archivadas.some((t) => t.id === abierta.id), 'una abierta nunca se archiva');
    assert(!archivadas.some((t) => t.id === porHacer.tarea.id), 'una de Por hacer nunca se archiva');
    assert.strictEqual(tareas.obtener(porHacer.tarea.id).estado, tareas.POR_HACER, 'y sigue viva en el registro');
    assert.strictEqual(archivadas[0].id, masVieja.id, 'la primera archivada es la cerrada más vieja');
    assert(archivadas.some((t) => t.pedido === 'n0'), 'el pedido viaja entero al archivo');
    assert(archivadas.every((t) => !tareas.obtener(t.id)), 'lo archivado ya no está en el registro vivo');
    fs.rmSync(path.join(dirHistoria, historia.DIR_HISTORIA), { recursive: true, force: true });
  }

  // Archivo ilegible: se aparta y se empieza de nuevo.
  fs.writeFileSync(ruta, '{roto');
  tareas.reiniciarParaTests();
  const errorOriginal = process.stderr.write.bind(process.stderr);
  process.stderr.write = () => true;
  try {
    assert.deepStrictEqual(tareas.listar(), [], 'un archivo ilegible se lee como vacío');
    tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: 'después del roto' });
  } finally {
    process.stderr.write = errorOriginal;
  }
  assert(fs.readdirSync(path.dirname(ruta)).some((f) => f.startsWith('tareas.json.corrupto-')), 'el ilegible quedó apartado');
  assert.strictEqual(JSON.parse(fs.readFileSync(ruta, 'utf8')).tareas.length, 1);
  tareas.reiniciarParaTests();
  fs.rmSync(ruta, { force: true });
}
console.log('✔ Test 93 [FEAT-053]: registro de tareas persistente');

// Test 94 [FEAT-053]: la cola anota cada tarea en el registro. Origen y sujeto,
// resultado y memoria de una charla, error, reacción, cast cancelado en curso y
// en cola, trabajo sin resultado, y una excepción del carril.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const { crearCanalWeb, crearCtxWeb } = await import('../web/canal.js');
  // BE-187 (S0 §1) — Las charlas de `alya` de abajo corrían contra la carpeta de almas por defecto: con el home real,
  // la del usuario. Una carpeta propia, vacía, que se borra al salir.
  const almasPrevio = process.env.LAGRANGE_ALMAS_DIR;
  const almasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tareas-almas-'));
  registrarTemporal(almasDir);
  process.env.LAGRANGE_ALMAS_DIR = almasDir;
  const { bot } = botDePrueba();
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  try { fs.rmSync(tareas.rutaTareas(), { force: true }); } catch {}
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 94: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const ultima = () => tareas.listar().at(-1);
  const diferido = () => { let resolver; const promesa = new Promise((r) => { resolver = r; }); return { promesa, resolver }; };

  let modo = 'ok';
  const diarios = [];
  const cast = diferido();
  botMod.usarEjecutoresDePrueba({
    charlar: async ({ clave, opciones }) => {
      diarios.push(opciones.diario);
      if (modo === 'lanza') throw new Error('explotó');
      if (modo === 'error') return { ok: false, clave, motivo: 'agy no contestó' };
      return { ok: true, clave, respuesta: '*listo*', aplicadas: [{ tipo: 'agregar' }, { tipo: 'olvidar' }, { tipo: 'archivar' }], rechazadas: [{ motivo: 'x' }] };
    },
    castear: async ({ opciones }) => {
      opciones.onSpawn(() => { cast.resolver({ ok: false, cancelled: true }); return true; });
      return cast.promesa;
    },
    runAgyTask: async () => ({ success: true, responseText: 'SALIDA LARGA DEL RUN', data: {}, durationSeconds: 1, conversationId: null })
  });
  const canal = crearCanalWeb();
  botMod.conectarCanalWeb(canal);
  const ctxWeb = crearCtxWeb(canal);
  const ctxTg = { chat: { id: Number(USUARIO_OK), type: 'private' }, reply: async () => ({ message_id: 1 }) };
  const libre = (c) => () => !botMod.carrilOcupado(c) && queue.getQueueLength(c) === 0;

  try {
    // Charla de la terminal ok.
    await botMod.dispatchCharla(ctxWeb, { clave: 'alya', voz: 'Alya', texto: 'hola desde la terminal' });
    await esperar(libre('alma'), 'charla de la terminal');
    let t = ultima();
    assert.deepStrictEqual([t.carril, t.origen, t.sujeto, t.estado], ['alma', 'terminal', { tipo: 'alma', clave: 'alya', voz: 'Alya' }, 'ok']);
    assert.strictEqual(t.pedido, 'hola desde la terminal');
    assert.strictEqual(t.resultado, '*listo*');
    assert.deepStrictEqual(t.memoria, { recordo: 1, corrigio: 0, olvido: 1, archivo: 1, rechazos: 1 });
    assert(t.iniciada && t.terminada);
    assert.strictEqual(diarios.at(-1).superficie, 'web', 'el diario recibe la superficie web');

    // Charla de Telegram con error.
    modo = 'error';
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'hola' });
    await esperar(libre('alma'), 'charla con error');
    t = ultima();
    assert.deepStrictEqual([t.origen, t.estado, t.error], ['telegram', 'error', 'agy no contestó']);
    assert.strictEqual(diarios.at(-1).superficie, 'telegram');

    // Reacción: se guarda qué hizo el usuario, no el prompt interno.
    modo = 'ok';
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'PROMPT INTERNO', diario: { tipo: 'reaccion', reaccion: '👍', messageId: 5 } });
    await esperar(libre('alma'), 'reacción');
    t = ultima();
    assert.deepStrictEqual([t.pedido, t.motivo], ['reaccionó con 👍', 'reaccion']);
    assert.strictEqual(diarios.at(-1).tipo, 'reaccion', 'la reacción conserva su tipo en el diario');

    // Excepción en el carril.
    modo = 'lanza';
    const errorOriginal = console.error;
    console.error = () => {};
    try {
      await botMod.dispatchCharla(ctxWeb, { clave: 'alya', voz: 'Alya', texto: 'rompé' });
      await esperar(libre('alma'), 'excepción');
    } finally {
      console.error = errorOriginal;
    }
    t = ultima();
    assert.strictEqual(t.estado, 'error');
    assert(t.error.includes('explotó'));

    // Cast en curso + otro en cola; cancelar marca los dos.
    const pedidoCast = { agent: 'lector', prompt: 'revisá', cwd: os.tmpdir(), workspaceName: 'tmp' };
    await botMod.dispatchCast(ctxWeb, pedidoCast);
    await esperar(() => botMod.carrilOcupado('cast'), 'el cast arranca');
    const enCurso = ultima();
    assert.deepStrictEqual([enCurso.estado, enCurso.sujeto, enCurso.proyecto], ['en_curso', { tipo: 'agente', nombre: 'lector' }, 'tmp']);
    await botMod.dispatchCast(ctxWeb, { ...pedidoCast, prompt: 'segundo' });
    const encolado = ultima();
    assert.strictEqual(encolado.estado, 'en_cola');
    assert.strictEqual(queue.getQueueSnapshot('cast')[0].tareaId, encolado.id, 'la vista de la cola expone el id');
    botMod.cancelarCarriles(['cast'], 'web:terminal');
    await esperar(libre('cast'), 'el cast cancelado libera el carril');
    assert.strictEqual(tareas.obtener(encolado.id).estado, 'cancelada', 'la encolada queda cancelada');
    assert.strictEqual(tareas.obtener(enCurso.id).estado, 'cancelada', 'la que corría también');

    // Trabajo: solo metadatos.
    await bot.handleUpdate(comandoDe(`/run ${'z'.repeat(300)}`, 9401));
    await esperar(libre('principal'), 'el run termina');
    t = ultima();
    assert.deepStrictEqual([t.carril, t.sujeto, t.estado, t.resultado], ['principal', { tipo: 'trabajo', modo: 'accept-edits' }, 'ok', null]);
    assert(t.pedido.length < 120, 'del run queda un extracto');
    assert(!JSON.stringify(t).includes('SALIDA LARGA'), 'la salida del run no se guarda');

    assert(tareas.listar().every((x) => !tareas.ESTADOS_ABIERTOS.includes(x.estado)), 'no queda nada abierto');
  } finally {
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    if (almasPrevio === undefined) delete process.env.LAGRANGE_ALMAS_DIR;
    else process.env.LAGRANGE_ALMAS_DIR = almasPrevio;
  }
}
console.log('✔ Test 94 [FEAT-053]: la cola anota cada tarea en el registro');

// Test 95 [FEAT-053, FEAT-201]: la API v2 sobre el núcleo real: los sujetos con su
// estado, los turnos de un sujeto y el panel de un agente.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  try { fs.rmSync(tareas.rutaTareas(), { force: true }); } catch {}

  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-iter2-'));
  const home = path.join(raiz, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'antigravity-agents.json'), JSON.stringify({
    agents: { lector: { skill: 's', read_only: true, description: 'Lee' }, escritor: { skill: 's', read_only: false } }
  }));
  fs.writeFileSync(path.join(home, '.claude', 'antigravity-agents-state.json'), JSON.stringify({
    agents: { lector: { conversation_id: 'hilo-lector', casts: 3, ultimo_cast: '2026-09-15T10:00:00.000Z', ultimo_cwd: path.join(raiz, 'mi-proyecto') } }
  }));
  const previo = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, LAGRANGE_ALMAS_DIR: process.env.LAGRANGE_ALMAS_DIR, AGY_MODEL: process.env.AGY_MODEL };
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  process.env.AGY_MODEL = 'gemini-prueba';
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });

  const pendientes = [];
  botMod.usarEjecutoresDePrueba({
    charlar: ({ clave }) => new Promise((resolve) => pendientes.push(() => resolve({ ok: true, clave, respuesta: `RESPUESTA ${FAKE_TOKEN}`, aplicadas: [], rechazadas: [] })))
  });
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 95: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  let api = null;

  try {
    api = await apiDePrueba(botMod, raiz);
    const get = (ruta) => api.pedir('GET', `/api/v2${ruta}`);
    const sujeto = async (id) => (await get('/sujetos')).json().sujetos.find((s) => s.id === id);

    // Sujetos con estado derivado: una charla en curso y otra en cola.
    const ctxTg = { chat: { id: Number(USUARIO_OK), type: 'private' }, reply: async () => ({ message_id: 1 }) };
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'primero' });
    await esperar(() => pendientes.length === 1, 'la primera charla arranca');
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'segundo' });
    const alya = await sujeto('alya');
    assert.strictEqual(alya.pensando, true, `alya está en curso: ${JSON.stringify(alya)}`);
    assert.deepStrictEqual((await get('/sujetos')).json().sujetos.filter((s) => s.tipo === 'agente').map((s) => s.id), ['lector'], 'solo agentes castables');

    pendientes.shift()();
    await esperar(() => pendientes.length === 1, 'la segunda arranca');
    pendientes.shift()();
    await esperar(() => !botMod.carrilOcupado('alma') && queue.getQueueLength('alma') === 0, 'las dos terminan');
    const despues = await sujeto('alya');
    assert(!despues.pensando && despues.ultimaActividad, `terminadas: queda la última actividad: ${JSON.stringify(despues)}`);

    // Los turnos de un sujeto, también los de Telegram.
    const hist = (await get('/sujetos/alya/turnos')).json();
    assert.deepStrictEqual(hist.turnos.map((t) => t.pedido), ['primero', 'segundo'], 'de la más vieja a la más nueva');
    assert(hist.turnos[0].resultado.startsWith('RESPUESTA') && !JSON.stringify(hist).includes(FAKE_TOKEN), 'con el resultado redactado');
    for (const malo of ['ALYA', 'a%20b', '..%2Fx', 'nadie']) {
      assert.strictEqual((await get(`/sujetos/${malo}/turnos`)).status, 404, `sujeto inválido: ${malo}`);
    }

    // El panel de un agente, sin rutas.
    const panel = (await get('/sujetos/lector/panel?secciones=contexto')).json();
    const contexto = panel.secciones.contexto;
    assert.deepStrictEqual([contexto.casts, contexto.conversationId, contexto.proyecto], [3, 'hilo-lector', 'mi-proyecto']);
    assert(!JSON.stringify(panel).includes(raiz), 'el contexto no expone rutas');
    assert.strictEqual((await get('/sujetos/escritor/panel')).status, 404, 'un agente con escritura no es castable');
    assert.strictEqual((await fetch(`${api.url}/api/v2/sujetos`)).status, 401, 'sin credencial, nada');
  } finally {
    if (api) await api.cerrar();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 95 [FEAT-053]: la API v2 sobre el núcleo real: sujetos, turnos y panel');

// Test 96 [FEAT-054]: actividad en vivo. En el registro vive en memoria (sin
// escribir a disco) hasta el cierre; la cola la alimenta desde el cast (que pide
// stream) y desde el trabajo.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const { bot } = botDePrueba();
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  const ruta = tareas.rutaTareas();
  try { fs.rmSync(ruta, { force: true }); } catch {}
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 96: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  try {
    // Módulo.
    const t = tareas.crear({ carril: 'cast', origen: 'web', sujeto: { tipo: 'agente', nombre: 'lector' }, pedido: 'p'.repeat(300), workspaceId: 'ab12' });
    assert.strictEqual(t.workspaceId, 'ab12');
    const enDisco = fs.readFileSync(ruta, 'utf8');
    const avisos = [];
    const baja = tareas.suscribir((x) => avisos.push(x.actividad.length));
    for (let i = 0; i < tareas.TOPE_ACTIVIDAD + 5; i++) tareas.agregarActividad(t.id, `leyó archivo ${i}`);
    tareas.agregarActividad(t.id, `token ${FAKE_TOKEN} ${'x'.repeat(300)}`);
    tareas.agregarActividad(t.id, '   ');
    baja();
    const act = tareas.obtener(t.id).actividad;
    assert.strictEqual(act.length, tareas.TOPE_ACTIVIDAD, 'tope de entradas');
    assert(!act.at(-1).texto.includes(FAKE_TOKEN) && act.at(-1).texto.length <= tareas.TOPE_TEXTO_ACTIVIDAD, 'redactada y recortada');
    assert(act[0].t && act[0].texto === 'leyó archivo 6', 'se van las más viejas');
    assert.strictEqual(avisos.length, tareas.TOPE_ACTIVIDAD + 6, 'cada entrada se avisa (el texto vacío no)');
    assert.strictEqual(fs.readFileSync(ruta, 'utf8'), enDisco, 'la actividad no escribe a disco');
    const res = tareas.resumen(tareas.obtener(t.id));
    assert(res.pedido.length <= tareas.TOPE_PEDIDO_RESUMEN + 1 && res.actividad.length === tareas.TOPE_ACTIVIDAD, 'el resumen recorta el pedido y lleva la actividad');
    tareas.actualizar(t.id, { estado: 'ok' });
    assert.strictEqual(JSON.parse(fs.readFileSync(ruta, 'utf8')).tareas[0].actividad.length, tareas.TOPE_ACTIVIDAD, 'al cerrar queda persistida');
    assert.strictEqual(tareas.agregarActividad(t.id, 'tarde'), null, 'una tarea cerrada no suma actividad');

    // Enganches: cast (con stream) y trabajo.
    const opcionesCast = [];
    botMod.usarEjecutoresDePrueba({
      castear: async ({ opciones }) => {
        opcionesCast.push(opciones);
        opciones.onActividad('read_file → bot.js');
        opciones.onActividad('grep_search → botRef.api');
        return { ok: true, respuesta: 'listo', memoria: { usada: false } };
      },
      runAgyTask: async ({ onActividad }) => {
        onActividad('run_command → npm test');
        return { success: true, responseText: 'ok', data: {}, durationSeconds: 1, conversationId: null };
      }
    });
    const ctxWeb = { chat: { id: 'web:local', type: 'private' }, reply: async () => ({ message_id: 1 }) };
    await botMod.dispatchCast(ctxWeb, { agent: 'lector', prompt: 'mirá', cwd: os.tmpdir(), workspaceName: 'tmp', workspaceId: 'cd34' });
    await esperar(() => !botMod.carrilOcupado('cast') && queue.getQueueLength('cast') === 0, 'el cast termina');
    const cast = tareas.listar({ sujeto: 'agente:lector' }).at(-1);
    assert.strictEqual(opcionesCast[0].stream, true, 'el bot pide stream al castear');
    assert.deepStrictEqual(cast.actividad.map((a) => a.texto), ['read_file → bot.js', 'grep_search → botRef.api']);
    assert.strictEqual(cast.workspaceId, 'cd34', 'el cast guarda el id del proyecto');
    assert(JSON.parse(fs.readFileSync(ruta, 'utf8')).tareas.find((x) => x.id === cast.id).actividad.length === 2, 'y su actividad queda en disco');

    await bot.handleUpdate(comandoDe('/run correr tests', 9601));
    await esperar(() => !botMod.carrilOcupado('principal') && queue.getQueueLength('principal') === 0, 'el run termina');
    const run = tareas.listar().filter((x) => x.carril === 'principal').at(-1);
    assert.deepStrictEqual(run.actividad.map((a) => a.texto), ['run_command → npm test'], 'el trabajo también deja actividad');
  } finally {
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
  }
}
console.log('✔ Test 96 [FEAT-054]: actividad en vivo en el registro');

// Test 97 [FEAT-054]: cancelar y reintentar UN turno por la API v2.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  try { fs.rmSync(tareas.rutaTareas(), { force: true }); } catch {}

  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-iter3-'));
  const home = path.join(raiz, 'home');
  const proyecto = path.join(raiz, 'proyecto');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(proyecto);
  fs.writeFileSync(path.join(home, '.claude', 'antigravity-agents.json'), JSON.stringify({
    agents: { lector: { skill: 's', read_only: true }, escritor: { skill: 's', read_only: false } }
  }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [proyecto]: { hasTrustDialogAccepted: true } } }));
  const previo = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, LAGRANGE_ALMAS_DIR: process.env.LAGRANGE_ALMAS_DIR,
    TELEGRAM_BRIDGE_DATA_DIR: process.env.TELEGRAM_BRIDGE_DATA_DIR };
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'bridge-data');
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });

  const enCurso = [];
  const casts = [];
  botMod.usarEjecutoresDePrueba({
    charlar: ({ clave, texto, opciones }) => new Promise((resolve) => {
      opciones.onSpawn(() => { resolve({ ok: false, cancelled: true }); return true; });
      enCurso.push({ texto, terminar: () => resolve({ ok: true, clave, respuesta: 'ok', aplicadas: [], rechazadas: [] }) });
    }),
    castear: async (op) => { casts.push(op); return { ok: true, respuesta: 'hecho', memoria: { usada: false } }; }
  });
  const esperar = async (cond, motivo) => {
    const limite = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > limite) throw new Error(`Test 97: no se cumplió a tiempo: ${motivo}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const libre = (c) => () => !botMod.carrilOcupado(c) && queue.getQueueLength(c) === 0;
  let api = null;

  try {
    api = await apiDePrueba(botMod, raiz);
    const get = (ruta) => api.pedir('GET', `/api/v2${ruta}`);
    const post = (ruta, cabeceras) => api.pedir('POST', `/api/v2${ruta}`, {}, cabeceras);
    const decir = (texto) => api.pedir('POST', '/api/v2/sujetos/alya/turnos', { idCliente: crypto.randomUUID(), texto });

    // Dos charlas: una corre, otra espera. Cancelar la que espera no toca la otra.
    assert.strictEqual((await decir('primera')).status, 202);
    await esperar(() => enCurso.length === 1, 'la primera corre');
    await decir('segunda '.repeat(40));
    const [primera, segunda] = tareas.listar({ sujeto: 'alma:alya' });
    assert.deepStrictEqual([primera.estado, segunda.estado, primera.origen], ['en_curso', 'en_cola', 'terminal']);

    assert.strictEqual((await post(`/turnos/${segunda.id}:cancelar`, { origin: 'http://evil.example' })).status, 403, 'mutación con origen ajeno');
    const quitada = await post(`/turnos/${segunda.id}:cancelar`);
    assert.deepStrictEqual([quitada.status, quitada.json().accion], [200, 'quitada'], quitada.texto);
    assert.strictEqual(tareas.obtener(segunda.id).estado, 'cancelada');
    assert.strictEqual(queue.getQueueLength('alma'), 0, 'la cola quedó vacía');
    assert.strictEqual(tareas.obtener(primera.id).estado, 'en_curso', 'la que corría sigue');

    // Cancelar la que corre.
    const abortada = await post(`/turnos/${primera.id}:cancelar`);
    assert.deepStrictEqual([abortada.status, abortada.json().accion], [200, 'abortada']);
    await esperar(libre('alma'), 'el carril se libera');
    assert.strictEqual(tareas.obtener(primera.id).estado, 'cancelada');

    // Errores.
    assert.strictEqual((await post(`/turnos/${primera.id}:cancelar`)).status, 409, 'ya terminada');
    assert.strictEqual((await post('/turnos/t_noexiste:cancelar')).status, 410, 'ya no está en el registro');
    assert.strictEqual((await post('/turnos/..%2Fx:cancelar')).status, 400, 'id inválido');
    const trabajo = tareas.crear({ carril: 'principal', origen: 'telegram', sujeto: { tipo: 'trabajo', modo: 'plan' }, pedido: 'x' });
    assert.strictEqual((await post(`/turnos/${trabajo.id}:cancelar`)).status, 400, 'el carril principal no se cancela desde la terminal');
    tareas.actualizar(trabajo.id, { estado: 'error', error: 'x' });

    // Reintentar una charla cancelada: se relanza con el mismo pedido.
    const reintento = await post(`/turnos/${primera.id}:reintentar`);
    assert.strictEqual(reintento.status, 202, reintento.texto);
    await esperar(() => enCurso.length === 2, 'el reintento corre');
    assert.strictEqual(enCurso[1].texto, 'primera', 'mismo pedido');
    assert.strictEqual((await post(`/turnos/${tareas.listar({ sujeto: 'alma:alya' }).at(-1).id}:reintentar`)).status, 409, 'lo abierto no se reintenta');
    enCurso[1].terminar();
    await esperar(libre('alma'), 'el reintento termina');
    const hecha = tareas.listar({ sujeto: 'alma:alya' }).at(-1);
    assert.strictEqual(hecha.estado, 'ok');
    assert.strictEqual((await post(`/turnos/${hecha.id}:reintentar`)).status, 409, 'lo que salió bien no se reintenta');

    // Reintentar un cast: con proyecto por id; sin él, o con un agente que ya no es de lectura, no.
    const wsId = (await get('/workspaces')).json().workspaces[0].id;
    const castFallido = tareas.crear({ carril: 'cast', origen: 'web', sujeto: { tipo: 'agente', nombre: 'lector' }, pedido: 'revisá', proyecto: 'proyecto', workspaceId: wsId });
    tareas.actualizar(castFallido.id, { estado: 'interrumpida' });
    assert.strictEqual((await post(`/turnos/${castFallido.id}:reintentar`)).status, 202);
    await esperar(() => casts.length === 1 && libre('cast')(), 'el cast reintentado corre');
    assert.strictEqual(casts[0].prompt, 'revisá');
    assert.strictEqual(path.resolve(casts[0].cwd).toLowerCase(), fs.realpathSync.native(proyecto).toLowerCase(), 'en el proyecto resuelto por id');
    assert.strictEqual(tareas.listar({ sujeto: 'agente:lector' }).at(-1).workspaceId, wsId, 'y el reintento conserva el id');

    const sinProyecto = tareas.crear({ carril: 'cast', origen: 'telegram', sujeto: { tipo: 'agente', nombre: 'lector' }, pedido: 'x' });
    tareas.actualizar(sinProyecto.id, { estado: 'error' });
    assert.strictEqual((await post(`/turnos/${sinProyecto.id}:reintentar`)).status, 400, 'sin proyecto no se adivina');
    const escritor = tareas.crear({ carril: 'cast', origen: 'telegram', sujeto: { tipo: 'agente', nombre: 'escritor' }, pedido: 'x', workspaceId: wsId });
    tareas.actualizar(escritor.id, { estado: 'error' });
    assert.strictEqual((await post(`/turnos/${escritor.id}:reintentar`)).status, 400, 'un agente con escritura no se relanza');
    const reaccion = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' }, pedido: 'reaccionó con 👍', motivo: 'reaccion' });
    tareas.actualizar(reaccion.id, { estado: 'error' });
    assert.strictEqual((await post(`/turnos/${reaccion.id}:reintentar`)).status, 400, 'una reacción no se reintenta');
    assert.strictEqual((await post(`/turnos/${trabajo.id}:reintentar`)).status, 400, 'el trabajo no se reintenta desde la terminal');
    assert.strictEqual(casts.length, 1, 'ninguno de esos lanzó nada');
  } finally {
    if (api) await api.cerrar();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 97 [FEAT-054]: cancelar y reintentar un turno por la API v2');

// Test 98 [FEAT-055]: respuesta parcial en vivo. El filtro nunca muestra el
// bloque de memoria (ni partido entre pedazos), el acumulador respeta su ritmo y
// su tope, y la charla los publica.
{
  const parcial = await import('../parcial.js');
  const { textoVisibleEnVivo, crearAcumuladorParcial, MARCADOR_ALMA, MARCADOR_CAST } = parcial;
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  // Filtro.
  assert.strictEqual(textoVisibleEnVivo('Hola.\n<alma>\nrecordar: x', MARCADOR_ALMA), 'Hola.\n');
  assert.strictEqual(textoVisibleEnVivo('a <alma> b <alma> c', MARCADOR_ALMA), 'a ', 'corta en el primero');
  for (const cola of ['<', '<a', '<al', '<alm', '<alma']) {
    assert.strictEqual(textoVisibleEnVivo(`Hola ${cola}`, MARCADOR_ALMA), 'Hola ', `retiene ${cola}`);
  }
  assert.strictEqual(textoVisibleEnVivo('uso <b', MARCADOR_ALMA), 'uso <b', 'un < que no es el marcador no se retiene');
  assert.strictEqual(textoVisibleEnVivo('Listo <memo', MARCADOR_CAST), 'Listo ', 'retiene el prefijo de <memoria>');
  assert.strictEqual(textoVisibleEnVivo('Listo <alma>', MARCADOR_CAST), 'Listo <alma>', 'cada tarea con su marcador');
  assert.strictEqual(textoVisibleEnVivo('sin marcador', MARCADOR_ALMA), 'sin marcador');

  // Acumulador, con reloj falso.
  let reloj = 0;
  const publicados = [];
  const acc = crearAcumuladorParcial({
    marcador: MARCADOR_ALMA,
    publicar: (t) => publicados.push(t),
    intervaloCortoMs: 40,
    intervaloLargoMs: 120,
    umbralLargo: 50,
    tope: 200,
    ahora: () => reloj
  });
  acc.agregar('Hola');
  assert.deepStrictEqual(publicados, ['Hola'], 'el primer pedazo sale enseguida');
  acc.agregar(', qué tal <al');
  acc.agregar('ma>\nrecordar: secreto');
  assert.strictEqual(publicados.length, 1, 'dentro del intervalo no publica');
  reloj = 40;
  await dormir(80);
  assert.deepStrictEqual(publicados, ['Hola', 'Hola, qué tal '], 'lo pendiente sale con el temporizador y sin el bloque');
  acc.agregar(' más texto');
  reloj = 80;
  await dormir(80);
  assert.strictEqual(publicados.length, 2, 'lo que queda detrás del marcador no cambia lo visible: no se republica');
  assert(!publicados.some((t) => t.includes('<al') || t.includes('secreto')), 'el bloque nunca se publica');
  acc.cerrar();

  const conToken = [];
  const acc2 = crearAcumuladorParcial({ marcador: MARCADOR_CAST, publicar: (t) => conToken.push(t), intervaloCortoMs: 0 });
  acc2.agregar(`clave ${FAKE_TOKEN}`);
  assert(conToken.length === 1 && !conToken[0].includes(FAKE_TOKEN), 'se redacta antes de publicar');
  acc2.cerrar();
  acc2.agregar(' tarde');
  assert.strictEqual(conToken.length, 1, 'cerrado no publica');

  const largos = [];
  let reloj3 = 0;
  const acc3 = crearAcumuladorParcial({ marcador: MARCADOR_ALMA, publicar: (t) => largos.push(t), intervaloCortoMs: 10, intervaloLargoMs: 1000, umbralLargo: 20, tope: 60, ahora: () => reloj3 });
  acc3.agregar('x'.repeat(25));
  reloj3 = 15;
  acc3.agregar('y');
  await dormir(40);
  assert.strictEqual(largos.length, 1, 'pasado el umbral el intervalo se alarga');
  acc3.agregar('z'.repeat(60));
  assert.strictEqual(acc3.excedido, true, 'pasado el tope se apaga');
  reloj3 = 5000;
  acc3.agregar('w');
  await dormir(20);
  assert.strictEqual(largos.length, 1, 'y ya no publica');
  acc3.cerrar();

  // Enganche: la charla pide stream y publica sus parciales sin el bloque.
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  const eventos = [];
  const bajaBot = botMod.alParcial((tareaId, texto) => eventos.push({ tipo: 'parcial', tareaId, texto }));
  const bajaTareas = tareas.suscribir((t) => eventos.push({ tipo: 'tarea', tarea: tareas.resumen(t) }));
  const opcionesCharla = [];
  try {
    botMod.usarEjecutoresDePrueba({
      charlar: async ({ opciones }) => {
        opcionesCharla.push(opciones);
        opciones.onTexto('Hola, ');
        await dormir(parcial.INTERVALO_CORTO_MS + 50);
        opciones.onTexto('todo bien.\n<al');
        await dormir(parcial.INTERVALO_CORTO_MS + 50);
        opciones.onTexto('ma>\nrecordar: el mate\n</alma>');
        opciones.onTexto(' pendiente que nunca sale');
        return { ok: true, clave: 'alya', respuesta: 'Hola, todo bien.', aplicadas: [], rechazadas: [] };
      }
    });
    const ctxTerminal = { chat: { id: 'web:terminal', type: 'private' }, reply: async () => ({ message_id: 1 }) };
    await botMod.dispatchCharla(ctxTerminal, { clave: 'alya', voz: 'Alya', texto: 'hola' });
    const limite = Date.now() + 4000;
    while (opcionesCharla.length === 0 || ((botMod.carrilOcupado('alma') || queue.getQueueLength('alma') > 0) && Date.now() < limite)) await dormir(5);
    await dormir(parcial.INTERVALO_CORTO_MS + 50);
    assert.strictEqual(opcionesCharla[0].stream, true, 'el bot pide stream a la charla');
    const parciales = eventos.filter((e) => e.tipo === 'parcial');
    const tarea = tareas.listar({ sujeto: 'alma:alya' }).at(-1);
    assert.deepStrictEqual(parciales.map((e) => e.texto), ['Hola, ', 'Hola, todo bien.\n'], `parciales: ${JSON.stringify(parciales.map((e) => e.texto))}`);
    assert(parciales.every((e) => e.tareaId === tarea.id), 'cada parcial lleva el id de su tarea');
    const ultimoParcial = eventos.lastIndexOf(parciales.at(-1));
    const cierre = eventos.findIndex((e) => e.tipo === 'tarea' && e.tarea.id === tarea.id && e.tarea.estado === 'ok');
    assert(cierre > ultimoParcial, 'ningún parcial llega después del cierre');
  } finally {
    bajaTareas();
    bajaBot();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
  }
}
console.log('✔ Test 98 [FEAT-055]: respuesta parcial en vivo');

// Test 99 [FEAT-055]: agregar un recuerdo desde la terminal. Pasa por el mismo
// `aplicar` que el bloque del alma: escaneo, duplicados y tope.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  const recuerdos = (await import('../../mcp-server/almas/recuerdos.js')).default;
  const rutas = (await import('../../mcp-server/almas/rutas.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-iter4-'));
  const previo = { LAGRANGE_ALMAS_DIR: process.env.LAGRANGE_ALMAS_DIR };
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  let api = null;
  try {
    // Módulo.
    const ok = botMod.agregarRecuerdo('alya', 'alma', '  le gusta el mate amargo  ');
    assert(ok.ok && /^m\d+$/.test(ok.id) && ok.texto === 'le gusta el mate amargo', `agrega con id: ${JSON.stringify(ok)}`);
    assert(recuerdos.entradas(recuerdos.leer(rutas.rutasDe('alya').memoria, 'm')).some((e) => e.id === ok.id), 'queda en memoria.md');
    const usuario = botMod.agregarRecuerdo('alya', 'usuario', 'trabaja de noche');
    assert(usuario.ok && usuario.id.startsWith('u'), 'sobre el usuario va con prefijo u');
    assert(recuerdos.entradas(recuerdos.leer(rutas.rutaUsuario(), 'u')).some((e) => e.id === usuario.id), 'y queda en usuario.md');
    assert.strictEqual(botMod.agregarRecuerdo('alya', 'otro', 'x').motivo, 'sobre');
    assert.strictEqual(botMod.agregarRecuerdo('alya', 'alma', '   ').motivo, 'texto');
    assert.strictEqual(botMod.agregarRecuerdo('alya', 'alma', 'x'.repeat(botMod.TOPE_RECUERDO + 1)).motivo, 'texto');
    assert.strictEqual(botMod.agregarRecuerdo('alya', 'alma', 'Le gusta el mate amargo').motivo, 'duplicado');
    const url = botMod.agregarRecuerdo('alya', 'alma', 'mirá https://ejemplo.com');
    assert(url.motivo === 'escaneo' && /URL/.test(url.mensaje), `el escaneo rechaza con motivo: ${JSON.stringify(url)}`);
    for (let i = 0; i < Math.ceil(recuerdos.TOPE_MEMORIA / 160) + 5; i++) botMod.agregarRecuerdo('alya', 'alma', `recuerdo largo número ${i} ${'y'.repeat(150)}`);
    assert.strictEqual(botMod.agregarRecuerdo('alya', 'alma', `uno más que no entra ${'z'.repeat(200)}`).motivo, 'lleno', 'tope lleno');

    // API.
    api = await apiDePrueba(botMod, raiz);
    const recordar = (clave, cuerpo, cabeceras) => api.pedir('POST', `/api/v2/sujetos/${clave}/memoria`, cuerpo, cabeceras);
    const creado = await recordar('alya', { texto: 'prefiere respuestas cortas', sobre: 'usuario' });
    assert.strictEqual(creado.status, 200, creado.texto);
    assert(creado.json().id.startsWith('u'), 'la API devuelve el id');
    assert.strictEqual((await recordar('alya', { texto: 'prefiere respuestas cortas', sobre: 'usuario' })).status, 409, 'duplicado → 409');
    assert.strictEqual((await recordar('alya', { texto: `otro más ${'w'.repeat(200)}`, sobre: 'alma' })).status, 409, 'lleno → 409');
    assert.strictEqual((await recordar('alya', { texto: '', sobre: 'usuario' })).status, 400, 'vacío → 400');
    assert.strictEqual((await recordar('alya', { texto: 'x', sobre: 'nadie' })).status, 400, 'sobre inválido → 400');
    assert.strictEqual((await recordar('nadie', { texto: 'x', sobre: 'alma' })).status, 404, 'alma inexistente → 404');
    assert.strictEqual((await recordar('alya', { texto: 'x', sobre: 'usuario' }, { origin: 'http://evil.example' })).status, 403, 'origen ajeno → 403');
  } finally {
    if (api) await api.cerrar();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 99 [FEAT-055]: agregar un recuerdo desde la terminal');

// Test 101 [FEAT-055]: escuchar la respuesta de una tarea. Solo charlas y casts
// terminados, una síntesis por vez, el archivo se borra y la API devuelve el
// audio con las cabeceras de siempre.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-voz-'));
  const WAV = Buffer.from('RIFF....WAVEfmt prueba');
  const pedidos = [];
  let pendiente = null;
  let respuesta = null;
  botMod.usarEjecutoresDePrueba({
    sintetizar: async (op) => {
      pedidos.push(op);
      if (pendiente) await pendiente;
      if (respuesta) return respuesta;
      const ruta = path.join(raiz, `voz-${pedidos.length}.wav`);
      fs.writeFileSync(ruta, WAV);
      return { ok: true, wavPath: ruta, perfil: 'Alya' };
    }
  });
  const cerrada = (datos, cambios) => {
    const t = tareas.crear({ origen: 'web', pedido: 'p', ...datos });
    tareas.actualizar(t.id, cambios);
    return t.id;
  };
  const alma = { carril: 'alma', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' } };
  const agente = { carril: 'cast', sujeto: { tipo: 'agente', nombre: 'lector' } };
  let api = null;
  try {
    const deAlma = cerrada(alma, { estado: 'ok', resultado: '**Hola**, todo bien.' });
    const r = await botMod.escucharTarea(deAlma);
    assert(r.ok && r.audio.equals(WAV), `devuelve el audio: ${JSON.stringify(r).slice(0, 200)}`);
    assert.strictEqual(pedidos[0].voz, 'Alya', 'con la voz del alma');
    assert.strictEqual(pedidos[0].texto, '**Hola**, todo bien.', 'el saneado lo hace sintetizar');
    assert(!fs.existsSync(path.join(raiz, 'voz-1.wav')), 'el archivo se borra');

    const deCast = cerrada(agente, { estado: 'ok', resultado: 'Revisé todo.' });
    assert((await botMod.escucharTarea(deCast)).ok && pedidos[1].voz === null, 'un cast usa la voz por defecto');

    assert.strictEqual((await botMod.escucharTarea('t_noexiste')).codigo, 404);
    assert.strictEqual((await botMod.escucharTarea(cerrada({ carril: 'principal', sujeto: { tipo: 'trabajo' } }, { estado: 'ok' }))).codigo, 400, 'el trabajo no se escucha');
    assert.strictEqual((await botMod.escucharTarea(cerrada(alma, { estado: 'error', error: 'x' }))).codigo, 400, 'una tarea fallida no se escucha');
    assert.strictEqual((await botMod.escucharTarea(tareas.crear({ origen: 'web', pedido: 'p', ...alma }).id)).codigo, 400, 'una abierta tampoco');
    assert.strictEqual(pedidos.length, 2, 'ninguno de esos sintetizó');

    // Una por vez: la segunda recibe 409 mientras la primera sigue.
    let soltar;
    pendiente = new Promise((res) => { soltar = res; });
    const primera = botMod.escucharTarea(deAlma);
    await new Promise((res) => setImmediate(res));
    assert.strictEqual((await botMod.escucharTarea(deCast)).codigo, 409, 'una síntesis por vez');
    soltar();
    pendiente = null;
    assert((await primera).ok, 'la primera termina bien');

    // Pasado el límite: 504, y el cerrojo sigue tomado hasta que termine de verdad.
    let soltarLenta;
    pendiente = new Promise((res) => { soltarLenta = res; });
    const lenta = await botMod.escucharTarea(deAlma, { limiteMs: 30 });
    assert.strictEqual(lenta.codigo, 504, 'vencida');
    assert.strictEqual((await botMod.escucharTarea(deAlma)).codigo, 409, 'el cerrojo espera a la síntesis real');
    const antes = fs.readdirSync(raiz).length;
    soltarLenta();
    pendiente = null;
    const limite = Date.now() + 2000;
    while ((await botMod.escucharTarea(deCast)).codigo === 409 && Date.now() < limite) await new Promise((res) => setTimeout(res, 10));
    assert.strictEqual(fs.readdirSync(raiz).length, antes, 'y el archivo de la vencida también se borra');

    respuesta = { ok: false, motivo: 'provider_unavailable', detalle: `sin Voicebox ${FAKE_TOKEN}` };
    const sinVoz = await botMod.escucharTarea(deAlma);
    assert(sinVoz.codigo === 503 && /voz disponible/.test(sinVoz.error) && !sinVoz.error.includes(FAKE_TOKEN), `sin voz: 503 redactado: ${sinVoz.error}`);
    respuesta = { ok: false, motivo: 'texto_vacio' };
    assert.strictEqual((await botMod.escucharTarea(deAlma)).codigo, 400, 'nada que leer');
    respuesta = { ok: false, motivo: 'sin_archivo' };
    assert.strictEqual((await botMod.escucharTarea(deAlma)).codigo, 502, 'la voz no entregó');
    respuesta = null;

    // API.
    api = await apiDePrueba(botMod, raiz);
    const escuchar = (id, cabeceras) => api.pedir('POST', `/api/v2/turnos/${id}:escuchar`, {}, cabeceras);
    const ok = await escuchar(deAlma);
    assert.strictEqual(ok.status, 200, ok.texto);
    assert.strictEqual(ok.headers.get('content-type'), 'audio/wav');
    assert(ok.headers.get('x-content-type-options') === 'nosniff' && ok.headers.get('cache-control') === 'no-store', 'con las cabeceras base');
    assert(ok.buffer.equals(WAV), 'el audio tal cual');
    assert.strictEqual((await escuchar('t_noexiste')).status, 404);
    assert.strictEqual((await escuchar('../x')).status, 404, 'un id raro no llega a la ruta');
    assert.strictEqual((await escuchar('T-MAL')).status, 400, 'id inválido');
    const pedidosAntes = pedidos.length;
    assert.strictEqual((await escuchar(deAlma, { origin: 'http://evil.example' })).status, 403, 'origen ajeno');
    assert.strictEqual(pedidos.length, pedidosAntes, 'y no sintetizó');
    assert.strictEqual((await api.pedir('GET', `/api/v2/turnos/${deAlma}:escuchar`)).status, 405, 'GET no');
  } finally {
    if (api) await api.cerrar();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 101 [FEAT-055]: escuchar la respuesta de una tarea');

// Test 102 [FEAT-056]: preparar la voz. Voz del alma o la de siempre, el
// cerrojo compartido con escuchar, el límite y la API.
{
  const botMod = await import('../bot.js');
  const tareas = await import('../tareas.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-web-prep-'));
  const previo = { LAGRANGE_ALMAS_DIR: process.env.LAGRANGE_ALMAS_DIR };
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  const pedidos = [];
  let pendiente = null;
  let respuesta = null;
  botMod.usarEjecutoresDePrueba({
    prepararVoz: async (op) => {
      pedidos.push(op);
      if (pendiente) await pendiente;
      return respuesta || { ok: true, perfil: op.voz || 'Diego', proveedor: 'omnivoice', precargado: true };
    },
    sintetizar: async () => {
      const ruta = path.join(raiz, `voz-${Date.now()}.wav`);
      fs.writeFileSync(ruta, 'RIFF');
      return { ok: true, wavPath: ruta };
    }
  });
  let api = null;
  try {
    const r = await botMod.prepararVoz({ voz: 'Alya' });
    assert(r.ok && r.perfil === 'Alya' && r.precargado === true, `prepara: ${JSON.stringify(r)}`);
    assert.deepStrictEqual(pedidos[0], { voz: 'Alya' });

    // Cerrojo compartido, en los dos sentidos.
    let soltar;
    pendiente = new Promise((res) => { soltar = res; });
    const enCurso = botMod.prepararVoz({});
    await new Promise((res) => setImmediate(res));
    assert.strictEqual((await botMod.prepararVoz({})).codigo, 409, 'dos preparaciones a la vez no');
    const tarea = tareas.crear({ origen: 'web', pedido: 'p', carril: 'alma', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' } });
    tareas.actualizar(tarea.id, { estado: 'ok', resultado: 'Hola.' });
    assert.strictEqual((await botMod.escucharTarea(tarea.id)).codigo, 409, 'ni escuchar mientras se prepara');
    soltar();
    pendiente = null;
    assert((await enCurso).ok);
    let soltarLectura;
    botMod.usarEjecutoresDePrueba({
      prepararVoz: async () => ({ ok: true }),
      sintetizar: async () => { await new Promise((res) => { soltarLectura = res; }); return { ok: false, motivo: 'generacion' }; }
    });
    const lectura = botMod.escucharTarea(tarea.id);
    await new Promise((res) => setImmediate(res));
    assert.strictEqual((await botMod.prepararVoz({})).codigo, 409, 'ni preparar mientras se escucha');
    soltarLectura();
    await lectura;

    // Límite: 504 y el cerrojo espera a que termine.
    let soltarLenta;
    botMod.usarEjecutoresDePrueba({ prepararVoz: async () => { await new Promise((res) => { soltarLenta = res; }); return { ok: true }; } });
    assert.strictEqual((await botMod.prepararVoz({}, { limiteMs: 30 })).codigo, 504, 'vencida');
    assert.strictEqual((await botMod.prepararVoz({})).codigo, 409, 'el cerrojo sigue tomado');
    soltarLenta();
    await new Promise((res) => setTimeout(res, 20));

    botMod.usarEjecutoresDePrueba({
      prepararVoz: async (op) => { pedidos.push(op); return respuesta || { ok: true, perfil: op.voz || 'Diego', proveedor: 'voicebox', precargado: false }; }
    });
    respuesta = { ok: false, motivo: 'vram_blocked', detalle: `sin VRAM ${FAKE_TOKEN}` };
    const sinVram = await botMod.prepararVoz({});
    assert(sinVram.codigo === 503 && /VRAM/.test(sinVram.error) && !sinVram.error.includes(FAKE_TOKEN), `sin VRAM: ${sinVram.error}`);
    respuesta = { ok: false, motivo: 'carga', detalle: 'HTTP 500' };
    assert.strictEqual((await botMod.prepararVoz({})).codigo, 502, 'la carga falló');
    respuesta = null;

    // API.
    api = await apiDePrueba(botMod, raiz);
    const preparar = (cuerpo, cabeceras) => api.pedir('POST', '/api/v2/voz/preparar', cuerpo, cabeceras);
    const antes = pedidos.length;
    const conAlma = await preparar({ clave: 'alya' });
    assert.strictEqual(conAlma.status, 200, conAlma.texto);
    assert.deepStrictEqual(conAlma.json(), { ok: true, perfil: 'Alya', proveedor: 'voicebox', precargado: false });
    assert.strictEqual(pedidos.at(-1).voz, 'Alya', 'la clave se traduce a la voz del alma');
    const sinClave = await preparar({});
    assert(sinClave.status === 200 && pedidos.at(-1).voz === null, 'sin clave, la voz de siempre');
    assert.strictEqual((await preparar({ clave: '../x' })).status, 400, 'clave inválida');
    assert.strictEqual((await preparar({ clave: 'nadie' })).status, 404, 'alma inexistente');
    assert.strictEqual((await preparar({}, { origin: 'http://evil.example' })).status, 403, 'origen ajeno');
    assert.strictEqual(pedidos.length, antes + 2, 'solo las dos válidas prepararon');
    assert.strictEqual((await api.pedir('GET', '/api/v2/voz/preparar')).status, 405, 'GET no');
  } finally {
    if (api) await api.cerrar();
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 102 [FEAT-056]: preparar la voz');

// Test 103 [FEAT-057]: el registro v2. Migración por campo (sin pisar), una
// versión futura en solo lectura, topes separados, tarjetas de Por hacer,
// notas, "volver a Por hacer", eventos y búsqueda.
{
  const tareas = await import('../tareas.js');
  const ruta = tareas.rutaTareas();
  const leerDisco = () => JSON.parse(fs.readFileSync(ruta, 'utf8'));
  const silenciar = (fn) => {
    const original = console.error;
    console.error = () => {};
    try { return fn(); } finally { console.error = original; }
  };
  const alma = { tipo: 'alma', clave: 'alya', voz: 'Alya' };
  const agente = { tipo: 'agente', nombre: 'lector' };
  tareas.reiniciarParaTests();

  try {
    // Migración: una v1 sin campos nuevos y otra que un daemon viejo reescribió
    // conservando los campos de la v2.
    fs.writeFileSync(ruta, JSON.stringify({
      version: 1,
      tareas: [
        { id: 't_viejo1', carril: 'alma', origen: 'telegram', sujeto: alma, pedido: 'hola', estado: 'ok', creada: '2026-09-01T10:00:00.000Z', iniciada: '2026-09-01T10:00:01.000Z', terminada: '2026-09-01T10:00:09.000Z' },
        { id: 't_viejo2', carril: 'cast', origen: 'web', sujeto: agente, pedido: 'x', estado: 'error', creada: '2026-09-02T10:00:00.000Z', terminada: '2026-09-02T10:01:00.000Z', titulo: 'Con título', creadaPor: 'usuario', madre: 't_otra', notas: [{ id: 'n_1', t: '2026-09-02T11:00:00.000Z', autor: 'usuario', texto: 'nota vieja' }], eventos: [{ t: '2026-09-02T10:00:00.000Z', tipo: 'creada' }], actualizada: '2026-09-02T11:00:00.000Z' }
      ]
    }));
    const [v1, rescatada] = tareas.listar();
    assert.deepStrictEqual([v1.titulo, v1.creadaPor, v1.madre, v1.notas, v1.actualizada], [null, 'cola', null, [], '2026-09-01T10:00:09.000Z'], 'campos nuevos con sus valores por defecto');
    assert.deepStrictEqual(v1.eventos.map((e) => e.tipo), ['creada', 'en_curso', 'ok'], 'eventos reconstruidos');
    assert.strictEqual(v1.propuesta, false, 'FEAT-058: propuesta se completa en false');
    assert.deepStrictEqual(
      [rescatada.titulo, rescatada.creadaPor, rescatada.madre, rescatada.notas.length, rescatada.eventos.length, rescatada.actualizada],
      ['Con título', 'usuario', 't_otra', 1, 1, '2026-09-02T11:00:00.000Z'],
      'lo que ya estaba no se pisa, aunque el archivo diga versión 1');
    tareas.agregarNota('t_viejo1', 'dispara una escritura');
    const disco = leerDisco();
    assert.strictEqual(disco.version, tareas.VERSION, 'se guarda como v2');
    assert.strictEqual(disco.tareas[1].notas[0].texto, 'nota vieja');

    // Versión futura: se lee, no se escribe.
    fs.writeFileSync(ruta, JSON.stringify({ version: 3, tareas: [{ id: 't_futuro', estado: 'por_hacer', pedido: 'del futuro', campoNuevo: 1 }] }));
    const crudo = fs.readFileSync(ruta, 'utf8');
    tareas.reiniciarParaTests();
    silenciar(() => {
      assert.strictEqual(tareas.listar()[0].pedido, 'del futuro', 'se lee');
      assert.strictEqual(tareas.crearTarjeta({ pedido: 'nueva' }).codigo, 503, 'no se crean tarjetas');
      assert.strictEqual(tareas.agregarNota('t_futuro', 'x').codigo, 503);
      assert.strictEqual(tareas.lanzarTarjeta('t_futuro', { carril: 'alma', sujeto: alma }), null);
      tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: 'de la cola' });
    });
    assert.strictEqual(fs.readFileSync(ruta, 'utf8'), crudo, 'el archivo no se tocó');

    // Topes: las cerradas por su lado, Por hacer por el suyo.
    fs.rmSync(ruta, { force: true });
    tareas.reiniciarParaTests();
    for (let i = 0; i < 5; i++) assert(tareas.crearTarjeta({ pedido: `tarjeta ${i}`, sujeto: alma }).ok);
    const abierta = tareas.crear({ carril: 'cast', origen: 'web', sujeto: agente, pedido: 'abierta' });
    for (let i = 0; i < 250; i++) {
      const t = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: `c${i}` });
      tareas.actualizar(t.id, { estado: 'ok' });
    }
    let todas = tareas.listar();
    assert.strictEqual(todas.filter((t) => t.estado === 'ok').length, tareas.TOPE_TAREAS, 'quedan 200 cerradas');
    assert.strictEqual(todas.filter((t) => t.estado === tareas.POR_HACER).length, 5, 'y las 5 de Por hacer');
    assert(todas.some((t) => t.id === abierta.id), 'y la abierta');
    assert.strictEqual(todas.find((t) => t.estado === 'ok').pedido, 'c50', 'se fueron las más viejas');
    for (let i = 5; i < tareas.TOPE_POR_HACER; i++) tareas.crearTarjeta({ pedido: `relleno ${i}` });
    assert.strictEqual(tareas.crearTarjeta({ pedido: 'la 101' }).codigo, 409, 'la 101 no entra');
    const fallida = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: 'falló' });
    tareas.actualizar(fallida.id, { estado: 'error', error: 'x' });
    assert.strictEqual(tareas.devolver(fallida.id).codigo, 409, 'devolver tampoco supera el tope');

    // Tarjetas.
    fs.rmSync(ruta, { force: true });
    tareas.reiniciarParaTests();
    const avisos = [];
    const baja = tareas.suscribir((t, info) => avisos.push([t.id, t.estado, Boolean(info?.borrada)]));
    for (const [datos, motivo] of [
      [{}, 'sin pedido'],
      [{ pedido: '   ' }, 'pedido vacío'],
      [{ pedido: 'x'.repeat(tareas.TOPE_TEXTO + 1) }, 'pedido largo'],
      [{ pedido: 'x', titulo: 't'.repeat(tareas.TOPE_TITULO + 1) }, 'título largo'],
      [{ pedido: 'x', titulo: 5 }, 'título que no es texto'],
      [{ pedido: 'x', sujeto: { tipo: 'trabajo' } }, 'el trabajo no se asigna'],
      [{ pedido: 'x', sujeto: { tipo: 'alma' } }, 'alma sin clave']
    ]) {
      assert.strictEqual(tareas.crearTarjeta(datos).codigo, 400, motivo);
    }
    const sinAsignar = tareas.crearTarjeta({ titulo: '  Idea  ', pedido: `pensá ${FAKE_TOKEN}` }).tarea;
    assert.deepStrictEqual(
      [sinAsignar.estado, sinAsignar.titulo, sinAsignar.sujeto, sinAsignar.carril, sinAsignar.origen, sinAsignar.creadaPor, sinAsignar.madre],
      ['por_hacer', 'Idea', null, null, 'web', 'usuario', null]);
    assert(!sinAsignar.pedido.includes(FAKE_TOKEN), 'redactada');
    const paraAlma = tareas.crearTarjeta({ pedido: 'charlá', sujeto: alma, proyecto: 'app', workspaceId: 'w1' }).tarea;
    assert.deepStrictEqual([paraAlma.proyecto, paraAlma.workspaceId], [null, null], 'una tarjeta de alma no guarda proyecto');
    const paraAgente = tareas.crearTarjeta({ pedido: 'revisá', sujeto: agente, proyecto: 'app', workspaceId: 'w1' }).tarea;
    assert.deepStrictEqual([paraAgente.proyecto, paraAgente.workspaceId], ['app', 'w1'], 'la de agente guarda el id del proyecto');
    assert.strictEqual(leerDisco().tareas.length, 3, 'se escribe en el acto');

    // Editar: solo lo permitido, con evento.
    const editada = tareas.editarTarjeta(sinAsignar.id, { titulo: '', pedido: 'pensá mejor', sujeto: agente, workspaceId: 'w2', proyecto: 'otro', estado: 'ok', carril: 'x' });
    assert(editada.ok);
    assert.deepStrictEqual(
      [editada.tarea.titulo, editada.tarea.pedido, editada.tarea.sujeto, editada.tarea.workspaceId, editada.tarea.estado, editada.tarea.carril],
      [null, 'pensá mejor', agente, 'w2', 'por_hacer', null]);
    assert.deepStrictEqual(editada.tarea.eventos.map((e) => e.tipo), ['creada', 'editada']);
    assert.strictEqual(tareas.editarTarjeta(sinAsignar.id, { pedido: '' }).codigo, 400);
    assert.strictEqual(tareas.editarTarjeta(sinAsignar.id, { sujeto: alma }).tarea.workspaceId, null, 'pasar a un alma suelta el proyecto');
    assert.strictEqual(tareas.editarTarjeta('t_nadie', {}).codigo, 404);
    assert.strictEqual(tareas.actualizar(paraAlma.id, { estado: 'ok' }), null, 'actualizar no mueve una tarjeta');
    assert.strictEqual(tareas.recuperarAlArrancar(), 0, 'un reinicio no toca Por hacer');
    assert.strictEqual(tareas.obtener(paraAlma.id).estado, 'por_hacer');

    // Lanzar: una sola vez, con el sujeto de la tarjeta, nunca al carril principal.
    assert.strictEqual(tareas.lanzarTarjeta(paraAlma.id, { carril: 'alma', sujeto: agente }), null, 'otro sujeto');
    assert.strictEqual(tareas.lanzarTarjeta(paraAlma.id, { carril: 'principal', sujeto: alma }), null, 'el carril principal no');
    assert.strictEqual(tareas.lanzarTarjeta(paraAlma.id, { carril: 'alma', sujeto: null }), null, 'sin sujeto');
    const lanzada = tareas.lanzarTarjeta(paraAlma.id, { carril: 'alma', sujeto: alma });
    assert.deepStrictEqual([lanzada.estado, lanzada.carril, lanzada.eventos.at(-1).tipo], ['en_cola', 'alma', 'lanzada']);
    assert.strictEqual(tareas.lanzarTarjeta(paraAlma.id, { carril: 'alma', sujeto: alma }), null, 'el segundo lanzamiento falla');
    assert.strictEqual(tareas.editarTarjeta(paraAlma.id, { pedido: 'tarde' }).codigo, 409, 'lanzada ya no se edita');
    assert.strictEqual(tareas.borrarTarjeta(paraAlma.id).codigo, 409, 'ni se borra');
    const sinSujeto = tareas.crearTarjeta({ pedido: 'nadie' }).tarea;
    assert.strictEqual(tareas.lanzarTarjeta(sinSujeto.id, { carril: 'alma', sujeto: alma }), null, 'una sin asignar no se lanza');

    // Borrar.
    assert.deepStrictEqual(tareas.borrarTarjeta(sinSujeto.id), { ok: true });
    assert.strictEqual(tareas.obtener(sinSujeto.id), null);
    assert.deepStrictEqual(avisos.at(-1), [sinSujeto.id, 'por_hacer', true], 'la baja se avisa');
    assert(!leerDisco().tareas.some((t) => t.id === sinSujeto.id), 'y sale del disco');
    assert.strictEqual(tareas.borrarTarjeta(sinSujeto.id).codigo, 404);
    baja();

    // Ciclo de eventos completo.
    tareas.actualizar(paraAlma.id, { estado: 'en_curso' });
    tareas.actualizar(paraAlma.id, { estado: 'en_curso' });
    tareas.actualizar(paraAlma.id, { estado: 'ok', resultado: 'listo' });
    assert.deepStrictEqual(tareas.obtener(paraAlma.id).eventos.map((e) => e.tipo), ['creada', 'lanzada', 'en_curso', 'ok'], 'un evento por cambio de estado');

    // Notas: en cualquier estado, redactadas, con tope.
    assert.strictEqual(tareas.agregarNota(paraAlma.id, '').codigo, 400);
    assert.strictEqual(tareas.agregarNota(paraAlma.id, 'n'.repeat(tareas.TOPE_NOTA + 1)).codigo, 400);
    assert.strictEqual(tareas.agregarNota(paraAlma.id, 7).codigo, 400);
    assert.strictEqual(tareas.agregarNota('t_nadie', 'x').codigo, 404);
    const conNota = tareas.agregarNota(paraAlma.id, ` revisar el token ${FAKE_TOKEN} `);
    assert(conNota.ok && conNota.nota.id.startsWith('n_') && conNota.nota.autor === 'usuario');
    assert(!conNota.nota.texto.includes(FAKE_TOKEN), 'nota redactada');
    for (let i = 0; i < tareas.TOPE_NOTAS + 5; i++) tareas.agregarNota(paraAlma.id, `nota ${i}`);
    const anotada = tareas.obtener(paraAlma.id);
    assert.strictEqual(anotada.notas.length, tareas.TOPE_NOTAS, 'tope de notas');
    assert.strictEqual(anotada.notas[0].texto, 'nota 5', 'se van las más viejas');
    assert.strictEqual(anotada.eventos.length, tareas.TOPE_EVENTOS, 'tope de eventos');
    assert.strictEqual(anotada.eventos.at(-1).tipo, 'nota');
    tareas.agregarNota(paraAgente.id, 'una nota en Por hacer');

    // Resumen: los campos nuevos, sin notas ni historial.
    const r = tareas.resumen(anotada);
    assert(!('notas' in r) && !('eventos' in r) && !('resultado' in r), 'sin textos largos');
    assert.deepStrictEqual([r.cantidadNotas, r.ultimoEvento.tipo, r.titulo, r.creadaPor, r.madre], [tareas.TOPE_NOTAS, 'nota', null, 'usuario', null]);

    // Volver a Por hacer.
    const cast = tareas.crear({ carril: 'cast', origen: 'telegram', sujeto: agente, pedido: 'revisá el módulo', proyecto: 'app', workspaceId: 'w9' });
    tareas.actualizar(cast.id, { estado: 'error', error: 'falló' });
    const antes = JSON.parse(JSON.stringify(tareas.obtener(cast.id)));
    const devuelta = tareas.devolver(cast.id);
    assert(devuelta.ok);
    const hija = devuelta.tarea;
    assert.deepStrictEqual(
      [hija.estado, hija.pedido, hija.sujeto, hija.workspaceId, hija.proyecto, hija.madre, hija.creadaPor, hija.origen],
      ['por_hacer', 'revisá el módulo', agente, 'w9', 'app', cast.id, 'usuario', 'web']);
    assert.deepStrictEqual(hija.eventos.map((e) => [e.tipo, e.detalle || null]), [['creada', null], ['devuelta', cast.id]]);
    const despues = tareas.obtener(cast.id);
    assert.deepStrictEqual(despues.eventos.at(-1).detalle, hija.id, 'la original anota a dónde volvió');
    assert.deepStrictEqual({ ...despues, eventos: null }, { ...antes, eventos: null }, 'y no cambia nada más');
    const deAlma = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: 'hola' });
    tareas.actualizar(deAlma.id, { estado: 'cancelada' });
    assert.deepStrictEqual(tareas.devolver(deAlma.id).tarea.sujeto, alma, 'un alma conserva clave y voz');
    const bien = tareas.crear({ carril: 'alma', origen: 'web', sujeto: alma, pedido: 'ok' });
    tareas.actualizar(bien.id, { estado: 'ok' });
    assert.strictEqual(tareas.devolver(bien.id).codigo, 409, 'lo que salió bien no vuelve');
    assert.strictEqual(tareas.devolver(hija.id).codigo, 409, 'una tarjeta de Por hacer tampoco');
    const trabajo = tareas.crear({ carril: 'principal', origen: 'telegram', sujeto: { tipo: 'trabajo', modo: 'plan' }, pedido: 'x' });
    tareas.actualizar(trabajo.id, { estado: 'error' });
    assert.strictEqual(tareas.devolver(trabajo.id).codigo, 400, 'el trabajo no');
    const reaccion = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: alma, pedido: 'reaccionó con 👍', motivo: 'reaccion' });
    tareas.actualizar(reaccion.id, { estado: 'error' });
    assert.strictEqual(tareas.devolver(reaccion.id).codigo, 400, 'una reacción no');
    assert.strictEqual(tareas.devolver('t_nadie').codigo, 404);

    // Búsqueda: título, pedido completo y notas, sin tildes ni mayúsculas.
    const larga = tareas.crearTarjeta({ titulo: 'Migración', pedido: `${'x'.repeat(400)} AGUJA escondida` }).tarea;
    const ids = (q) => tareas.buscar(q).map((t) => t.id);
    assert.deepStrictEqual(ids('aguja'), [larga.id], 'encuentra en el pedido completo');
    assert.deepStrictEqual(ids('MIGRACION'), [larga.id], 'sin tildes ni mayúsculas');
    assert.deepStrictEqual(ids('en por hacér'), [paraAgente.id], 'encuentra por nota');
    assert.strictEqual(ids('   ').length, tareas.listar().length, 'sin consulta, todas');
    assert.deepStrictEqual(ids('no aparece en ningún lado'), []);
  } finally {
    tareas.reiniciarParaTests();
    fs.rmSync(ruta, { force: true });
  }
}
console.log('✔ Test 103 [FEAT-057]: registro v2, tarjetas, notas y eventos');


