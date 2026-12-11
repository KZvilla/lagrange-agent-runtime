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
// Test 108 [BE-192]: un turno de un alma no lleva el tablero, lo que escriba de él no
// se aplica ni se cuenta, y en vivo no se asoma.
{
  const botMod = await import('../bot.js');
  const queue = await import('../queue.js');
  const tareas = await import('../tareas.js');
  const { textoVisibleEnVivo, crearAcumuladorParcial, MARCADORES_ALMA } = await import('../parcial.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  try { fs.rmSync(tareas.rutaTareas(), { force: true }); } catch {}
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-almas-sin-tablero-'));
  const previo = process.env.LAGRANGE_ALMAS_DIR;
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  try {
    const pedidos = [];
    botMod.usarEjecutoresDePrueba({
      charlar: async ({ clave, opciones }) => {
        pedidos.push(opciones);
        // Un módulo viejo que todavía devolviera operaciones: el bot no las mira.
        return { ok: true, clave, respuesta: 'Listo.', aplicadas: [{ tipo: 'agregar' }], rechazadas: [], tablero: { operaciones: [{ tipo: 'propuesta', titulo: 'x', pedido: 'x' }], sobrantes: 0 } };
      }
    });
    const enviados = [];
    const ctxTg = { chat: { id: Number(USUARIO_OK), type: 'private' }, reply: async (texto) => { enviados.push(texto); return { message_id: enviados.length }; } };
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'armemos el plan' });
    const limite = Date.now() + 3000;
    while (botMod.carrilOcupado('alma') || queue.getQueueLength('alma')) {
      if (Date.now() > limite) throw new Error('Test 108: el turno no terminó');
      await new Promise((r) => setTimeout(r, 5));
    }
    assert(!('tablero' in pedidos[0]), 'el turno no lleva el resumen');
    const turno = tareas.listar({ sujeto: 'alma:alya' }).filter((t) => t.carril === 'alma').at(-1);
    assert(turno.memoria.recordo === 1 && !('tablero' in turno.memoria), JSON.stringify(turno.memoria));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(tareas.rutaTareas(), 'utf8')).tareas.map((t) => t.estado), ['ok'], 'ninguna tarjeta: solo el turno');
    const rutaDiario = path.join(process.env.LAGRANGE_ALMAS_DIR, 'alya', 'diario.jsonl');
    assert(!fs.existsSync(rutaDiario) || !/"tablero:/.test(fs.readFileSync(rutaDiario, 'utf8')), 'ni se anota en el diario');
    const pie = enviados.join('\n');
    assert(/🧠 recordó 1/.test(pie) && !/tablero|📋/.test(pie), pie);
    assert(!/tablero/.test(botMod.pieDeMemoria({ aplicadas: [], bloqueado: ['memoria'], rechazadas: [] })), 'el aviso del hilo con contenido de afuera tampoco lo nombra');

    // En vivo: ningún bloque se asoma.
    const vis = (t) => textoVisibleEnVivo(t, MARCADORES_ALMA);
    assert.strictEqual(vis('Hola.\n<tablero><propuesta>'), 'Hola.\n');
    assert.strictEqual(vis('Hola.\n<Tablero>\n<p'), 'Hola.\n', 'también con mayúscula');
    assert.strictEqual(vis('Hola.\n<alma>\nrecordar: x\n</alma>\n<tablero>'), 'Hola.\n', 'corta en el primero de los dos');
    assert.strictEqual(vis('Hola <tab'), 'Hola ', 'retiene el prefijo de <tablero>');
    assert.strictEqual(vis('Hola <Tab'), 'Hola ', 'y con mayúscula');
    assert.strictEqual(vis('Hola <al'), 'Hola ', 'y el de <alma>');
    assert.strictEqual(vis('Hola <t'), 'Hola ', 'y uno corto');
    assert.strictEqual(vis('Hola <b>'), 'Hola <b>', 'lo demás pasa');
    assert.strictEqual(textoVisibleEnVivo('a<alma>b', '<alma>'), 'a', 'un marcador suelto sigue funcionando');
    // Un sub-bloque suelto: partido se retiene, y al cerrarse lo que sigue se ve.
    assert.strictEqual(vis('Uno. <nota tarj'), 'Uno. ');
    assert.strictEqual(vis('Uno. <nota tarjeta="t_a">sec'), 'Uno. ');
    for (const parte of ['<nota', '<nota ', '<propuesta par', '<propuesta para ', '<propuesta para = "yo">x']) assert.strictEqual(vis(`Uno. ${parte}`), 'Uno. ', `retiene «${parte}»`);
    assert(/^Uno\.\s+Dos$/.test(vis('Uno. <nota tarjeta="t_a">sec</nota>\nDos')), vis('Uno. <nota tarjeta="t_a">sec</nota>\nDos'));
    assert.strictEqual(vis('tomá nota de <notas>'), 'tomá nota de <notas>', 'la prosa no se toca');
    assert(/^Hola\.\s+Sigo acá\.$/.test(vis('Hola.\n<nota tarjeta="t_a">\n<alma>\nrecordar: x\n</alma>\n</nota>\nSigo acá.')), 'un <alma> dentro de una nota cerrada no congela el resto');
    const t0 = Date.now();
    vis(`<nota${' '.repeat(32000)}!`);
    assert(Date.now() - t0 < 200, `una tira de espacios no frena el texto en vivo: ${Date.now() - t0} ms`);
    const correr = async (pedazos) => {
      const publicados = [];
      const acum = crearAcumuladorParcial({ marcador: MARCADORES_ALMA, publicar: (t) => publicados.push(t), intervaloCortoMs: 0 });
      for (const pedazo of pedazos) { acum.agregar(pedazo); await new Promise((r) => setTimeout(r, 3)); }
      await new Promise((r) => setTimeout(r, 30));
      acum.cerrar();
      return publicados;
    };
    const a = await correr(['Te propongo', ' algo.\n<ta', 'blero>\n<propuesta>\nsecreto\n']);
    assert(a.length && a.every((t) => !t.includes('<ta') && !t.includes('secreto')), JSON.stringify(a));
    const b = await correr(['Mirá.\n<no', 'ta tarjeta="t_', 'a">secreto</no', 'ta>\nSigo acá.']);
    assert(b.every((t) => !/<no|secreto/.test(t)) && /Sigo acá\.$/.test(b.at(-1)), JSON.stringify(b));
  } finally {
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    if (previo === undefined) delete process.env.LAGRANGE_ALMAS_DIR; else process.env.LAGRANGE_ALMAS_DIR = previo;
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 108 [BE-192]: un alma no ve el tablero ni escribe en él');

// Test 113 [FEAT-065, BE-192]: un adjunto se guarda y se contesta la ruta, con pie o
// sin él, para pasarla en un pedido. (Con pie abría una tarjeta del tablero,
// retirado en 4.0.0.) Un ejecutable se rechaza y no toca el disco, y lo grande ni se descarga.
{
  const tareas = await import('../tareas.js');
  const adjuntos = await import('../adjuntos.js');
  const dataPrevio = process.env.TELEGRAM_BRIDGE_DATA_DIR;
  const datos = fs.mkdtempSync(path.join(os.tmpdir(), 'adjuntos-bot-'));
  process.env.TELEGRAM_BRIDGE_DATA_DIR = datos;
  const dir = adjuntos.dirAdjuntos();

  const fetchOriginal = globalThis.fetch;
  let descargas = 0;
  globalThis.fetch = async (url) => {
    descargas++;
    assert(!String(url).includes(' '), 'la URL de descarga es limpia');
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode('contenido del log').buffer };
  };

  try {
    tareas.reiniciarParaTests();
    const crudas = () => (fs.existsSync(tareas.rutaTareas()) ? JSON.parse(fs.readFileSync(tareas.rutaTareas(), 'utf8')).tareas.length : 0);
    const tareasAntes = crudas();
    const { bot, llamadas } = botDePrueba();
    resetRuntimeState();

    // getFile lo resuelve el transformer del harness: se le da un File real.
    let fileSize = 100;
    let filePath = 'documents/file_1.txt';
    let pedidos = [];
    bot.api.config.use(async (prev, method, payload) => {
      if (method === 'getFile') {
        pedidos.push(payload.file_id);
        return { ok: true, result: { file_id: payload.file_id, file_unique_id: 'xu', file_size: fileSize, file_path: filePath } };
      }
      return prev(method, payload);
    });

    const base = (extra, updateId) => ({
      update_id: updateId,
      message: {
        message_id: 900 + updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(USUARIO_OK), type: 'private' },
        from: { id: Number(USUARIO_OK), is_bot: false, first_name: 'Test' },
        ...extra
      }
    });
    const ultimo = () => llamadas[llamadas.length - 1].payload.text;

    // 1. Documento con pie → se guarda y se contesta la ruta.
    await bot.handleUpdate(base({
      document: { file_id: 'd1', file_unique_id: 'd1u', file_name: 'salida.log' },
      caption: 'Revisá este error de arranque'
    }, 20));
    assert.strictEqual(crudas(), tareasAntes, 'sin crear ninguna tarea');
    const guardados = fs.readdirSync(dir);
    assert.strictEqual(guardados.length, 1, 'hay un archivo en disco');
    assert(guardados[0].endsWith('-salida.log'), `el nombre conserva el original: ${guardados[0]}`);
    assert(ultimo().includes('Guardado') && ultimo().includes(guardados[0]), `la respuesta trae la ruta: ${ultimo()}`);
    assert(/pas[aá]me?la|Pasame esa ruta/i.test(ultimo()), 'y dice qué hacer con ella');
    assert.deepStrictEqual(pedidos, ['d1'], 'se pidió el file_id del documento, explícito');

    // 2. Foto sin pie → lo mismo.
    filePath = 'photos/file_2.jpg';
    pedidos = [];
    // Dos tamaños: el bot tiene que pedir el GRANDE, no el primero.
    await bot.handleUpdate(base({ photo: [
      { file_id: 'p1-chica', file_unique_id: 'p1u', width: 10, height: 10 },
      { file_id: 'p1-grande', file_unique_id: 'p2u', width: 800, height: 600 }
    ] }, 21));
    assert.deepStrictEqual(pedidos, ['p1-grande'], 'de una foto se pide el tamaño más grande');
    assert.strictEqual(crudas(), tareasAntes);
    assert.strictEqual(fs.readdirSync(dir).length, 2, 'el archivo se guarda');
    assert(fs.readdirSync(dir).some((f) => f.endsWith('.jpg')), 'la foto se guarda como jpg');
    assert(ultimo().includes('Guardado'), 'la respuesta confirma');

    // 3. Ejecutable → rechazo, y NADA en disco.
    const antes = fs.readdirSync(dir).length;
    filePath = 'documents/file_3.exe';
    await bot.handleUpdate(base({ document: { file_id: 'd3', file_unique_id: 'd3u', file_name: 'instalador.exe' } }, 22));
    assert.strictEqual(fs.readdirSync(dir).length, antes, 'un ejecutable no llega al disco');
    assert(ultimo().includes('Nada ejecutable'), `el rechazo lo explica: ${ultimo()}`);

    // 4. Demasiado grande → se rechaza ANTES de descargar.
    const descargasAntes = descargas;
    fileSize = adjuntos.TOPE_ARCHIVO_BYTES + 1;
    filePath = 'documents/file_4.txt';
    await bot.handleUpdate(base({ document: { file_id: 'd4', file_unique_id: 'd4u', file_name: 'enorme.txt' } }, 23));
    assert.strictEqual(descargas, descargasAntes, 'no se descargó nada');
    assert(ultimo().includes('MB'), 'el rechazo menciona el tope');

    resetRuntimeState();
    tareas.reiniciarParaTests();
  } finally {
    globalThis.fetch = fetchOriginal;
    if (dataPrevio === undefined) delete process.env.TELEGRAM_BRIDGE_DATA_DIR;
    else process.env.TELEGRAM_BRIDGE_DATA_DIR = dataPrevio;
    fs.rmSync(datos, { recursive: true, force: true });
  }
}
console.log('✔ Test 113 [FEAT-065]: adjuntos entrantes guardados, con la ruta y con rechazos');
